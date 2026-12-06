import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { cache } from 'react'
import { cookies } from 'next/headers'
import { createSupabaseServiceClient } from '@/lib/supabase-server'
import type { Role } from '@/lib/permissions'

/**
 * "Ver como o colaborador" — o master vê o Recrutamento com o PERFIL de outra
 * pessoa, sem poder gravar nada.
 *
 * Como funciona (nenhuma sessão da pessoa é criada):
 *  1. Portal → Colaboradores → olho: a Edge Function `ver-como` do Portal (só
 *     super_admin) assina um PASSE com o IMPORT_TOKEN — e-mail do master,
 *     e-mail/nome/perfil da pessoa, validade de 2 min e um id de uso único.
 *  2. `/api/ver-como?t=<passe>` confere a assinatura, a validade, que quem
 *     está logado AQUI é aquele mesmo master e que o Portal ainda o vê como
 *     master. Registra em `ver_como_visualizacoes` (o id do passe é único:
 *     passe repetido é recusado) e grava um cookie httpOnly aleatório.
 *  3. Com o cookie válido, `getEffectiveRole` devolve o papel da PESSOA: telas,
 *     menus e guards passam a responder como ela. O usuário continua sendo o
 *     master (é a sessão dele), por 30 minutos no máximo.
 *  4. Enquanto o cookie existir — válido, vencido ou adulterado — o proxy
 *     recusa toda gravação (qualquer método que não seja GET/HEAD/OPTIONS e
 *     os GET que gravam), menos o próprio "Encerrar".
 */

import { COOKIE_VER_COMO } from '@/lib/ver-como-nomes'
export { COOKIE_VER_COMO, COOKIE_VER_COMO_PENDENTE, VER_COMO_PENDENTE_MINUTOS } from '@/lib/ver-como-nomes'
export const VER_COMO_MINUTOS = 30
/** Validade máxima do passe assinado pelo Portal. */
const PASSE_SEGUNDOS_MAX = 5 * 60

export type PasseVerComo = {
  v: 1
  /** e-mail do master que pediu */
  m: string
  /** e-mail da pessoa */
  a: string
  /** nome da pessoa */
  n: string | null
  /** perfil da pessoa no Recrutamento (como o Portal informa) */
  p: string
  /** ficha no Portal */
  c: string | null
  /** vence em (epoch, segundos) */
  exp: number
  /** id de uso único */
  j: string
}

function b64urlDecode(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

/**
 * Confere assinatura e validade do passe. Devolve null em qualquer problema
 * (sem dizer qual: quem forja passe não aprende nada com o erro).
 */
export function lerPasse(passe: string | null | undefined): PasseVerComo | null {
  const token = process.env.IMPORT_TOKEN
  if (!token || !passe || passe.length > 4096) return null
  const [corpo, assinatura, sobra] = passe.split('.')
  if (!corpo || !assinatura || sobra !== undefined) return null

  const esperada = createHmac('sha256', token).update(`ver-como-v1.${corpo}`).digest()
  const recebida = b64urlDecode(assinatura)
  if (recebida.length !== esperada.length || !timingSafeEqual(recebida, esperada)) return null

  let dados: PasseVerComo
  try {
    dados = JSON.parse(b64urlDecode(corpo).toString('utf8')) as PasseVerComo
  } catch {
    return null
  }
  const agora = Math.floor(Date.now() / 1000)
  if (
    dados?.v !== 1 ||
    typeof dados.m !== 'string' || !dados.m.includes('@') ||
    typeof dados.a !== 'string' || !dados.a.includes('@') ||
    typeof dados.p !== 'string' || !dados.p.trim() ||
    typeof dados.j !== 'string' || dados.j.length < 16 || dados.j.length > 100 ||
    typeof dados.exp !== 'number' || dados.exp <= agora || dados.exp > agora + PASSE_SEGUNDOS_MAX
  ) {
    return null
  }
  return dados
}

export function novoSegredoCookie(): string {
  return randomBytes(32).toString('base64url')
}

export function hashSegredo(segredo: string): string {
  return createHash('sha256').update(segredo).digest('hex')
}

export type VerComoAtivo = {
  id: string
  alvoNome: string | null
  alvoEmail: string
  alvoPerfil: string
  alvoRole: Role
  expiraEm: string
}

/**
 * Visualização ativa ligada ao cookie desta requisição, se for do master
 * `masterEmail`. Memoizado por requisição.
 */
export const visualizacaoDoCookie = cache(async (masterEmail: string): Promise<VerComoAtivo | null> => {
  const segredo = (await cookies()).get(COOKIE_VER_COMO)?.value
  if (!segredo || segredo.length > 200 || !masterEmail) return null
  const supabase = await createSupabaseServiceClient()
  const { data } = await supabase
    .from('ver_como_visualizacoes')
    .select('id, master_email, alvo_nome, alvo_email, alvo_perfil, alvo_role, expira_em, encerrada_em')
    .eq('token_hash', hashSegredo(segredo))
    .maybeSingle()
  if (!data || data.encerrada_em) return null
  if (new Date(data.expira_em as string).getTime() <= Date.now()) return null
  if (String(data.master_email).toLowerCase() !== masterEmail.trim().toLowerCase()) return null
  return {
    id: data.id as string,
    alvoNome: (data.alvo_nome as string | null) ?? null,
    alvoEmail: data.alvo_email as string,
    alvoPerfil: data.alvo_perfil as string,
    alvoRole: data.alvo_role as Role,
    expiraEm: data.expira_em as string,
  }
})

/** Há cookie de visualização nesta requisição (válido ou não)? */
export async function temCookieVerComo(): Promise<boolean> {
  return !!(await cookies()).get(COOKIE_VER_COMO)?.value
}
