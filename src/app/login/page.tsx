'use client'
import { useState, useEffect, useSyncExternalStore } from 'react'
import { createSupabaseBrowserClient } from '@/lib/supabase-browser'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

/**
 * Entrada do Recrutamento: só pelo Portal BDT (decisão do dono, 22/12/2026).
 *
 * Esta tela não tem e-mail e senha. Ela só faz três coisas:
 *  1. recebe a sessão que o magic link do Portal traz na URL e vai ao painel;
 *  2. quem já tem sessão vai direto ao painel;
 *  3. quem chega sem nada é mandado ao Portal (/abrir/recrutamento), que exige
 *     o login de lá e devolve a pessoa para cá já com a sessão.
 */
const PORTAL = (process.env.NEXT_PUBLIC_PORTAL_URL || 'https://portal.browniedoton.com.br').replace(/\/+$/, '')
const ENTRADA_PELO_PORTAL = `${PORTAL}/abrir/recrutamento`

type Estado = 'entrando' | 'portal' | 'saiu' | 'falhou'

/** Trava de laço: no máximo 2 idas automáticas ao Portal por minuto nesta aba. */
function podeIrAoPortal(): boolean {
  try {
    const chave = 'bdt_ida_portal'
    const agora = Date.now()
    const lidas: unknown = JSON.parse(sessionStorage.getItem(chave) ?? '[]')
    const recentes = (Array.isArray(lidas) ? lidas : []).filter(
      (t): t is number => typeof t === 'number' && agora - t < 60_000,
    )
    if (recentes.length >= 2) return false
    sessionStorage.setItem(chave, JSON.stringify([...recentes, agora]))
    return true
  } catch {
    return true // sem sessionStorage (modo restrito): segue sem a trava
  }
}

export default function LoginPage() {
  // Começa em "entrando" no servidor e no cliente (sem erro de hidratação).
  const [estado, setEstado] = useState<Estado>('entrando')
  // Veio do olho "ver como" do Portal sem estar logado aqui: o passe ficou
  // guardado por 4 min e a visualização abre sozinha depois da entrada.
  const aguardandoVerComo = useSyncExternalStore(
    () => () => {},
    () => new URLSearchParams(window.location.search).get('ver_como') === '1',
    () => false,
  )

  useEffect(() => {
    // Captura o hash ANTES de inicializar o client (evita corrida com o
    // detectSessionInUrl do Supabase, que pode limpar o hash antes da leitura).
    const hash = window.location.hash.replace(/^#/, '')
    const busca = new URLSearchParams(window.location.search)
    const supabase = createSupabaseBrowserClient()
    let cancelado = false

    async function entrar() {
      // O magic link do Portal volta com a sessão no hash:
      // #access_token=...&refresh_token=...&type=magiclink
      if (hash.includes('access_token')) {
        const p = new URLSearchParams(hash)
        const access_token = p.get('access_token')
        const refresh_token = p.get('refresh_token')
        if (access_token && refresh_token) {
          const { error } = await supabase.auth.setSession({ access_token, refresh_token })
          if (!error) {
            // reload completo garante que o servidor leia o cookie da sessão
            window.location.replace('/admin')
            return
          }
        }
        if (!cancelado) setEstado('falhou')
        return
      }
      // Link do Portal recusado (vencido ou já usado): o Supabase devolve
      // error=... no hash ou na busca. Não tenta de novo sozinho.
      if (hash.includes('error=') || busca.has('error')) {
        setEstado('falhou')
        return
      }
      // Já autenticado? entra direto
      const { data } = await supabase.auth.getSession()
      if (cancelado) return
      if (data.session) { window.location.replace('/admin'); return }
      // Acabou de sair: fica aqui, senão o Portal devolveria a pessoa logada.
      if (busca.get('saiu') === '1') { setEstado('saiu'); return }
      if (!podeIrAoPortal()) { setEstado('falhou'); return }
      setEstado('portal')
      window.location.replace(ENTRADA_PELO_PORTAL)
    }

    entrar()
    return () => { cancelado = true }
  }, [])

  const esperando = estado === 'entrando' || estado === 'portal'

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-[oklch(0.20_0.03_150)] to-[oklch(0.28_0.04_150)] p-4">
      <Card className="w-full max-w-[400px] shadow-2xl">
        <CardHeader className="text-center space-y-2 pb-6">
          <div className="mx-auto w-16 h-16 bg-[oklch(0.88_0.08_85)] rounded-2xl flex items-center justify-center text-2xl font-bold text-[oklch(0.20_0.03_150)]">
            BT
          </div>
          <CardTitle className="text-xl sm:text-2xl font-bold">Banco de Talentos do Ton</CardTitle>
          <CardDescription>O acesso é feito pelo Portal BDT</CardDescription>
          {aguardandoVerComo && (
            <p className="rounded-lg bg-amber-50 border border-amber-300 px-3 py-2 text-[13px] text-amber-900 text-left">
              Para ver como o colaborador, a entrada é pelo Portal, nesta mesma janela do navegador,
              nos próximos 4 minutos. A visualização abre sozinha.
            </p>
          )}
        </CardHeader>
        <CardContent>
          {esperando ? (
            <div className="flex flex-col items-center gap-3 py-6 text-center" role="status">
              <div className="w-6 h-6 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
              <p className="text-sm text-muted-foreground">
                {estado === 'portal' ? 'Abrindo o Portal BDT…' : 'Entrando…'}
              </p>
              {estado === 'portal' && (
                <a href={ENTRADA_PELO_PORTAL} className="text-sm text-primary underline underline-offset-4">
                  Se não abrir sozinho, toque aqui
                </a>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-4 py-2 text-center">
              <p className="text-sm text-muted-foreground" role={estado === 'falhou' ? 'alert' : undefined}>
                {estado === 'saiu'
                  ? 'Você saiu do Recrutamento.'
                  : 'Não foi possível entrar. Entre de novo pelo Portal BDT.'}
              </p>
              <a href={ENTRADA_PELO_PORTAL} className={buttonVariants({ className: 'w-full min-h-11' })}>
                Entrar pelo Portal BDT
              </a>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
