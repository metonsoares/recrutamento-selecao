'use client'
import { useState, useEffect, useSyncExternalStore } from 'react'
import { createSupabaseBrowserClient } from '@/lib/supabase-browser'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

/**
 * Entrada do Recrutamento: só pelo card do Portal BDT (decisão do dono,
 * 22/12/2026).
 *
 * Esta tela não tem e-mail e senha e NÃO inicia login nenhum. Ela só:
 *  1. recebe a sessão que o magic link do Portal traz na URL (a pessoa clicou
 *     no card do Recrutamento, logada no Portal) e vai ao painel;
 *  2. leva ao painel quem já tem sessão aberta;
 *  3. para todo o resto, mostra "Acesso negado".
 *
 * Por segurança (pedido do dono), a tela NÃO diz como se entra: nada de
 * mencionar o Portal, nem link, nem instrução. Não mandar ao Portal sozinho
 * nem oferecer atalho de entrada.
 */
type Estado = 'entrando' | 'negado' | 'saiu'

export default function LoginPage() {
  // Começa em "entrando" no servidor e no cliente (sem erro de hidratação).
  const [estado, setEstado] = useState<Estado>('entrando')
  // Veio do olho "ver como" sem estar logado aqui: o passe ficou guardado por
  // 4 min e a visualização abre sozinha depois da entrada.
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
      // O magic link volta com a sessão no hash:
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
        if (!cancelado) setEstado('negado')
        return
      }
      // Link recusado (vencido ou já usado): o Supabase devolve error=... no
      // hash ou na busca.
      if (hash.includes('error=') || busca.has('error')) {
        setEstado('negado')
        return
      }
      // Sessão já aberta? vai ao painel
      const { data } = await supabase.auth.getSession()
      if (cancelado) return
      if (data.session) { window.location.replace('/admin'); return }
      setEstado(busca.get('saiu') === '1' ? 'saiu' : 'negado')
    }

    entrar()
    return () => { cancelado = true }
  }, [])

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-[oklch(0.20_0.03_150)] to-[oklch(0.28_0.04_150)] p-4">
      <Card className="w-full max-w-[400px] shadow-2xl">
        <CardHeader className="text-center space-y-2 pb-6">
          <div className="mx-auto w-16 h-16 bg-[oklch(0.88_0.08_85)] rounded-2xl flex items-center justify-center text-2xl font-bold text-[oklch(0.20_0.03_150)]">
            BT
          </div>
          <CardTitle className="text-xl sm:text-2xl font-bold">Banco de Talentos do Ton</CardTitle>
          {aguardandoVerComo && (
            <p className="rounded-lg bg-amber-50 border border-amber-300 px-3 py-2 text-[13px] text-amber-900 text-left">
              Visualização pendente: ela abre sozinha se você entrar nesta mesma janela do navegador
              nos próximos 4 minutos.
            </p>
          )}
        </CardHeader>
        <CardContent>
          {estado === 'entrando' ? (
            <div className="flex flex-col items-center gap-3 py-6 text-center" role="status">
              <div className="w-6 h-6 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
              <p className="text-sm text-muted-foreground">Entrando…</p>
            </div>
          ) : estado === 'saiu' ? (
            <p className="py-4 text-center text-sm text-muted-foreground">Você saiu do Recrutamento.</p>
          ) : (
            <p className="py-4 text-center text-lg font-semibold text-destructive" role="alert">
              Acesso negado
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
