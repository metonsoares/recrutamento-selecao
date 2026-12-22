'use client'
import { useEffect, useRef, useState } from 'react'

/**
 * CAPTCHA (Cloudflare Turnstile), sempre visível ("Verificando…" e depois "Sucesso!"): só
 * pede um clique quando a Cloudflare fica em dúvida. Mesmo padrão do Portal BDT.
 *
 * Sem NEXT_PUBLIC_TURNSTILE_SITE_KEY não aparece nada e a tela segue sem
 * token. O script vem direto da Cloudflare, sem dependência nova no projeto.
 */
const CHAVE_SITE = (process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '').trim()
const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

interface Turnstile {
  render(el: HTMLElement, opcoes: Record<string, unknown>): string
  reset(id: string): void
  remove(id: string): void
}

declare global {
  interface Window {
    turnstile?: Turnstile
  }
}

export const captchaAtivo = CHAVE_SITE !== ''

/**
 * Valor enviado quando a Cloudflare não carrega: o botão não pode travar,
 * quem decide é o servidor (que recusa, porque não é um token válido).
 */
const INDISPONIVEL = 'indisponivel'

let carregamento: Promise<void> | null = null

function carregarScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve()
  carregamento ??= new Promise<void>((ok, falha) => {
    const s = document.createElement('script')
    s.src = SCRIPT
    s.async = true
    s.onload = () => ok()
    s.onerror = () => {
      carregamento = null
      falha(new Error('turnstile'))
    }
    document.head.appendChild(s)
  })
  return carregamento
}

/** `renovar`: some 1 a cada tentativa recusada, porque o token só vale uma vez. */
export function CaptchaTurnstile({
  onToken,
  renovar,
}: {
  onToken: (token: string) => void
  renovar: number
}) {
  const caixa = useRef<HTMLDivElement>(null)
  const widget = useRef<string | null>(null)
  const avisar = useRef(onToken)
  const [falhou, setFalhou] = useState(false)

  useEffect(() => {
    avisar.current = onToken
  }, [onToken])

  useEffect(() => {
    if (!captchaAtivo) return
    let vivo = true
    carregarScript()
      .then(() => {
        if (!vivo || !caixa.current || !window.turnstile) return
        widget.current = window.turnstile.render(caixa.current, {
          sitekey: CHAVE_SITE,
          appearance: 'always',
          language: 'pt-br',
          callback: (t: string) => avisar.current(t),
          'expired-callback': () => avisar.current(''),
          'error-callback': () => avisar.current(INDISPONIVEL),
        })
      })
      .catch(() => {
        if (!vivo) return
        setFalhou(true)
        avisar.current(INDISPONIVEL)
      })
    return () => {
      vivo = false
      if (widget.current && window.turnstile) window.turnstile.remove(widget.current)
      widget.current = null
    }
  }, [])

  useEffect(() => {
    if (renovar > 0 && widget.current && window.turnstile) {
      avisar.current('')
      window.turnstile.reset(widget.current)
    }
  }, [renovar])

  if (!captchaAtivo) return null
  return (
    <div className="flex flex-col items-center">
      {/* Altura reservada (65px) para a tela não pular enquanto o script carrega. */}
      <div ref={caixa} style={{ minHeight: 65 }} />
      {falhou && (
        <p role="alert" className="text-sm text-destructive text-center">
          Não foi possível carregar a verificação de segurança. Recarregue a página.
        </p>
      )}
    </div>
  )
}
