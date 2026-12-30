'use client'
import { useState, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import { Search, CalendarX, X, Loader2, CheckCircle2, AlertCircle, Download, Clock, FileText, FileSpreadsheet } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select'
import { formatName, contemBusca } from '@/lib/helpers'
import { gerarXlsxAbas, baixarArquivo } from '@/lib/xlsx'
import { FotoColaborador } from '@/components/admin/foto-colaborador'
import { dataBr } from '@/lib/aviso-previo'
import { perguntarFolhaFechada } from '@/lib/falta-mes-fechado'
import {
  CAMPOS_RELATORIO, formatarCnpj, gerarRelatorioContratadosPdf,
  type CampoRelatorio, type EmpresaRelatorio,
} from '@/lib/relatorio-contratados'

interface ContratadoRow {
  id: string
  full_name: string
  phone: string | null
  email: string | null
  city: string | null
  created_at: string
  appId: string | null
  appStatus: string | null
  finalScore: number | null
  jobTitle: string
  companyName: string | null
  photoUrl: string | null
  pendencia: 'ok' | 'pendente'
  /** Último dia do aviso prévio, quando está cumprindo (e quem vê pode saber). */
  avisoAte: string | null
}

interface Props {
  rows: ContratadoRow[]
  companyOptions: string[]
  /** Empresas com contratados, com id — para escolher no relatório. */
  empresasRelatorio: { id: string; nome: string }[]
  /** Campos que este perfil pode pôr no relatório (CPF, salário, banco… dependem da permissão). */
  camposPermitidos: CampoRelatorio[]
}

export function ContratadosTable({ rows, companyOptions, empresasRelatorio, camposPermitidos }: Props) {
  const router = useRouter()
  const [search, setSearch] = useState('')
  const [companyFilter, setCompanyFilter] = useState('all')
  const [faltaOpen, setFaltaOpen] = useState(false)
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null)

  const filtered = useMemo(() => {
    return rows
      .filter(r => {
        if (!search.trim()) return true
        return contemBusca(r.full_name, search)
      })
      .filter(r => {
        if (companyFilter === 'all') return true
        return r.companyName === companyFilter
      })
      .sort((a, b) => a.full_name.localeCompare(b.full_name, 'pt-BR'))
  }, [rows, search, companyFilter])

  const [exportOpen, setExportOpen] = useState(false)
  // A janela já abre na empresa filtrada na tela, se houver.
  const empresaInicial = empresasRelatorio.find(e => e.nome === companyFilter)?.id ?? 'todas'

  return (
    <div className="space-y-3">
      {/* Toast */}
      {toast && (
        <div className={`fixed bottom-5 right-5 z-50 flex items-center gap-2 px-4 py-3 rounded-xl shadow-lg text-sm font-medium ${toast.type === 'ok' ? 'bg-emerald-600 text-white' : 'bg-red-600 text-white'}`}>
          {toast.type === 'ok' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          {toast.msg}
        </div>
      )}

      {/* Filtros */}
      <div className="flex flex-wrap gap-2">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input
            className="pl-9"
            placeholder="Buscar por nome..."
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </div>
        <Select value={companyFilter} onValueChange={v => v && setCompanyFilter(v)}>
          <SelectTrigger className="w-[200px]">
            <span className="line-clamp-1 text-left flex-1">{companyFilter === 'all' ? 'Empresa' : companyFilter}</span>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todas as empresas</SelectItem>
            {companyOptions.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button variant="outline" onClick={() => setExportOpen(true)} disabled={rows.length === 0} className="gap-1.5 shrink-0">
          <Download className="w-4 h-4" />
          Exportar
        </Button>
        <Button onClick={() => setFaltaOpen(true)} className="gap-1.5 shrink-0">
          <CalendarX className="w-4 h-4" />
          Inserir faltas
        </Button>
      </div>

      {/* Contador */}
      <p className="text-xs text-muted-foreground">
        {filtered.length} contratado{filtered.length !== 1 ? 's' : ''}
        {(search || companyFilter !== 'all') ? ' encontrado' + (filtered.length !== 1 ? 's' : '') : ''}
      </p>

      {/* Tabela */}
      <div className="bg-white rounded-xl border shadow-sm overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-gray-50 text-xs text-muted-foreground uppercase tracking-wide">
              <th className="px-4 py-3 text-left font-medium">Nome</th>
              <th className="px-4 py-3 text-left font-medium">Empresa</th>
              <th className="px-4 py-3 text-left font-medium">Cargo</th>
              <th className="px-4 py-3 text-left font-medium hidden md:table-cell">Contato</th>
              <th className="px-4 py-3 text-center font-medium">Pendências</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {filtered.map(c => (
              <tr
                key={c.id}
                className="hover:bg-gray-50 transition-colors cursor-pointer group"
                onClick={() => router.push(`/admin/candidatos/${c.id}`)}
              >
                {/* Nome + foto */}
                <td className="px-4 py-3">
                  <div className="flex items-center gap-3">
                    <FotoColaborador url={c.photoUrl} nome={c.full_name} corFallback="bg-emerald-100" corTexto="text-emerald-700" />
                    <div className="min-w-0">
                      <p className="font-medium text-gray-900 group-hover:text-emerald-700 transition-colors">{formatName(c.full_name)}</p>
                      {c.avisoAte && (
                        <span className="inline-flex items-center gap-1 mt-0.5 px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold bg-amber-100 text-amber-900 border border-amber-300">
                          <Clock className="w-3 h-3" />Aviso até {dataBr(c.avisoAte)}
                        </span>
                      )}
                    </div>
                  </div>
                </td>

                {/* Empresa */}
                <td className="px-4 py-3">
                  {c.companyName ? (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-700 border border-gray-200">
                      {c.companyName}
                    </span>
                  ) : (
                    <span className="text-xs text-gray-300">—</span>
                  )}
                </td>

                {/* Cargo (vaga) */}
                <td className="px-4 py-3">
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                    {c.jobTitle}
                  </span>
                </td>

                {/* Contato */}
                <td className="px-4 py-3 text-gray-600 hidden md:table-cell">
                  <p>{c.phone || '—'}</p>
                  {c.email && <p className="text-xs text-muted-foreground truncate max-w-[160px]">{c.email}</p>}
                </td>

                {/* Pendências */}
                <td className="px-4 py-3 text-center">
                  {c.pendencia === 'ok' ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-700">
                      <CheckCircle2 className="w-3 h-3" />Ok
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-700">
                      <AlertCircle className="w-3 h-3" />Pendente
                    </span>
                  )}
                </td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center text-sm text-muted-foreground">
                  Nenhum contratado encontrado com os filtros aplicados.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Modal Exportar relatório */}
      {exportOpen && (
        <ExportarRelatorioModal
          empresas={empresasRelatorio}
          camposPermitidos={camposPermitidos}
          empresaInicial={empresaInicial}
          onClose={() => setExportOpen(false)}
        />
      )}

      {/* Modal Inserir faltas */}
      {faltaOpen && (
        <InserirFaltasModal
          rows={rows}
          companyOptions={companyOptions}
          onClose={() => setFaltaOpen(false)}
          onDone={(n) => { setFaltaOpen(false); setToast({ type: 'ok', msg: `${n} falta${n !== 1 ? 's' : ''} registrada${n !== 1 ? 's' : ''}.` }); setTimeout(() => setToast(null), 4000) }}
          onError={(m) => { setToast({ type: 'err', msg: m }); setTimeout(() => setToast(null), 4000) }}
        />
      )}
    </div>
  )
}

// ─── Modal do relatório (botão Exportar) ──────────────────────────────────────

function ExportarRelatorioModal({
  empresas, camposPermitidos, empresaInicial, onClose,
}: {
  empresas: { id: string; nome: string }[]
  camposPermitidos: CampoRelatorio[]
  empresaInicial: string
  onClose: () => void
}) {
  const disponiveis = CAMPOS_RELATORIO.filter(c => camposPermitidos.includes(c.key))
  const [empresa, setEmpresa] = useState(empresaInicial)
  const [marcados, setMarcados] = useState<Set<CampoRelatorio>>(
    new Set(camposPermitidos.includes('cargo') ? ['cargo'] : []),
  )
  const [formato, setFormato] = useState<'pdf' | 'xlsx'>('pdf')
  const [gerando, setGerando] = useState(false)
  const [erro, setErro] = useState('')

  const todosMarcados = disponiveis.length > 0 && disponiveis.every(c => marcados.has(c.key))

  function alternar(k: CampoRelatorio) {
    setMarcados(prev => {
      const n = new Set(prev)
      if (n.has(k)) n.delete(k); else n.add(k)
      return n
    })
  }

  async function gerar() {
    setErro('')
    setGerando(true)
    try {
      // Na ordem da lista, não na ordem em que foram clicados.
      const campos = disponiveis.map(c => c.key).filter(k => marcados.has(k))
      const res = await fetch('/api/admin/relatorio-contratados', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ empresa, campos }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Erro ao montar o relatório.')
      const lista = (json.empresas ?? []) as EmpresaRelatorio[]
      if (lista.length === 0) throw new Error('Nenhum funcionário contratado para esta seleção.')

      const nomeEmpresa = empresa === 'todas' ? '' : '-' + (empresas.find(e => e.id === empresa)?.nome ?? '').replace(/[^\w]+/g, '-')
      if (formato === 'pdf') {
        baixarArquivo(await gerarRelatorioContratadosPdf(lista, campos), `contratados${nomeEmpresa}.pdf`)
      } else {
        // Uma aba por empresa (pedido do dono, 04/12/2026), com o mesmo
        // cabeçalho do PDF: razão social, CNPJ e unidade, depois a tabela.
        const rotulos = campos.map(k => CAMPOS_RELATORIO.find(c => c.key === k)?.rotulo ?? k)
        const abas = lista.map(e => ({
          nome: e.apelido || e.nome,
          // Título (0), cabeçalho da tabela (3) e a linha de total, que fica
          // depois dos funcionários e de uma linha em branco (como no PDF).
          negrito: [0, 3, 5 + e.funcionarios.length],
          linhas: [
            [e.nome],
            [e.cnpj ? `CNPJ: ${formatarCnpj(e.cnpj)}` : 'CNPJ não cadastrado', e.apelido && e.apelido !== e.nome ? e.apelido : ''],
            [],
            ['Nome', ...rotulos],
            ...e.funcionarios.map(f => [f.nome, ...campos.map(k => f[k] ?? '')]),
            [],
            ['Total de funcionários', e.funcionarios.length],
          ],
        }))
        baixarArquivo(await gerarXlsxAbas(abas), `contratados${nomeEmpresa}.xlsx`)
      }
      onClose()
    } catch (e) {
      setErro((e as Error).message || 'Erro ao gerar o relatório.')
      setGerando(false)
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center bg-black/40 backdrop-blur-sm p-0 sm:p-4">
      <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-xl w-full max-w-lg max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b">
          <h2 className="text-base font-semibold text-gray-900">Exportar relatório de contratados</h2>
          <button onClick={onClose} aria-label="Fechar" className="p-1 rounded-lg hover:bg-gray-100 text-gray-400"><X className="w-4 h-4" /></button>
        </div>

        <div className="px-5 py-4 space-y-4 overflow-y-auto">
          {/* Empresa */}
          <div className="space-y-1">
            <label className="text-xs font-medium text-gray-600">Empresa</label>
            <select value={empresa} onChange={e => setEmpresa(e.target.value)}
              className="h-10 w-full border border-gray-300 rounded-md px-3 text-sm bg-white">
              <option value="todas">Todas as empresas (uma por página)</option>
              {empresas.map(e => <option key={e.id} value={e.id}>{e.nome}</option>)}
            </select>
            <p className="text-[11px] text-muted-foreground">Cada página traz o nome da empresa e o CNPJ no cabeçalho.</p>
          </div>

          {/* Campos */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-gray-600">O que entra no relatório</label>
              {disponiveis.length > 0 && (
                <button type="button" className="text-xs text-primary hover:underline"
                  onClick={() => setMarcados(todosMarcados ? new Set() : new Set(disponiveis.map(c => c.key)))}>
                  {todosMarcados ? 'Desmarcar todos' : 'Marcar todos'}
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              <label className="flex items-center gap-2.5 px-3 py-2 rounded-lg border bg-gray-50 text-sm text-gray-500">
                <input type="checkbox" checked disabled className="accent-primary w-4 h-4" />
                Nome do funcionário <span className="text-[10.5px]">(sempre)</span>
              </label>
              {disponiveis.map(c => (
                <label key={c.key}
                  className={`flex items-center gap-2.5 px-3 py-2 rounded-lg border text-sm cursor-pointer transition-colors ${marcados.has(c.key) ? 'border-emerald-300 bg-emerald-50 text-gray-900' : 'hover:bg-gray-50 text-gray-700'}`}>
                  <input type="checkbox" checked={marcados.has(c.key)} onChange={() => alternar(c.key)} className="accent-primary w-4 h-4" />
                  {c.rotulo}
                </label>
              ))}
            </div>
          </div>

          {/* Formato */}
          <div className="space-y-1">
            <label className="text-xs font-medium text-gray-600">Formato</label>
            <div className="grid grid-cols-2 gap-2">
              {([['pdf', 'PDF', FileText], ['xlsx', 'Excel', FileSpreadsheet]] as const).map(([v, rotulo, Icone]) => (
                <button key={v} type="button" onClick={() => setFormato(v)}
                  className={`flex items-center justify-center gap-2 h-10 rounded-lg border text-sm font-medium transition-colors ${formato === v ? 'border-emerald-600 bg-emerald-50 text-emerald-800' : 'text-gray-600 hover:bg-gray-50'}`}>
                  <Icone className="w-4 h-4" />{rotulo}
                </button>
              ))}
            </div>
          </div>

          {erro && <p className="text-xs text-red-600 flex items-center gap-1.5"><AlertCircle className="w-3.5 h-3.5 shrink-0" />{erro}</p>}
        </div>

        <div className="flex justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-none sm:rounded-b-2xl">
          <Button variant="outline" onClick={onClose} disabled={gerando}>Cancelar</Button>
          <Button onClick={gerar} disabled={gerando} className="gap-1.5">
            {gerando ? <><Loader2 className="w-3.5 h-3.5 animate-spin" />Gerando...</> : <><Download className="w-3.5 h-3.5" />Gerar relatório</>}
          </Button>
        </div>
      </div>
    </div>
  )
}

// ─── Modal de lançamento de faltas em lote ────────────────────────────────────

function InserirFaltasModal({
  rows, companyOptions, onClose, onDone, onError,
}: {
  rows: ContratadoRow[]
  companyOptions: string[]
  onClose: () => void
  onDone: (count: number) => void
  onError: (msg: string) => void
}) {
  const [company, setCompany] = useState('')
  const [date, setDate] = useState('')
  const [kind, setKind] = useState('injustificada')
  const [days, setDays] = useState('1')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const funcionarios = useMemo(() => {
    return rows
      .filter(r => company ? r.companyName === company : false)
      .sort((a, b) => a.full_name.localeCompare(b.full_name, 'pt-BR'))
  }, [rows, company])

  function toggle(id: string) {
    setSelected(prev => {
      const n = new Set(prev)
      if (n.has(id)) n.delete(id); else n.add(id)
      return n
    })
  }

  async function handleSubmit() {
    setError('')
    if (!company) { setError('Selecione a empresa.'); return }
    if (!date) { setError('Informe a data da falta.'); return }
    if (selected.size === 0) { setError('Selecione ao menos um funcionário.'); return }
    setSaving(true)
    try {
      const ids = Array.from(selected)
      const enviar = (id: string, confirmado: boolean) =>
        fetch(`/api/admin/candidatos/${id}/absences`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ absence_date: date, days: Number(days) || 1, kind, confirmar_mes_fechado: confirmado }),
        })
      // Falha de rede de UM envio não pode derrubar o lote: os outros já
      // gravaram, e repetir tudo lançaria a falta em dobro para eles.
      const results = await Promise.all(ids.map(async id => {
        try {
          const res = await enviar(id, false)
          if (res.ok) return { id, ok: true, aviso: '' }
          const j = await res.json().catch(() => ({}))
          return { id, ok: false, aviso: res.status === 409 && j.mes_fechado === true ? String(j.aviso ?? '') : '' }
        } catch { return { id, ok: false, aviso: '' } }
      }))
      let ok = results.filter(r => r.ok).length

      // Quem está em folha já aprovada daquele mês: uma pergunta só para o lote.
      const fechados = results.filter(r => r.aviso)
      if (fechados.length > 0) {
        const quantos = fechados.length === ids.length
          ? ''
          : ` Isso vale para ${fechados.length} dos ${ids.length} selecionados.`
        if (await perguntarFolhaFechada(fechados[0].aviso + quantos, 'lancar')) {
          const repetidos = await Promise.all(fechados.map(r => enviar(r.id, true).then(x => x.ok).catch(() => false)))
          ok += repetidos.filter(Boolean).length
        } else if (ok === 0) {
          // Desistiu e nada foi lançado: volta para a janela, sem erro.
          setSaving(false)
          return
        }
      }
      if (ok === 0) throw new Error('Falha ao registrar.')
      onDone(ok)
    } catch (e) {
      onError((e as Error).message || 'Erro ao registrar faltas.')
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b">
          <h2 className="text-base font-semibold text-gray-900">Inserir faltas</h2>
          <button onClick={onClose} className="p-1 rounded-lg hover:bg-gray-100 text-gray-400"><X className="w-4 h-4" /></button>
        </div>

        <div className="px-5 py-4 space-y-3 overflow-y-auto">
          {/* Empresa */}
          <div className="space-y-1">
            <label className="text-xs font-medium text-gray-600">Empresa *</label>
            <select value={company} onChange={e => { setCompany(e.target.value); setSelected(new Set()) }}
              className="h-9 w-full border border-gray-300 rounded-md px-3 text-sm bg-white">
              <option value="">Selecionar empresa...</option>
              {companyOptions.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>

          {/* Data + tipo + dias */}
          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-gray-600">Data da falta *</label>
              <Input type="date" value={date} onChange={e => setDate(e.target.value)} />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-gray-600">Tipo</label>
              <select value={kind} onChange={e => setKind(e.target.value)}
                className="h-9 w-full border border-gray-300 rounded-md px-2 text-sm bg-white">
                <option value="injustificada">Injustificada</option>
                <option value="afastamento">Afastamento</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-gray-600">Qtd. dias</label>
              <Input type="number" min={1} value={days} onChange={e => setDays(e.target.value)} />
            </div>
          </div>

          {/* Lista de funcionários */}
          <div className="space-y-1">
            <label className="text-xs font-medium text-gray-600">
              Funcionários contratados {company && `(${funcionarios.length})`}
            </label>
            {!company ? (
              <p className="text-sm text-muted-foreground text-center py-6 border rounded-lg bg-gray-50">
                Selecione uma empresa para listar os funcionários.
              </p>
            ) : funcionarios.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6 border rounded-lg bg-gray-50">
                Nenhum funcionário contratado nesta empresa.
              </p>
            ) : (
              <div className="border rounded-lg divide-y max-h-56 overflow-y-auto">
                {funcionarios.map(f => (
                  <label key={f.id} className="flex items-center gap-3 px-3 py-2 cursor-pointer hover:bg-gray-50">
                    <input type="checkbox" checked={selected.has(f.id)} onChange={() => toggle(f.id)} className="accent-primary" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-gray-800 truncate">{formatName(f.full_name)}</p>
                      <p className="text-[11px] text-muted-foreground truncate">{f.jobTitle}</p>
                    </div>
                  </label>
                ))}
              </div>
            )}
          </div>

          {error && <p className="text-xs text-red-600 flex items-center gap-1.5"><AlertCircle className="w-3.5 h-3.5 shrink-0" />{error}</p>}
        </div>

        <div className="flex justify-between items-center gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-2xl">
          <span className="text-xs text-muted-foreground">{selected.size} selecionado{selected.size !== 1 ? 's' : ''}</span>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={saving}>Cancelar</Button>
            <Button onClick={handleSubmit} disabled={saving} className="gap-1.5">
              {saving ? <><Loader2 className="w-3.5 h-3.5 animate-spin" />Inserindo...</> : <><CalendarX className="w-3.5 h-3.5" />Inserir falta</>}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
