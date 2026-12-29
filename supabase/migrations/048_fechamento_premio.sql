-- Prêmio: lançamento mensal no mesmo molde da gratificação (tipo 'premio' em
-- folha_ciclos/folha_itens, que não restringem o tipo). O retrato da folha
-- aprovada precisa guardar o valor, como já guarda a gratificação.
-- Não confundir com o Prêmio Caju, que tem tabelas próprias.
alter table public.fechamento_itens
  add column if not exists premio numeric(12,2) not null default 0;
