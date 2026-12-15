/**
 * E-mail pelo Portal BDT: a Edge Function `email-smtp` é a única porta de
 * saída de e-mail do ecossistema (SMTP do Titan, remetente da marca).
 *
 * Ação `send_internal`: servidor-a-servidor com o IMPORT_TOKEN e só para
 * endereços da marca — destino fora de @browniedoton é recusado lá.
 *
 * USO SÓ NO SERVIDOR.
 */

const PORTAL_URL =
  process.env.PORTAL_SUPABASE_URL || 'https://xhqzakikatookphvjewy.supabase.co'
const PORTAL_PUBLISHABLE_KEY =
  process.env.PORTAL_SUPABASE_KEY || 'sb_publishable_5WNUgNJi51Rx3kZIQRtVfA_hVRf1tC9'

/** Mesma regra do `email-smtp` (destinoInternoOk). */
export function emailDaMarca(email: string): boolean {
  return /^[^\s@]+@(?:[a-z0-9-]+\.)*browniedoton\.com(?:\.br)?$/.test(email.trim().toLowerCase())
}

/**
 * Assunto dentro do Latin-1: um travessão no assunto faz o Titan recusar a
 * mensagem inteira com um erro que não tem nada a ver com o assunto.
 */
export function assuntoSeguro(s: string): string {
  return s
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[^\x20-\xFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180)
}

export function escaparHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Devolve null em caso de sucesso ou a mensagem de erro. */
export async function enviarEmailPortal(
  para: string, assunto: string, html: string, texto: string,
): Promise<string | null> {
  const token = process.env.IMPORT_TOKEN
  if (!token) return 'IMPORT_TOKEN ausente no ambiente.'
  try {
    const res = await fetch(`${PORTAL_URL}/functions/v1/email-smtp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-import-token': token,
        apikey: PORTAL_PUBLISHABLE_KEY,
      },
      body: JSON.stringify({ action: 'send_internal', to: para, subject: assuntoSeguro(assunto), text: texto, html }),
      cache: 'no-store',
    })
    const d = await res.json().catch(() => ({})) as { ok?: boolean; error?: string }
    if (!res.ok || d.error) return d.error || `HTTP ${res.status}`
    return null
  } catch (e) {
    return (e as Error).message || 'falha de rede'
  }
}
