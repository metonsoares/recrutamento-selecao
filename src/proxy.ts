import { NextResponse, type NextRequest } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import {
  COOKIE_VER_COMO, COOKIE_VER_COMO_PENDENTE, ROTA_ENCERRAR_VER_COMO,
} from '@/lib/ver-como-nomes'

export const config = {
  // /api/** inteiro entra só para a trava do "ver como" (abaixo); o gate de
  // login e a auditoria continuam valendo só para /admin e /api/admin.
  matcher: ['/admin/:path*', '/api/:path*'],
}

const METODOS_DE_LEITURA = ['GET', 'HEAD', 'OPTIONS']
/** GET que grava no banco. */
const GET_QUE_GRAVA = [
  /^\/api\/admin\/candidatos\/[^/]+\/contratos\/[^/]+\/d4sign\/?$/, // sincroniza a D4Sign
  /^\/api\/admin\/notificacoes\/?$/, // grava os avisos de prazo a cada consulta
]

/**
 * "Ver como o colaborador" (lib/ver-como.ts): com o cookie presente — válido,
 * vencido ou adulterado, não importa — nada grava. Só o "Encerrar" passa.
 * Vale para páginas (server actions) e para qualquer /api.
 */
function gravacaoBloqueada(req: NextRequest): boolean {
  if (!req.cookies.get(COOKIE_VER_COMO)?.value) return false
  const pathname = req.nextUrl.pathname
  if (pathname === ROTA_ENCERRAR_VER_COMO) return false
  if (!METODOS_DE_LEITURA.includes(req.method)) return true
  return GET_QUE_GRAVA.some((re) => re.test(pathname))
}

/** Papéis que a pré-visualização do Portal aceita. */
const PERFIS_PREVIEW = ['admin', 'gestor', 'gestor_rh', 'operador', 'visualizador']

