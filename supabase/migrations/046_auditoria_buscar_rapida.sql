-- Mesma busca da 045, sem cruzar com candidatos em toda linha do histórico:
-- acha antes quem tem o termo no nome e só resolve o nome das linhas que
-- voltam para a tela.
create or replace function public.auditoria_buscar(
  p_email text default null,
  p_termo text default null,
  p_formas text[] default '{}',
  p_limite int default 500
)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_termo text := coalesce(p_termo, '');
  v_limite int := least(greatest(coalesce(p_limite, 500), 1), 500);
  v_ids text[] := '{}';
  v_out jsonb;
begin
  if v_termo <> '' then
    with c as (
      select id from public.candidates
      where strpos(translate(lower(coalesce(full_name, '')),
        'áàâãäéèêëíìîïóòôõöúùûüçñ', 'aaaaaeeeeiiiiooooouuuucn'), v_termo) > 0
    )
    select coalesce(array_agg(x.id), '{}') into v_ids from (
      select c.id::text as id from c
      union
      select ap.id::text from public.applications ap join c on c.id = ap.candidate_id
    ) x;
  end if;

  with filtrados as materialized (
    select a.id, a.created_at
    from public.audit_logs a
    where (p_email is null or coalesce(a.user_email, 'desconhecido') = p_email)
      and case
        when v_termo = '' then true
        when strpos(lower(concat_ws(' ', a.user_email, a.ip, a.path)), v_termo) > 0 then true
        when cardinality(v_ids) > 0
          and (strpos(a.path, '/candidatos/') > 0 or strpos(a.path, '/applications/') > 0)
          and lower(substring(a.path from '/(?:candidatos|applications)/([0-9a-fA-F-]{36})')) = any(v_ids) then true
        when cardinality(p_formas) > 0
          then public.auditoria_forma(a.method, a.path, a.action) = any(p_formas)
        else false
      end
  ), pagina as (
    select f.id from filtrados f order by f.created_at desc, f.id limit v_limite
  ), linhas as (
    select a.id, a.user_email, a.action, a.method, a.path, a.ip, a.created_at,
           coalesce(c.full_name, ca.full_name) as nome
    from pagina p
    join public.audit_logs a on a.id = p.id
    cross join lateral (
      select lower(substring(a.path from '/(?:candidatos|applications)/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})'))::uuid as ref
    ) r
    left join public.candidates c on c.id = r.ref
    left join public.applications ap on ap.id = r.ref
    left join public.candidates ca on ca.id = ap.candidate_id
  )
  select jsonb_build_object(
    'total', (select count(*) from filtrados),
    'linhas', coalesce((select jsonb_agg(to_jsonb(l) order by l.created_at desc, l.id) from linhas l), '[]'::jsonb))
  into v_out;
  return v_out;
end
$$;

revoke all on function public.auditoria_buscar(text, text, text[], int) from public, anon, authenticated;
grant execute on function public.auditoria_buscar(text, text, text[], int) to service_role;
