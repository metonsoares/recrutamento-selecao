-- Desligar de uma empresa e admitir em outra, sem perder o contrato anterior.
--
-- A pessoa continua com UMA candidatura ativa (is_latest). O contrato que
-- acabou — ficha, dados do desligamento, documentos da empresa, dados do
-- contrato e ASOs — vira uma entrada de `admission_form_history`, e a ficha
-- ativa recomeça na empresa nova.
--
-- Por que não criar outra linha em `applications`: a função `desligados-export`
-- devolve quem tiver QUALQUER candidatura `desligado`, e o Portal bloqueia o
-- login de todos eles. Uma segunda candidatura derrubaria o acesso de quem
-- acabou de ser admitido.
--
-- Tudo numa função para valer por inteiro ou não valer: ficha, salário,
-- função e organograma mudam juntos. `p_esperado` é o updated_at lido pela
-- rota — se a ficha mudou nesse meio-tempo (ou houve duplo clique), devolve
-- false e nada é gravado.
create or replace function public.registrar_nova_admissao(
  p_application uuid,
  p_esperado timestamptz,
  p_anterior jsonb,
  p_ficha jsonb,
  p_contrato jsonb,
  p_status text,
  p_salario numeric default null,
  p_funcao jsonb default null
) returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_cand uuid;
  v_data date := (p_ficha ->> 'admission_date')::date;
begin
  if p_status not in ('contratado', 'aprovado') then
    raise exception 'Status inválido: %', p_status;
  end if;

  update public.applications
     set admission_form_history = coalesce(admission_form_history, '[]'::jsonb) || jsonb_build_array(p_anterior),
         admission_form = p_ficha,
         contract_data = p_contrato,
         company_docs = null,
         aso_data = null,
         status = p_status,
         terminated_at = null,
         termination_data = null,
         aviso_previo_inicio = null,
         aviso_previo_ate = null,
         updated_at = now()
   where id = p_application
     and is_latest
     and updated_at is not distinct from p_esperado
  returning candidate_id into v_cand;

  if v_cand is null then
    return false;
  end if;

  -- O salário vigente sai do último `salary_raises`: sem esta linha, o aumento
  -- do contrato antigo continuaria valendo no novo.
  if p_salario is not null then
    insert into public.salary_raises (candidate_id, raise_date, new_value)
    values (v_cand, v_data, p_salario);
  end if;

  -- Mesma razão para a função: a última mudança vence o que a ficha disser.
  if p_funcao is not null then
    insert into public.role_changes (candidate_id, change_date, previous_title, new_title, comment, created_by)
    values (v_cand, v_data, p_funcao ->> 'anterior', p_funcao ->> 'nova',
            p_funcao ->> 'comentario', p_funcao ->> 'autor');
  end if;

  -- Desligamento tira do organograma (regra da rota de status): a caixa era da
  -- unidade antiga.
  delete from public.org_nos where candidate_id = v_cand;

  return true;
end;
$$;

revoke all on function public.registrar_nova_admissao(uuid, timestamptz, jsonb, jsonb, jsonb, text, numeric, jsonb)
  from public, anon, authenticated;
grant execute on function public.registrar_nova_admissao(uuid, timestamptz, jsonb, jsonb, jsonb, text, numeric, jsonb)
  to service_role;
