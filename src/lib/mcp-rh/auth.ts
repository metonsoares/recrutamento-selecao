import 'server-only'

/**
 * Autorização da ponte de RH do ChatGPT (/api/mcp/rh).
 *
 * Quem chama é o servidor MCP do Portal (Edge Function bdt-mcp), repassando o
 * MESMO token OAuth que o ChatGPT apresentou a ele. Esta rota NÃO confia no
 * bdt-mcp: refaz a verificação no Portal, que é a fonte da verdade.
 *   1. GET  <Portal>/auth/v1/user       → o token é válido e a sessão existe;
 *   2. RPC  <Portal>/rest/v1/rpc/mcp_contexto (com o mesmo token)
 *      → integração ligada + token emitido para o cliente OAuth cadastrado +
 *        conta na lista de autorizados; devolve os grupos liberados e o
 *        recorte de empresas. Qualquer outra coisa devolve null.
 * Não há segredo compartilhado entre os projetos: a chave do Portal usada
 * aqui é a publishable (pública por design).
 */

const PORTAL_URL = process.env.PORTAL_SUPABASE_URL || 'https://xhqzakikatookphvjewy.supabase.co'
const PORTAL_KEY = process.env.PORTAL_SUPABASE_KEY || 'sb_publishable_5WNUgNJi51Rx3kZIQRtVfA_hVRf1tC9'

export interface ContextoMcp {
  userId: string
  escopos: string[]
  /** ids de `companies` (Recrutamento) liberados; null = todas. */
  empresas: string[] | null
}

async function comTimeout(url: string, init: RequestInit, ms = 10000): Promise<Response> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), ms)
  try {
    return await fetch(url, { ...init, signal: ctrl.signal, cache: 'no-store' })
  } finally { clearTimeout(t) }
}

export async function autorizarMcp(authorization: string | null): Promise<ContextoMcp | null> {
  const token = authorization?.toLowerCase().startsWith('bearer ')
    ? authorization.slice(7).trim()
    : ''
  if (!token) return null

  const cab = { apikey: PORTAL_KEY, Authorization: `Bearer ${token}` }

  const u = await comTimeout(`${PORTAL_URL}/auth/v1/user`, { headers: cab }).catch(() => null)
  if (!u || !u.ok) return null
  const usuario = await u.json().catch(() => null) as { id?: string } | null
  if (!usuario?.id) return null

  const r = await comTimeout(`${PORTAL_URL}/rest/v1/rpc/mcp_contexto`, {
    method: 'POST',
    headers: { ...cab, 'Content-Type': 'application/json' },
    body: '{}',
  }).catch(() => null)
  if (!r || !r.ok) return null
  const ctx = await r.json().catch(() => null) as { escopos?: string[]; empresas_rh?: string[] | null } | null
  if (!ctx || !Array.isArray(ctx.escopos)) return null

  return {
    userId: usuario.id,
    escopos: ctx.escopos,
    empresas: Array.isArray(ctx.empresas_rh) && ctx.empresas_rh.length > 0 ? ctx.empresas_rh : null,
  }
}

export interface AutorizacaoEspelho {
  cnpj: string
  /** "AAAA-MM" */
  competencia: string
  /** A aprovação vale só para este arquivo. */
  sha256: string
  /** Alguém abriu o PDF e conferiu pessoa, unidade e mês. */
  conferencia_manual: boolean
}

/**
 * Este espelho está na lista aprovada pelo master, para a conta deste token?
 * Pergunta ao Portal (RPC mcp_espelho_autorizado, com o próprio token). `null`
 * = não liberado; 'falha' = o Portal não respondeu (quem chama deve recusar).
 */
export async function autorizacaoDoEspelho(
  authorization: string | null, funcionarioId: string, documentoId: string,
): Promise<AutorizacaoEspelho | null | 'falha'> {
  const r = await comTimeout(`${PORTAL_URL}/rest/v1/rpc/mcp_espelho_autorizado`, {
    method: 'POST',
    headers: { apikey: PORTAL_KEY, Authorization: authorization ?? '', 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_funcionario_id: funcionarioId, p_documento_id: documentoId }),
  }).catch(() => null)
  if (!r || !r.ok) return 'falha'
  const a = await r.json().catch(() => 'falha') as Partial<AutorizacaoEspelho> | null | 'falha'
  if (a === 'falha' || a === null) return a
  if (typeof a.cnpj !== 'string' || typeof a.competencia !== 'string' || typeof a.sha256 !== 'string') return null
  return {
    cnpj: a.cnpj,
    competencia: a.competencia,
    sha256: a.sha256,
    conferencia_manual: a.conferencia_manual === true,
  }
}

/**
 * Grava na auditoria do Portal o pedido atendido (que só pode sair se isto
 * devolver 'ok') ou a recusa. Fica aqui, e não só no bdt-mcp, para valer também quando
 * alguém chama a ponte direto com o token da conta. O limite diário é contado
 * lá, na mesma transação. `null` = o Portal não gravou.
 */
export async function registrarEspelho(
  authorization: string | null,
  r: {
    funcionarioId: string; documentoId: string; entrega: boolean; status: 'ok' | 'negado' | 'erro'
    motivo?: string; evidencia?: string; sha256?: string; bytes?: number
  },
): Promise<'ok' | 'limite' | 'negado' | null> {
  const res = await comTimeout(`${PORTAL_URL}/rest/v1/rpc/mcp_espelho_registrar`, {
    method: 'POST',
    headers: { apikey: PORTAL_KEY, Authorization: authorization ?? '', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      p_funcionario_id: r.funcionarioId, p_documento_id: r.documentoId, p_entrega: r.entrega, p_status: r.status,
      p_motivo: r.motivo ?? null, p_evidencia: r.evidencia ?? null, p_sha256: r.sha256 ?? null, p_bytes: r.bytes ?? null,
    }),
  }).catch(() => null)
  if (!res || !res.ok) return null
  const v = await res.json().catch(() => null)
  return v === 'ok' || v === 'limite' || v === 'negado' ? v : null
}
