'use client'
import { useState, useEffect } from 'react'
import { ShieldCheck, Users, Activity, CalendarDays, Search, Clock, Globe } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { OnlineUsersPanel, useOnlineUsers } from './online-users-panel'
import { SecaoRecolhivel } from './secao-recolhivel'
import { rotuloDaAcao } from '@/lib/auditoria-rotulos'
import type { BuscaAuditoria, LinhaAuditoria, ResumoAuditoria } from '@/lib/auditoria'

interface Props { resumo: ResumoAuditoria; inicial: BuscaAuditoria }

function fmt(dt: string) {
  return new Date(dt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' })
}

/** Descrição da atividade + nome do candidato envolvido (quando houver). */
function descrever(l: LinhaAuditoria): string {
  const rotulo = rotuloDaAcao(l)
  return l.nome ? `${rotulo} — ${l.nome}` : rotulo
}

const num = (n: number) => n.toLocaleString('pt-BR')

export function AuditoriaManager({ resumo, inicial }: Props) {
  const [userFilter, setUserFilter] = useState('all')
  const [search, setSearch] = useState('')
  const termo = search.trim()
  const semFiltro = userFilter === 'all' && termo === ''
  const chave = JSON.stringify([userFilter, termo])

  // A busca roda no servidor, sobre o histórico inteiro. `chave` diz a que
  // filtro a resposta pertence: enquanto não bate com o atual, está buscando.
  const [resposta, setResposta] = useState<{ chave: string; busca: BuscaAuditoria | null } | null>(null)
  useEffect(() => {
    if (semFiltro) return
    const ctrl = new AbortController()
    const t = setTimeout(async () => {
      try {
        const res = await fetch('/api/admin/auditoria', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ usuario: userFilter === 'all' ? null : userFilter, termo }),
          signal: ctrl.signal,
        })
        const d = await res.json().catch(() => null)
        setResposta({ chave, busca: res.ok ? d as BuscaAuditoria : null })
      } catch {
        if (!ctrl.signal.aborted) setResposta({ chave, busca: null })
      }
    }, 350)
    return () => { clearTimeout(t); ctrl.abort() }
  }, [chave, semFiltro, userFilter, termo])

  const buscando = !semFiltro && resposta?.chave !== chave
  const erro = !semFiltro && !buscando && !resposta?.busca
  const atual = semFiltro ? inicial : resposta?.busca ?? null
  const linhas = atual?.linhas ?? []
  const maxPorUsuario = resumo.usuarios[0]?.total || 1

  const online = useOnlineUsers()

  return (
    <div className="p-4 sm:p-6 max-w-5xl mx-auto space-y-5">
      <div className="flex items-center gap-3">
        <ShieldCheck className="w-6 h-6 text-[#333]" />
        <div>
          <h1 className="text-xl font-bold text-gray-900">Auditoria</h1>
          <p className="text-sm text-muted-foreground mt-0.5">Atividades executadas pelos usuários da plataforma. Toque em um item para abrir.</p>
        </div>
      </div>

      {/* Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border bg-white p-4">
          <Activity className="w-4 h-4 text-muted-foreground mb-1" />
          <p className="text-[11px] uppercase text-muted-foreground">Eventos registrados</p>
          <p className="text-2xl font-bold">{num(resumo.total)}</p>
        </div>
        <div className="rounded-xl border bg-white p-4">
          <CalendarDays className="w-4 h-4 text-muted-foreground mb-1" />
          <p className="text-[11px] uppercase text-muted-foreground">Eventos hoje</p>
          <p className="text-2xl font-bold">{num(resumo.hoje)}</p>
        </div>
        <div className="rounded-xl border bg-white p-4">
          <Users className="w-4 h-4 text-muted-foreground mb-1" />
          <p className="text-[11px] uppercase text-muted-foreground">Usuários com atividade</p>
          <p className="text-2xl font-bold">{num(resumo.usuarios.length)}</p>
        </div>
        <div className="rounded-xl border bg-white p-4">
          <span className="relative flex h-3.5 w-3.5 mb-1">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60" />
            <span className="relative inline-flex rounded-full h-3.5 w-3.5 bg-emerald-500" />
          </span>
          <p className="text-[11px] uppercase text-muted-foreground">Online agora</p>
          <p className="text-2xl font-bold">{online === null ? '—' : online.length}</p>
        </div>
      </div>

      {/* Logados agora */}
      <OnlineUsersPanel online={online} />

      {/* Utilização por usuário */}
      <SecaoRecolhivel
        titulo="Utilização por usuário"
        icone={<Users className="w-4 h-4 text-muted-foreground" aria-hidden />}
        resumo={resumo.desde
          ? `Todas as ações de cada pessoa, desde ${fmt(resumo.desde).slice(0, 10)}.`
          : 'Quantas ações cada pessoa fez e quando foi a última.'}
      >
        <div className="space-y-2.5">
          {resumo.usuarios.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma atividade registrada ainda.</p>}
          {resumo.usuarios.map(u => (
            <div key={u.email}>
              <div className="flex items-center justify-between gap-2 mb-1 text-sm">
                <span className="text-gray-700 truncate">{u.email}</span>
                <span className="text-muted-foreground shrink-0">{num(u.total)} {u.total === 1 ? 'ação' : 'ações'} · último: {fmt(u.ultimo)}</span>
              </div>
              <div className="w-full h-2 bg-gray-100 rounded-full overflow-hidden">
                <div className="h-full rounded-full bg-emerald-500" style={{ width: `${Math.round((u.total / maxPorUsuario) * 100)}%` }} />
              </div>
            </div>
          ))}
        </div>
      </SecaoRecolhivel>

      {/* Atividades recentes: filtros + tabela */}
      <SecaoRecolhivel
        titulo="Atividades recentes"
        icone={<Activity className="w-4 h-4 text-muted-foreground" aria-hidden />}
        resumo="O que cada usuário fez, com data, hora e IP. A busca procura no histórico inteiro."
      >
        <div className="flex flex-wrap gap-2 mb-3">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input className="pl-9" placeholder="Buscar por ação, nome, e-mail, IP ou tela..." value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <select value={userFilter} onChange={e => setUserFilter(e.target.value)}
            className="h-9 border border-gray-300 rounded-md px-3 text-sm bg-white min-w-[200px]">
            <option value="all">Todos os usuários</option>
            {[...resumo.usuarios].sort((a, b) => a.email.localeCompare(b.email)).map(u => (
              <option key={u.email} value={u.email}>{u.email}</option>
            ))}
          </select>
        </div>

        <p className="text-xs text-muted-foreground mb-2" aria-live="polite">
          {buscando ? 'Buscando no histórico…'
            : erro ? <span className="text-red-600">Não foi possível buscar. Tente novamente.</span>
              : atual && `${num(atual.total)} ${atual.total === 1 ? 'atividade' : 'atividades'}${
                atual.total > linhas.length ? ` (mostrando as ${num(linhas.length)} mais recentes)` : ''}`}
        </p>
        <div className={`rounded-lg border overflow-hidden transition-opacity ${buscando ? 'opacity-50' : ''}`}>
          <div className="overflow-auto max-h-[60vh]">
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10 bg-white">
                <tr className="text-[11px] text-muted-foreground uppercase border-b">
                  <th className="text-left px-4 py-2 font-medium">Data / Hora</th>
                  <th className="text-left px-4 py-2 font-medium">Usuário</th>
                  <th className="text-left px-4 py-2 font-medium">Ação</th>
                  <th className="text-left px-4 py-2 font-medium">IP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {linhas.map(l => (
                  <tr key={l.id} className="hover:bg-gray-50">
                    <td className="px-4 py-2 whitespace-nowrap text-gray-600"><span className="inline-flex items-center gap-1"><Clock className="w-3 h-3 text-gray-400" />{fmt(l.created_at)}</span></td>
                    <td className="px-4 py-2 text-gray-800">{l.user_email || '—'}</td>
                    <td className="px-4 py-2 text-gray-800">{descrever(l)}</td>
                    <td className="px-4 py-2 text-gray-500"><span className="inline-flex items-center gap-1"><Globe className="w-3 h-3 text-gray-400" />{l.ip || '—'}</span></td>
                  </tr>
                ))}
                {linhas.length === 0 && !buscando && !erro && <tr><td colSpan={4} className="px-4 py-8 text-center text-muted-foreground">Nenhuma atividade encontrada.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </SecaoRecolhivel>
    </div>
  )
}
