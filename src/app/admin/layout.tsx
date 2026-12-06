import { redirect } from 'next/navigation'
import { cookies } from 'next/headers'
import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { AdminNav } from '@/components/admin/sidebar'
import { MenuUsuario } from '@/components/admin/menu-usuario'
import { PresenceHeartbeat } from '@/components/PresenceHeartbeat'
import { AvisoNovaVersao } from '@/components/aviso-nova-versao'
import { ConfirmarExclusaoHost } from '@/components/confirmar-exclusao'
import { versaoAtual } from '@/lib/versao'
import { getEffectiveRole } from '@/lib/portal-perfil'
import { getGrantedPerms } from '@/lib/permissions-server'
import { ROLE_LABELS, ALL_ROLES, type Role } from '@/lib/permissions'
import { COOKIE_VER_COMO, ROTA_ENCERRAR_VER_COMO } from '@/lib/ver-como-nomes'

/** Faixa do "ver como o colaborador" (lib/ver-como.ts). */
function AvisoVerComo({ texto }: { texto: React.ReactNode }) {
  return (
    <div className="m-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 flex items-center gap-2 flex-wrap text-left">
      <span className="text-[13px] text-amber-900">{texto}</span>
      <form method="post" action={ROTA_ENCERRAR_VER_COMO} className="ml-auto">
        <button type="submit"
          className="min-h-9 rounded-lg bg-amber-900 px-3 text-[13px] font-semibold text-white hover:bg-amber-950">
          Encerrar visualização
        </button>
      </form>
    </div>
  )
}

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const { user, role, verComo } = await getEffectiveRole()

  if (!user) redirect('/login')

  // "Ver como o colaborador": o papel acima já é o da pessoa e o proxy recusa
  // qualquer gravação enquanto o cookie existir. Cookie sem visualização
  // válida (venceu ou foi encerrada em outra aba) = ainda travado: avisa e
  // oferece sair.
  const cookieVerComo = !!(await cookies()).get(COOKIE_VER_COMO)?.value
  const aviso = verComo ? (
    <AvisoVerComo texto={<>
      Vendo como <strong>{verComo.alvoNome || verComo.alvoEmail}</strong> ({ROLE_LABELS[verComo.alvoRole] ?? verComo.alvoPerfil}),
      com as telas e os dados que o perfil dessa pessoa vê. Só visualização: nada é gravado. Termina às{' '}
      {new Date(verComo.expiraEm).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })}.
    </>} />
  ) : cookieVerComo ? (
    <AvisoVerComo texto="A visualização como colaborador terminou. Encerre para voltar a usar o Recrutamento normalmente." />
  ) : null

  // Operador e Usuário Externo não têm acesso ao painel
  if (role === 'operador' || role === 'externo') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-muted/30 p-6 text-center">
        <div className="max-w-sm">
          {aviso}
          <h1 className="text-xl font-bold text-gray-900">Acesso restrito</h1>
          <p className="text-sm text-muted-foreground mt-2">Seu perfil não tem permissão para acessar o painel administrativo. Fale com um administrador.</p>
        </div>
      </div>
    )
  }

  // Pré-visualização: o master pode ver o MENU como outro perfil (o Portal abre
  // com ?perfil=…&preview=1 e o proxy guarda num cookie). É só a tela — todo
  // guard de página e de API continua usando o papel REAL, logo isto não
  // concede nem restringe acesso a nada.
  const podePreVisualizar = !verComo && !cookieVerComo && (role === 'master' || role === 'admin')
  const cookiePreview = (await cookies()).get('bdt_preview_perfil')?.value
  const perfilPreview: Role | null =
    podePreVisualizar && cookiePreview && (ALL_ROLES as string[]).includes(cookiePreview)
      && cookiePreview !== role
      ? (cookiePreview as Role)
      : null

  // Fetch branding from ai_settings (service client to bypass RLS)
  const serviceClient = await createSupabaseServiceClient()
  const [{ data: brandSettings }, granted] = await Promise.all([
    serviceClient.from('ai_settings').select('logo_url, company_name').limit(1).single(),
    getGrantedPerms(perfilPreview ?? role),
  ])

  // Nome e perfil mostrados no menu do usuário. O nome vem do cadastro do
  // Portal (gravado no metadata ao provisionar); sem ele, o começo do e-mail
  // ainda identifica quem está logado melhor que um avatar mudo.
  const nome = verComo ? (verComo.alvoNome || verComo.alvoEmail) :
    (user.user_metadata?.full_name as string | undefined)?.trim() ||
    (user.user_metadata?.name as string | undefined)?.trim() ||
    (user.email ?? '').split('@')[0]

  // "Atualizações" é o diário de publicações do app — item de quem gere.
  const podeVerAtualizacoes = (['master', 'admin', 'gestor', 'gestor_rh'] as Role[])
    .includes(perfilPreview ?? role)

  return (
    <div className="min-h-screen bg-muted/30">
      <AdminNav
        logoUrl={brandSettings?.logo_url ?? null}
        companyName={brandSettings?.company_name ?? null}
        role={perfilPreview ?? role}
        perms={Array.from(granted)}
        nome={nome}
        perfilLabel={ROLE_LABELS[perfilPreview ?? role]}
        podeVerAtualizacoes={podeVerAtualizacoes}
        // Quem decide se o "Visualizar como…" aparece é o papel REAL, nunca o
        // simulado: sem isso, entrar como operador esconderia a própria saída.
        podeVisualizarComo={podePreVisualizar}
        visualizandoComo={perfilPreview}
      />
      <PresenceHeartbeat />
      {/* Janela única de "tem certeza?" — é ela que as telas chamam por
          confirmarExclusao(), sem precisar montar modal em cada uma. */}
      <ConfirmarExclusaoHost />
      {/* Avisa quem está com a aba aberta que saiu publicação nova. */}
      <AvisoNovaVersao versaoAtual={versaoAtual()} />

      <div className="lg:pl-72">
        {/* Barra superior (computador): o menu do usuário mora aqui, à direita,
            como nos outros apps da casa. No celular ele fica no cabeçalho fixo. */}
        <header className="hidden lg:flex sticky top-0 z-30 h-14 items-center justify-end px-6 bg-white border-b border-[#e8e8e8]">
          <MenuUsuario
            nome={nome}
            perfilLabel={ROLE_LABELS[perfilPreview ?? role]}
            podeVerAtualizacoes={podeVerAtualizacoes}
            mostrarNome
            podeVisualizarComo={podePreVisualizar}
            visualizandoComo={perfilPreview}
          />
        </header>

      {aviso}
      {perfilPreview && (
        <div>
          <div className="m-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 flex items-center gap-2 flex-wrap">
            <span className="text-[13px] text-amber-900">
              Você está vendo o menu como <strong>{ROLE_LABELS[perfilPreview]}</strong>.
              Isto muda só a tela — seus acessos continuam os de {ROLE_LABELS[role]}.
            </span>
            <a href="/admin?preview=0"
              className="ml-auto text-[13px] font-semibold text-amber-900 underline underline-offset-2">
              Sair da pré-visualização
            </a>
          </div>
        </div>
      )}
        <main className="min-h-screen lg:min-h-[calc(100vh-3.5rem)]">
          {children}
        </main>
      </div>
    </div>
  )
}
