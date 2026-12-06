import { cache } from 'react'
import type { User } from '@supabase/supabase-js'
import { createSupabaseServerClient } from '@/lib/supabase-server'
import { createPortalClient } from '@/lib/portal-supabase'
import { portalBridge } from '@/lib/portal-bridge'
import { perfilToRole, type Role } from '@/lib/permissions'
import { visualizacaoDoCookie, type VerComoAtivo } from '@/lib/ver-como'

/**
 * "Donos" do sistema: SEMPRE Master (break-glass). Garante que o administrador
 * principal nunca seja trancado para fora se a RPC do Portal ficar indisponível
 * (o Portal sobrescreve o user_metadata com o perfil geral 'operador'). Aplica-se
 * a todos os pontos que resolvem role (telas, guards e rotas de API). Override via
 * env OWNER_EMAILS (lista separada por vírgula).
 */
const OWNER_EMAILS = (process.env.OWNER_EMAILS ?? 'meton@browniedoton.com.br')
  .split(',').map(e => e.trim().toLowerCase()).filter(Boolean)

export function isOwnerEmail(email: string | null | undefined): boolean {
  return !!email && OWNER_EMAILS.includes(email.trim().toLowerCase())
}

/**
 * Perfil de acesso lido AO VIVO no Supabase do Portal BDT (RPC pública por e-mail).
 * - super_admin no Portal → 'master' (acesso direto a qualquer app);
 * - colaborador com perfil para o app Recrutamento → esse perfil;
 * - colaborador sem acesso ao app → 'externo' (sem painel);
 * - NÃO é colaborador (conta local) ou Portal indisponível → null (usa fallback do metadata).
 * Memoizado por request.
 */
export const resolvePortalRole = cache(async (email: string): Promise<Role | null> => {
  if (!email) return null
  if (isOwnerEmail(email)) return 'master' // dono nunca trava, mesmo com Portal fora do ar

  // Caminho seguro: Edge Function do Portal autenticada por IMPORT_TOKEN
  // (a bridge respondeu = resultado final, mesmo que o perfil seja null).
  const viaBridge = await portalBridge<{ perfil: string | null }>('perfil', { email })
  if (viaBridge) {
    const perfil = viaBridge.perfil?.trim()
    if (!perfil) return null
    return perfil === 'master' ? 'master' : perfilToRole(perfil)
  }

  // Fallback legado (token ausente no env ou bridge indisponível): RPC direta
  // com a chave publishable. Deixa de funcionar quando a migration 0067 do
  // Portal revogar `anon` — aí a bridge acima é o único caminho.
  try {
    const portal = createPortalClient()
    const { data, error } = await portal.rpc('recrutamento_perfil', { p_email: email })
    if (error) return null
    const perfil = (data as string | null)?.trim()
    if (!perfil) return null
    return perfil === 'master' ? 'master' : perfilToRole(perfil)
  } catch {
    return null
  }
})

/**
 * Usuário logado + perfil efetivo. O perfil vem do Portal, SEMPRE.
 *
 * Até 20/10/2026 isto caía em `roleFromMetadata(user.user_metadata)` quando o
 * Portal não resolvia — e `user_metadata` é gravável pelo próprio titular, com
 * um `supabase.auth.updateUser({ data: { perfil: 'master' } })` no navegador.
 * Ou seja: qualquer conta logada podia se promover a master, e duas contas
 * reais já tinham `master` ali sem o Portal conhecê-las.
 *
 * Agora `null` do Portal significa NEGAR (perfil `externo`, sem painel), nos
 * dois casos em que ele acontece: o Portal respondeu que a pessoa não tem
 * acesso a este app, ou o Portal não pôde ser consultado. Acesso que não dá
 * para verificar não é acesso. A única exceção é o break-glass por
 * OWNER_EMAILS, resolvido antes disso em `resolvePortalRole`.
 */
export const getEffectiveRole = cache(async (): Promise<{
  user: User | null
  role: Role
  /** Papel do próprio usuário logado (difere de `role` só no "ver como"). */
  papelReal: Role
  /** "Ver como o colaborador" ativo: `role` é o da pessoa, nada grava. */
  verComo: VerComoAtivo | null
}> => {
  const supabase = await createSupabaseServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { user: null, role: 'externo', papelReal: 'externo', verComo: null }
  const portalRole = await resolvePortalRole(user.email ?? '')
  if (!portalRole) {
    // Sem e-mail no log: serve para diagnosticar indisponibilidade do Portal,
    // não para rastrear pessoa.
    console.warn('[perfil] Portal não confirmou o acesso — negando (externo).')
    return { user, role: 'externo', papelReal: 'externo', verComo: null }
  }
  // "Ver como": só vale para quem É master agora (conferido ao vivo acima) e
  // só para a visualização que esse mesmo master abriu. O papel efetivo passa
  // a ser o da pessoa — nunca mais que master, e a escrita fica bloqueada no
  // proxy enquanto o cookie existir (lib/ver-como.ts).
  if (portalRole === 'master' && user.email) {
    const verComo = await visualizacaoDoCookie(user.email)
    if (verComo) return { user, role: verComo.alvoRole, papelReal: portalRole, verComo }
  }
  return { user, role: portalRole, papelReal: portalRole, verComo: null }
})
