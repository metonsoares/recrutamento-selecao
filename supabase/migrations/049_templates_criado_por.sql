-- Templates liberados para o Gestor RH (29/12/2026): ele enxerga os modelos em
-- PDF e os que o próprio RH cadastrou. Para isso o modelo precisa dizer quem o
-- cadastrou. Nos já existentes fica nulo, que a regra lê como "do Master".
alter table public.contract_templates
  add column if not exists created_by_role  text,
  add column if not exists created_by_email text;
