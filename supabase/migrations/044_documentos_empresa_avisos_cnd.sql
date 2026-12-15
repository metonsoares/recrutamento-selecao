-- 044 — Documentos da Empresa: aviso por e-mail 7 dias antes de vencer e
-- links de emissão das CNDs padrão (pedido do dono, 14-15/12/2026).

-- Avisos já enviados. A chave inclui a validade: quando o documento é
-- renovado (nova data), ele volta a ser avisado no próximo vencimento.
create table if not exists public.company_files_avisos (
  company_file_id uuid not null references public.company_files(id) on delete cascade,
  expires_at date not null,
  enviado_em timestamptz not null default now(),
  destinatarios text[] not null default '{}',
  primary key (company_file_id, expires_at)
);

alter table public.company_files_avisos enable row level security;
revoke all on public.company_files_avisos from public, anon, authenticated;
grant all on public.company_files_avisos to service_role;
comment on table public.company_files_avisos is
  'Avisos por e-mail de documento da empresa a vencer (cron documentos-vencendo). Só o servidor lê e grava.';

-- Endereço do site oficial onde cada CND padrão é emitida. A lista das CNDs
-- e o endereço padrão moram no código (src/lib/cnd-padrao.ts); esta tabela
-- guarda só o que o master trocou.
create table if not exists public.cnd_links (
  chave text primary key,
  url text not null check (url ~* '^https://'),
  atualizado_por text,
  atualizado_em timestamptz not null default now()
);

alter table public.cnd_links enable row level security;
revoke all on public.cnd_links from public, anon, authenticated;
grant all on public.cnd_links to service_role;
comment on table public.cnd_links is
  'Link de emissão de cada CND padrão, quando o master troca o padrão do código. Só o servidor lê e grava.';
