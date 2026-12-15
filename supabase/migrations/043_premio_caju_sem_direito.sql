-- Prêmio Caju: "sem direito no mês" marcado pelo master (14/12/2026).
--
-- Além das regras automáticas (experiência, falta injustificada, advertência,
-- afastamento do mês inteiro), o master pode tirar uma pessoa do prêmio de UMA
-- competência, com o motivo escrito. A marca vale só para aquele mês: a pessoa
-- sai da lista de quem vai receber e fica de fora do fechamento ao aprovar.
--
-- Só o servidor (service_role) lê e grava esta tabela; as rotas exigem master.
create table if not exists public.premio_caju_sem_direito (
  id            uuid primary key default gen_random_uuid(),
  competencia   date not null,
  candidate_id  uuid not null references public.candidates(id) on delete cascade,
  motivo        text not null check (length(btrim(motivo)) >= 3),
  marcado_por   text,
  marcado_em    timestamptz not null default now(),
  constraint premio_caju_sem_direito_unico unique (competencia, candidate_id)
);

create index if not exists premio_caju_sem_direito_competencia_idx
  on public.premio_caju_sem_direito (competencia);

alter table public.premio_caju_sem_direito enable row level security;
revoke all on table public.premio_caju_sem_direito from public, anon, authenticated;
grant all on table public.premio_caju_sem_direito to service_role;

comment on table public.premio_caju_sem_direito is
  'Prêmio Caju: pessoa marcada pelo master como sem direito numa competência, com motivo. Acesso só pelo servidor.';
