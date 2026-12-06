-- "Ver como o colaborador" no Recrutamento (06/12/2026).
--
-- O master (super_admin do Portal) clica no olho em Portal → Colaboradores.
-- O Portal (Edge Function ver-como) assina um passe curto (2 min, uso único)
-- com o IMPORT_TOKEN; o Recrutamento confere o passe E o login do próprio
-- master e registra aqui a visualização. Nenhuma sessão da pessoa é criada:
-- o master continua sendo ele mesmo, só o PERFIL efetivo das telas passa a
-- ser o da pessoa, e o proxy recusa qualquer gravação enquanto o cookie da
-- visualização existir.
--
-- Só o servidor (service_role) lê e grava esta tabela.
create table if not exists public.ver_como_visualizacoes (
  id              uuid primary key default gen_random_uuid(),
  token_hash      text not null unique,          -- sha256 do cookie (o cookie nunca é guardado)
  nonce           text not null unique,          -- id do passe do Portal: impede reuso
  master_user_id  uuid not null,
  master_email    text not null,
  alvo_email      text not null,
  alvo_nome       text,
  alvo_perfil     text not null,                 -- perfil no app, como o Portal informou
  alvo_role       text not null,                 -- papel efetivo nas telas do Recrutamento
  colaborador_id  uuid,                          -- ficha no Portal
  criado_em       timestamptz not null default now(),
  expira_em       timestamptz not null,
  encerrada_em    timestamptz,
  constraint ver_como_validade check (expira_em > criado_em and expira_em <= criado_em + interval '31 minutes')
);

create index if not exists ver_como_visualizacoes_criado_idx
  on public.ver_como_visualizacoes (criado_em desc);

alter table public.ver_como_visualizacoes enable row level security;
revoke all on table public.ver_como_visualizacoes from public, anon, authenticated;
grant all on table public.ver_como_visualizacoes to service_role;

comment on table public.ver_como_visualizacoes is
  'Visualizações "ver como o colaborador" abertas pelo master a partir do Portal. Só leitura de telas; registro de auditoria. Acesso só pelo servidor.';
