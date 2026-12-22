import 'server-only'

/**
 * Confere o token do Cloudflare Turnstile no servidor (siteverify).
 *
 * - Sem TURNSTILE_SECRET_KEY o CAPTCHA é pulado (etapa de implantação: a tela
 *   passa a mostrar o widget antes de o servidor passar a exigi-lo).
 * - Sem token, ou token recusado pela Cloudflare: barra.
 * - Cloudflare fora do ar: deixa passar e registra, para o formulário não
 *   parar por causa de terceiros.
 */
const SEGREDO = (process.env.TURNSTILE_SECRET_KEY ?? '').trim()

export async function captchaValido(token: unknown, ip: string | null): Promise<boolean> {
  if (!SEGREDO) return true
  if (typeof token !== 'string' || !token) return false
  try {
    const dados = new URLSearchParams({ secret: SEGREDO, response: token })
    if (ip) dados.set('remoteip', ip)
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: dados,
      signal: AbortSignal.timeout(5_000),
    })
    const corpo = (await r.json()) as { success?: boolean }
    return corpo.success === true
  } catch {
    console.error(JSON.stringify({ evento: 'captcha_indisponivel' }))
    return true
  }
}

export const MSG_CAPTCHA = 'Confirme que você é humano e tente de novo.'
