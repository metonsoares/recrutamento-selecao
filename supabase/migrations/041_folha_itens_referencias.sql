-- Números das ocorrências (AVR-… do app Avarias, BDT-… da Central de
-- Chamados) que uma linha de lançamento cobre.
--
-- Até aqui o número ia só no TEXTO da descrição, e era ele que impedia a
-- mesma ocorrência de entrar duas vezes quando o mês era reaberto. Em
-- 01/12/2026 novembro foi aprovado com as descrições editadas à mão (sem o
-- número) — e reabrir o mês fez tudo entrar de novo, cobrando em dobro.
-- O número passa a viver aqui, fora do alcance da edição; e uma linha pode
-- cobrir várias ocorrências (mesmo item agrupado: 5 × Taça de água).
alter table public.folha_itens
  add column if not exists referencias text[] not null default '{}';

comment on column public.folha_itens.referencias is
  'Ocorrências de origem cobertas por esta linha (AVR-… / BDT-…). Evita lançar a mesma ocorrência duas vezes ao reabrir o mês.';