const PAGE_LABELS: [RegExp, string][] = [
  [/^\/admin\/?$/, 'Acessou o Dashboard'],
  [/^\/admin\/candidatos\/agenda/, 'Acessou Agenda de entrevistas'],
  [/^\/admin\/candidatos\/contratados/, 'Acessou Colaboradores: Contratados'],
  [/^\/admin\/candidatos\/em-contrato/, 'Acessou Colaboradores: Em contrato'],
  [/^\/admin\/candidatos\/intermitentes/, 'Acessou Colaboradores: Intermitentes'],
  [/^\/admin\/candidatos\/freelancers/, 'Acessou Colaboradores: Freelancers'],
  [/^\/admin\/candidatos\/desligados/, 'Acessou Colaboradores: Desligados'],
  [/^\/admin\/candidatos\/[^/]+\/pesquisa\//, 'Abriu resultado de pesquisa de um candidato'],
  [/^\/admin\/candidatos\/[0-9a-f-]{36}/, 'Abriu ficha de candidato'],
  [/^\/admin\/candidatos\/?$/, 'Acessou Candidatos'],
  [/^\/admin\/pesquisas-clima\/cadastrar/, 'Acessou Cadastrar pesquisas de clima'],
  [/^\/admin\/pesquisas-clima\/resultados/, 'Acessou Resultados de pesquisas de clima'],
  [/^\/admin\/folha-pagamento\/premio-caju/, 'Acessou Folha de pagamento: Prêmio Caju'],
  [/^\/admin\/folha-pagamento\/vale-transporte/, 'Acessou Folha de pagamento: Vale transporte'],
  [/^\/admin\/folha-pagamento\/faltas/, 'Acessou Folha de pagamento: Faltas registradas'],
  [/^\/admin\/folha-pagamento\/mensalidade-sindical/, 'Acessou Folha de pagamento: Mensalidade sindical'],
  [/^\/admin\/folha-pagamento\/gorjetas/, 'Acessou Folha de pagamento: Gorjetas'],
  [/^\/admin\/folha-pagamento/, 'Acessou Folha de pagamento'],
  [/^\/admin\/documentos-empresa\/folhas-analiticas/, 'Acessou Documentos: Folhas analíticas'],
  [/^\/admin\/documentos-empresa/, 'Acessou Documentos da empresa'],
  [/^\/admin\/relatorios/, 'Acessou Relatórios'],
  [/^\/admin\/secoes/, 'Acessou Seções e perguntas'],
  [/^\/admin\/formulario/, 'Acessou Formulário'],
  [/^\/admin\/vagas/, 'Acessou Vagas'],
  [/^\/admin\/teste-cultural/, 'Acessou Teste cultural'],
  [/^\/admin\/configuracoes\/whatsapp/, 'Acessou Configurações: WhatsApp'],
  [/^\/admin\/configuracoes\/ia/, 'Acessou Configurações: IA'],
  [/^\/admin\/configuracoes\/cadastro-empresa/, 'Acessou Configurações: Cadastro de empresa'],
  [/^\/admin\/configuracoes\/empresa/, 'Acessou Configurações: Cultura da empresa'],
  [/^\/admin\/configuracoes\/usuarios/, 'Acessou Configurações: Perfil de usuário'],
  [/^\/admin\/configuracoes\/cadastrar-usuarios/, 'Acessou Configurações: Cadastro de usuários'],
  [/^\/admin\/configuracoes\/kanban-colunas/, 'Acessou Configurações: Colunas do Kanban'],
]

const API_LABELS: [RegExp, string][] = [
  [/\/candidatos\/[^/]+\/interview-invite/, 'Enviou convite de entrevista'],
  [/\/candidatos\/[^/]+\/invite-interview/, 'Enviou convite de entrevista'],
  [/\/candidatos\/[^/]+\/records/, 'Registro do colaborador'],
  [/\/candidatos\/[^/]+\/salary-raises/, 'Aumento de salário do colaborador'],
  [/\/candidatos\/[^/]+\/transfer-company/, 'Transferência de empresa (ficha arquivada)'],
  [/\/candidatos\/[^/]+\/climate-assignments/, 'Pesquisa de clima na ficha'],
  [/\/candidatos\/[^/]+\/admission-docs/, 'Anexou/alterou documento de candidato'],
  [/\/candidatos\/[^/]+\/background-check/, 'Executou Check de Processos'],
  [/\/candidatos\/[^/]+\/desligar/, 'Desligou colaborador'],
  [/\/candidatos\/[^/]+\/status/, 'Alterou status de candidato'],
  [/\/candidatos\/[^/]+$/, 'Atualizou/Excluiu candidato'],
  [/\/ai\/analyze-candidate/, 'Rodou análise de IA'],
  [/\/climate-surveys\/[^/]+\/responses\//, 'Removeu resposta de pesquisa'],
  [/\/climate-surveys\/[^/]+/, 'Editou/Removeu pesquisa de clima'],
  [/\/climate-surveys/, 'Criou pesquisa de clima'],
  [/\/interviews\/locations/, 'Configurou locais de entrevista'],
  [/\/interviews\/interviewers/, 'Configurou entrevistadores'],
  [/\/interviews/, 'Agendamento de entrevista'],
  [/\/company-files/, 'Documento da empresa'],
  [/\/(system-users|usuarios)/, 'Gerenciou usuários'],
  [/\/zapi/, 'Alterou configuração de WhatsApp'],
  [/\/ai\//, 'Alterou configuração de IA'],
]

function describe(method: string, pathname: string, isPage: boolean): string {
  if (isPage) {
    for (const [re, label] of PAGE_LABELS) if (re.test(pathname)) return label
    return `Acessou ${pathname}`
  }
  const verb = method === 'POST' ? 'Criou' : method === 'DELETE' ? 'Removeu' : 'Atualizou'
  for (const [re, label] of API_LABELS) if (re.test(pathname)) return label
  return `${verb} (${pathname})`
}

/**
 * Nenhuma rota `/api/admin/**` fica fora do gate de login.
 *
 * Até a fila de análises existir, `analyze-candidate` estava liberada aqui
 * porque os formulários públicos a chamavam servidor-a-servidor. Sem nenhuma
 * verificação no caminho, isso deixava qualquer pessoa na internet disparar
 * análise de qualquer candidatura — gastando crédito e sobrescrevendo o
 * parecer. Agora os formulários públicos gravam na fila (`lib/fila-ia.ts`), que
 * é escrita no próprio banco, e quem executa é o worker do cron, autenticado
 * por `CRON_SECRET` em `/api/cron/analises` — rota que nem mora sob /api/admin.
 */
const INTERNAL_ALLOW: string[] = []

type ProxyUser = { id: string; email?: string | null } | null

export async function proxy(req: NextRequest) {
  const pathname = req.nextUrl.pathname

  if (gravacaoBloqueada(req)) {
    return NextResponse.json(
      {
        error: 'Visualização (ver como o colaborador): nada é gravado. Encerre a visualização para voltar a editar.',
        code: 'ver_como_somente_leitura',
      },
      { status: 403 },
    )
  }
  // Fora de /admin e /api/admin o proxy só existia para a trava acima.
  if (!pathname.startsWith('/admin') && !pathname.startsWith('/api/admin')) {
    return NextResponse.next()
  }

  const res = NextResponse.next()

  // Resolve o usuário uma vez — usado para o GATE de auth e para a auditoria.
  let user: ProxyUser = null
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (url && anon) {
    const supabase = createServerClient(url, anon, {
      cookies: {
        getAll: () => req.cookies.getAll(),
        setAll: (cookiesToSet) => {
          cookiesToSet.forEach(({ name, value, options }) =>
            res.cookies.set(name, value, options),
          )
        },
      },
    })
    const { data } = await supabase.auth.getUser()
    user = data.user
  }

  // --- Fase 1: gate de autenticação das APIs administrativas ---
  // Bloqueia qualquer /api/admin/** sem usuário logado (exceto rotas internas).
  const isAdminApi = pathname.startsWith('/api/admin')
  const isInternal = INTERNAL_ALLOW.some(
    (p) => pathname === p || pathname.startsWith(p + '/'),
  )
  if (isAdminApi && !isInternal && !user) {
    return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 })
  }

  // --- "Ver como" pendente: o master entrou agora (o passe esperava num
  // cookie curto); volta para a rota que confere o passe e abre a visualização.
  if (
    user && pathname.startsWith('/admin') && req.method === 'GET' &&
    req.cookies.get(COOKIE_VER_COMO_PENDENTE)?.value
  ) {
    const red = NextResponse.redirect(new URL('/api/ver-como?pendente=1', req.url))
    res.cookies.getAll().forEach((c) => red.cookies.set(c))
    return red
  }

  // --- Pré-visualização de perfil (só troca a TELA, nunca o acesso) ---
  // O Portal abre o app com ?perfil=<papel>&preview=1. Layouts do App Router
  // não recebem searchParams, então o parâmetro vira um cookie que o layout lê.
  // Quem decide se o preview vale é o layout, e SÓ para master/admin: aqui é
  // apenas transporte. Nenhum guard de página ou de API usa este cookie.
  //
  // Responde com um redirect para a mesma página SEM os parâmetros: o cookie
  // novo já vale na próxima requisição (o layout lê o cookie da requisição,
  // então gravar só na resposta deixava a primeira tela no perfil antigo).
  if (pathname.startsWith('/admin')) {
    const preview = req.nextUrl.searchParams.get('preview')
    const perfil = req.nextUrl.searchParams.get('perfil')
    if (preview === '1' || preview === '0') {
      const limpa = req.nextUrl.clone()
      limpa.searchParams.delete('preview')
      limpa.searchParams.delete('perfil')
      const red = NextResponse.redirect(limpa)
      // Leva junto a sessão renovada pelo Supabase nesta mesma requisição.
      res.cookies.getAll().forEach((c) => red.cookies.set(c))
      if (preview === '1' && perfil && PERFIS_PREVIEW.includes(perfil)) {
        red.cookies.set('bdt_preview_perfil', perfil, {
          httpOnly: true, sameSite: 'lax', path: '/', maxAge: 60 * 60,
        })
      } else {
        red.cookies.delete('bdt_preview_perfil')
      }
      return red
    }
  }

  // --- Auditoria (best-effort, nunca bloqueia a resposta) ---
  // Sem `await`: o insert em audit_logs custava um round-trip em TODA
  // navegação e toda chamada de API do painel (isNavigation inclui o RSC).
  void logActivity(req, user).catch(() => { /* nunca bloqueia a resposta */ })

  return res
}

async function logActivity(req: NextRequest, user: ProxyUser) {
  if (!user) return

  const pathname = req.nextUrl.pathname
  const method = req.method

  // ignora o próprio módulo de auditoria, o heartbeat de presença (1 POST a
  // cada ~45s por usuário — poluiria o audit_logs) e prefetch do Next
  if (pathname.startsWith('/admin/auditoria') || pathname.startsWith('/api/admin/audit')) return
  if (pathname.startsWith('/api/admin/presence')) return
  if (req.headers.get('next-router-prefetch') || req.headers.get('purpose') === 'prefetch') return

  const isApiMutation = pathname.startsWith('/api/admin') && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)
  const isNavigation = pathname.startsWith('/admin') && method === 'GET' &&
    (req.headers.get('sec-fetch-dest') === 'document' || req.headers.get('rsc') === '1')
  if (!isApiMutation && !isNavigation) return

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !service) return

  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || null
  const action = describe(method, pathname, isNavigation) +
    (req.cookies.get(COOKIE_VER_COMO)?.value ? ' (ver como o colaborador)' : '')

  await fetch(`${url}/rest/v1/audit_logs`, {
    method: 'POST',
    headers: {
      apikey: service,
      Authorization: `Bearer ${service}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify({
      user_id: user.id,
      user_email: user.email,
      action, method, path: pathname, ip,
    }),
    keepalive: true,
  })
}
