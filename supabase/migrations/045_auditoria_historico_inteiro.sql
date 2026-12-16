-- Auditoria conta e busca no histórico INTEIRO (pedido do dono, 16/12/2026).
-- Antes a tela carregava a lista e contava nela, mas o PostgREST corta
-- qualquer consulta em 1000 linhas: os cartões mostravam 1000 eventos e
-- 3 usuários quando eram mais de 14 mil e 8. Aqui a conta é feita no banco e
-- volta num jsonb só, que não sofre esse corte.

-- "Forma" do evento: método + caminho sem os ids (+ ação, quando é navegação).
-- São poucas (~170). O rótulo em português mora no código
-- (src/lib/auditoria-rotulos.ts); a busca por rótulo vira busca por forma.
create or replace function public.auditoria_forma(p_method text, p_path text, p_action text)
returns text
language sql
immutable
set search_path = ''
as $$
  select concat_ws(' ',
    upper(coalesce(p_method, '')),
    regexp_replace(coalesce(p_path, ''), '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', '*', 'gi'),
    case when p_path like '/api%' then null else p_action end)
$$;

create or replace function public.auditoria_formas()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'forma', forma, 'method', method, 'path', path, 'action', action)), '[]'::jsonb)
  from (
    select distinct on (forma) forma, method, path, action
    from (
      select public.auditoria_forma(a.method, a.path, a.action) as forma, a.method, a.path, a.action
      from public.audit_logs a
    ) t
    order by forma
  ) d
$$;

create or replace function public.auditoria_resumo()
returns jsonb
language sql
stable
set search_path = ''
as $$
  with por_usuario as (
    select coalesce(a.user_email, 'desconhecido') as email,
           count(*) as total,
           count(*) filter (where a.created_at >=
             date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo') as hoje,
           max(a.created_at) as ultimo
    from public.audit_logs a
    group by 1
  )
  select jsonb_build_object(
    'total', coalesce(sum(total), 0),
    'hoje', coalesce(sum(hoje), 0),
    'desde', (select min(created_at) from public.audit_logs),
    'usuarios', coalesce(jsonb_agg(jsonb_build_object('email', email, 'total', total, 'ultimo', ultimo)
                                   order by total desc, email), '[]'::jsonb))
  from por_usuario
$$;

-- p_termo chega sem acento e em minúsculas; p_formas são as formas cujo
-- rótulo em português contém o termo.
create or replace function public.auditoria_buscar(
  p_email text default null,
  p_termo text default null,
  p_formas text[] default '{}',
  p_limite int default 500
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with eventos as (
    select a.id, a.user_email, a.action, a.method, a.path, a.ip, a.created_at,
           coalesce(c.full_name, ca.full_name) as nome
    from public.audit_logs a
    left join public.candidates c on c.id = substring(lower(a.path)
      from '/candidatos/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})')::uuid
    left join public.applications ap on ap.id = substring(lower(a.path)
      from '/applications/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})')::uuid
    left join public.candidates ca on ca.id = ap.candidate_id
    where p_email is null or coalesce(a.user_email, 'desconhecido') = p_email
  ), filtrados as (
    select e.* from eventos e
    where coalesce(p_termo, '') = ''
       or strpos(translate(lower(concat_ws(' ', e.nome, e.user_email, e.ip, e.path)),
                           'áàâãäéèêëíìîïóòôõöúùûüçñ', 'aaaaaeeeeiiiiooooouuuucn'), p_termo) > 0
       or public.auditoria_forma(e.method, e.path, e.action) = any(p_formas)
  )
  select jsonb_build_object(
    'total', (select count(*) from filtrados),
    'linhas', coalesce((
      select jsonb_agg(to_jsonb(u) order by u.created_at desc, u.id)
      from (select * from filtrados order by created_at desc, id
            limit least(greatest(coalesce(p_limite, 500), 1), 500)) u
    ), '[]'::jsonb))
$$;

-- Só o servidor chama (a tela é restrita ao master). Os grants padrão do
-- Supabase dão EXECUTE a anon/authenticated: revogar pelos nomes.
revoke all on function public.auditoria_forma(text, text, text) from public, anon, authenticated;
revoke all on function public.auditoria_formas() from public, anon, authenticated;
revoke all on function public.auditoria_resumo() from public, anon, authenticated;
revoke all on function public.auditoria_buscar(text, text, text[], int) from public, anon, authenticated;
grant execute on function public.auditoria_forma(text, text, text) to service_role;
grant execute on function public.auditoria_formas() to service_role;
grant execute on function public.auditoria_resumo() to service_role;
grant execute on function public.auditoria_buscar(text, text, text[], int) to service_role;
