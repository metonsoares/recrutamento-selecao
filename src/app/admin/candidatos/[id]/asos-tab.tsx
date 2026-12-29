'use client'
import { useState, useRef } from 'react'
import {
  Loader2, CheckCircle2, AlertCircle, Plus, Trash2, Upload, FileText, X,
  Stethoscope, CalendarClock, CalendarPlus,
} from 'lucide-react'
import { cabecalhoDoContrato } from '@/lib/contrato-vigente'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DATA_MINIMA, limiteDeDataFutura, conferirData, formatDate } from '@/lib/helpers'
import { abrirArquivoAssinado } from '@/lib/abrir-arquivo'
import { VerArquivo } from '@/components/ver-arquivo'
import { confirmarExclusao } from '@/components/confirmar-exclusao'

interface UploadedFile { url: string; name: string; path: string }
interface ExamEntry { id: string; date: string; file: UploadedFile | null }
interface Afastamento { id: string; afastamento_date: string; afastamento_file: UploadedFile | null; retorno_date: string; retorno_file: UploadedFile | null }

/**
 * O formato gravado em `applications.aso_data` não mudou — o dossiê em ZIP e o
 * contrato anterior leem daqui. A tela nova só acrescentou `mudanca_risco`.
 */
export interface AsoData {
  admissional: { date: string; file: UploadedFile | null }
  periodicos: ExamEntry[]
  demissional: { date: string; file: UploadedFile | null }
  mudanca_risco?: ExamEntry[]
  afastamentos: Afastamento[]
}

interface Props {
  candidateId: string
  initialData: AsoData | null
  admissionalFile: UploadedFile | null  // da ficha cadastral (atestado admissional)
}

// ─── Tipos de exame e quadros ────────────────────────────────────────────────

type Quadro = 'admissional' | 'periodicos' | 'demissional' | 'mudanca_risco' | 'afastamentos'
type TipoExame = 'admissional' | 'periodico' | 'demissional' | 'mudanca_risco' | 'afastamento' | 'retorno'

const QUADROS: { id: Quadro; titulo: string; vazio: string }[] = [
  { id: 'admissional',   titulo: 'Exame admissional',                          vazio: 'Nenhum exame admissional registrado.' },
  { id: 'periodicos',    titulo: 'Exames periódicos',                          vazio: 'Nenhum exame periódico registrado.' },
  { id: 'demissional',   titulo: 'Exame demissional',                          vazio: 'Nenhum exame demissional registrado.' },
  { id: 'mudanca_risco', titulo: 'Mudança de risco ocupacional e avaliação',   vazio: 'Nenhum exame de mudança de risco registrado.' },
  { id: 'afastamentos',  titulo: 'Afastamentos',                               vazio: 'Nenhum exame de afastamento registrado.' },
]

// O quadro Afastamentos guarda dois exames: o de afastamento e o de retorno ao
// trabalho. Os dois já existiam nos registros antigos, então ficam como tipos
// separados dentro do mesmo quadro.
const TIPOS: { value: TipoExame; label: string; quadro: Quadro }[] = [
  { value: 'admissional',   label: 'Exame admissional',                        quadro: 'admissional' },
  { value: 'periodico',     label: 'Exame periódico',                          quadro: 'periodicos' },
  { value: 'demissional',   label: 'Exame demissional',                        quadro: 'demissional' },
  { value: 'mudanca_risco', label: 'Mudança de risco ocupacional e avaliação', quadro: 'mudanca_risco' },
  { value: 'afastamento',   label: 'Afastamento',                              quadro: 'afastamentos' },
  { value: 'retorno',       label: 'Retorno ao trabalho',                      quadro: 'afastamentos' },
]
const rotuloDoTipo = (t: TipoExame) => TIPOS.find(x => x.value === t)?.label ?? t
const tipoPadraoDoQuadro = (q: Quadro): TipoExame => TIPOS.find(x => x.quadro === q)!.value

/** Uma linha de exame na tela, venha de onde vier dentro do `aso_data`. */
interface Linha {
  /** adm | dem | per:<id> | mr:<id> | afa:<id> | ret:<id> */
  chave: string
  tipo: TipoExame
  date: string
  file: UploadedFile | null
  /** O arquivo é o atestado admissional da ficha cadastral. */
  daFicha?: boolean
  /** Tem dado gravado aqui (data ou arquivo) que o botão remover apaga. */
  removivel: boolean
}

function makeEmpty(): AsoData {
  return { admissional: { date: '', file: null }, periodicos: [], demissional: { date: '', file: null }, mudanca_risco: [], afastamentos: [] }
}
function genId() { return (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now() + Math.random()) }
/** Um ano depois, sem passar por Date (que desloca o dia pelo fuso). */
function addYear(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  return m ? `${Number(m[1]) + 1}-${m[2]}-${m[3]}` : ''
}
const porData = (a: Linha, b: Linha) => (a.date || '9999').localeCompare(b.date || '9999')

function linhasPorQuadro(form: AsoData, admissionalFile: UploadedFile | null): Record<Quadro, Linha[]> {
  const out: Record<Quadro, Linha[]> = { admissional: [], periodicos: [], demissional: [], mudanca_risco: [], afastamentos: [] }

  const adm = form.admissional
  const arquivoAdm = adm.file ?? admissionalFile
  if (adm.date || arquivoAdm) {
    out.admissional.push({
      chave: 'adm', tipo: 'admissional', date: adm.date, file: arquivoAdm,
      daFicha: !!arquivoAdm && !!admissionalFile && arquivoAdm.path === admissionalFile.path,
      removivel: !!adm.date || !!adm.file,
    })
  }
  for (const p of form.periodicos) {
    out.periodicos.push({ chave: `per:${p.id}`, tipo: 'periodico', date: p.date, file: p.file, removivel: true })
  }
  const dem = form.demissional
  if (dem.date || dem.file) {
    out.demissional.push({ chave: 'dem', tipo: 'demissional', date: dem.date, file: dem.file, removivel: true })
  }
  for (const m of form.mudanca_risco ?? []) {
    out.mudanca_risco.push({ chave: `mr:${m.id}`, tipo: 'mudanca_risco', date: m.date, file: m.file, removivel: true })
  }
  for (const a of form.afastamentos) {
    if (a.afastamento_date || a.afastamento_file) {
      out.afastamentos.push({ chave: `afa:${a.id}`, tipo: 'afastamento', date: a.afastamento_date, file: a.afastamento_file, removivel: true })
    }
    if (a.retorno_date || a.retorno_file) {
      out.afastamentos.push({ chave: `ret:${a.id}`, tipo: 'retorno', date: a.retorno_date, file: a.retorno_file, removivel: true })
    }
  }
  out.periodicos.sort(porData)
  out.mudanca_risco.sort(porData)
  out.afastamentos.sort(porData)
  return out
}

/** Acrescenta um exame. Devolve o novo estado, ou a mensagem do que impede. */
function comExame(form: AsoData, tipo: TipoExame, date: string, file: UploadedFile): AsoData | string {
  switch (tipo) {
    case 'admissional':
      if (form.admissional.file) return 'Já existe um exame admissional. Remova o atual antes de adicionar outro.'
      return { ...form, admissional: { date, file } }
    case 'demissional':
      if (form.demissional.file || form.demissional.date) return 'Já existe um exame demissional. Remova o atual antes de adicionar outro.'
      return { ...form, demissional: { date, file } }
    case 'periodico':
      return { ...form, periodicos: [...form.periodicos, { id: genId(), date, file }] }
    case 'mudanca_risco':
      return { ...form, mudanca_risco: [...(form.mudanca_risco ?? []), { id: genId(), date, file }] }
    case 'afastamento':
      return { ...form, afastamentos: [...form.afastamentos, { id: genId(), afastamento_date: date, afastamento_file: file, retorno_date: '', retorno_file: null }] }
    case 'retorno': {
      // O retorno fecha o último afastamento que ainda não tem retorno.
      const abertos = form.afastamentos.filter(a => !a.retorno_date && !a.retorno_file && (!a.afastamento_date || a.afastamento_date <= date))
      const alvo = abertos.sort((a, b) => (a.afastamento_date || '').localeCompare(b.afastamento_date || '')).pop()
      if (!alvo) {
        return { ...form, afastamentos: [...form.afastamentos, { id: genId(), afastamento_date: '', afastamento_file: null, retorno_date: date, retorno_file: file }] }
      }
      return { ...form, afastamentos: form.afastamentos.map(a => a.id === alvo.id ? { ...a, retorno_date: date, retorno_file: file } : a) }
    }
  }
}

function semExame(form: AsoData, chave: string): AsoData {
  const [grupo, id] = chave.split(':')
  switch (grupo) {
    case 'adm': return { ...form, admissional: { date: '', file: null } }
    case 'dem': return { ...form, demissional: { date: '', file: null } }
    case 'per': return { ...form, periodicos: form.periodicos.filter(p => p.id !== id) }
    case 'mr':  return { ...form, mudanca_risco: (form.mudanca_risco ?? []).filter(m => m.id !== id) }
    case 'afa':
    case 'ret': {
      const afastamentos = form.afastamentos
        .map(a => a.id !== id ? a : grupo === 'afa'
          ? { ...a, afastamento_date: '', afastamento_file: null }
          : { ...a, retorno_date: '', retorno_file: null })
        // Sem nenhum dos dois exames, o registro não tem mais o que guardar.
        .filter(a => a.afastamento_date || a.afastamento_file || a.retorno_date || a.retorno_file)
      return { ...form, afastamentos }
    }
    default: return form
  }
}

function comData(form: AsoData, chave: string, date: string): AsoData {
  const [grupo, id] = chave.split(':')
  switch (grupo) {
    case 'adm': return { ...form, admissional: { ...form.admissional, date } }
    case 'dem': return { ...form, demissional: { ...form.demissional, date } }
    case 'per': return { ...form, periodicos: form.periodicos.map(p => p.id === id ? { ...p, date } : p) }
    case 'mr':  return { ...form, mudanca_risco: (form.mudanca_risco ?? []).map(m => m.id === id ? { ...m, date } : m) }
    case 'afa': return { ...form, afastamentos: form.afastamentos.map(a => a.id === id ? { ...a, afastamento_date: date } : a) }
    case 'ret': return { ...form, afastamentos: form.afastamentos.map(a => a.id === id ? { ...a, retorno_date: date } : a) }
    default: return form
  }
}

// ─── Janela: adicionar exame / informar a data de um exame sem data ──────────

function JanelaExame({ candidateId, tipoInicial, linha, onSalvar, onFechar }: {
  candidateId: string
  tipoInicial: TipoExame
  /** Preenchida quando a janela só completa a data de um exame já anexado. */
  linha: Linha | null
  onSalvar: (dados: { tipo: TipoExame; date: string; file: UploadedFile | null }) => Promise<void>
  onFechar: () => void
}) {
  const [tipo, setTipo] = useState<TipoExame>(linha?.tipo ?? tipoInicial)
  const [date, setDate] = useState(linha?.date ?? '')
  const [arquivo, setArquivo] = useState<File | null>(null)
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState('')
  const ref = useRef<HTMLInputElement>(null)

  function escolher(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    if (e.target) e.target.value = ''
    if (!f) return
    setErro('')
    if (f.type !== 'application/pdf') { setErro('O exame deve ser um arquivo PDF.'); return }
    if (f.size > 4 * 1024 * 1024) { setErro('O arquivo excede 4 MB.'); return }
    setArquivo(f)
  }

  async function salvar() {
    const problema = conferirData(date, 'A data do exame')
    if (problema) { setErro(problema); return }
    if (!linha && !arquivo) { setErro('Anexe o arquivo do exame em PDF.'); return }
    setSalvando(true)
    setErro('')
    try {
      let file: UploadedFile | null = null
      if (arquivo) {
        const fd = new FormData(); fd.append('file', arquivo); fd.append('docKey', 'aso')
        const res = await fetch(`/api/admin/candidatos/${candidateId}/admission-docs`, { method: 'POST', body: fd })
        const d = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(d.error || 'Não foi possível enviar o arquivo.')
        file = { url: d.url, name: arquivo.name, path: d.path }
      }
      await onSalvar({ tipo, date, file })
    } catch (e) {
      setErro((e as Error).message || 'Erro ao salvar.')
      setSalvando(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4" onClick={() => !salvando && onFechar()}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b">
          <h2 className="text-base font-semibold text-gray-900">{linha ? 'Informar a data do exame' : 'Adicionar exame'}</h2>
          <button onClick={onFechar} disabled={salvando} className="text-gray-400 hover:text-gray-600" aria-label="Fechar"><X className="w-5 h-5" /></button>
        </div>

        <div className="px-5 py-4 space-y-3 overflow-y-auto">
          <div className="space-y-1">
            <label className="text-xs font-medium text-gray-600">Tipo de exame *</label>
            <select value={tipo} disabled={!!linha} onChange={e => setTipo(e.target.value as TipoExame)}
              className="w-full h-10 rounded-md border border-input bg-white px-3 text-sm disabled:bg-gray-50 disabled:text-gray-500">
              {TIPOS.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-gray-600">Data do exame *</label>
            <Input type="date" min={DATA_MINIMA} max={limiteDeDataFutura()} value={date} onChange={e => setDate(e.target.value)} />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-gray-600">Arquivo {linha ? '' : '(PDF) *'}</label>
            {linha ? (
              <div className="flex items-center gap-1.5 bg-gray-50 border rounded-lg px-2.5 py-2">
                <FileText className="w-3.5 h-3.5 text-red-500 shrink-0" />
                <span className="text-xs text-gray-700 truncate">{linha.file?.name ?? 'Sem arquivo'}</span>
              </div>
            ) : arquivo ? (
              <div className="flex items-center gap-1.5 bg-emerald-50 border border-emerald-300 rounded-lg px-2.5 py-2">
                <FileText className="w-3.5 h-3.5 text-red-500 shrink-0" />
                <span className="text-xs text-emerald-700 truncate flex-1">{arquivo.name}</span>
                <button onClick={() => setArquivo(null)} disabled={salvando} className="text-gray-400 hover:text-red-500 shrink-0" aria-label="Tirar o arquivo"><X className="w-3.5 h-3.5" /></button>
              </div>
            ) : (
              <button onClick={() => ref.current?.click()}
                className="flex items-center gap-1.5 text-[13px] font-medium px-3 py-2.5 rounded-lg border border-dashed border-gray-300 text-gray-500 hover:border-primary hover:text-primary transition-colors w-full justify-center">
                <Upload className="w-4 h-4" />Anexar PDF do exame
              </button>
            )}
            <input ref={ref} type="file" accept="application/pdf" className="hidden" onChange={escolher} />
            {!linha && <p className="text-[11px] text-muted-foreground">Somente PDF, até 4 MB.</p>}
          </div>
          {erro && <p className="text-xs text-red-600 flex items-center gap-1"><AlertCircle className="w-3.5 h-3.5 shrink-0" />{erro}</p>}
        </div>

        <div className="flex justify-end gap-2 px-5 py-3 border-t">
          <Button type="button" variant="outline" size="sm" onClick={onFechar} disabled={salvando}>Cancelar</Button>
          <Button type="button" size="sm" onClick={salvar} disabled={salvando} className="gap-1.5">
            {salvando ? <><Loader2 className="w-3.5 h-3.5 animate-spin" />Salvando...</> : <><CheckCircle2 className="w-3.5 h-3.5" />Salvar</>}
          </Button>
        </div>
      </div>
    </div>
  )
}

// ─── Componente principal ─────────────────────────────────────────────────────

export function AsosTab({ candidateId, initialData, admissionalFile }: Props) {
  const [form, setForm] = useState<AsoData>(() => (initialData ? { ...makeEmpty(), ...initialData } : makeEmpty()))
  const [janela, setJanela] = useState<{ tipo: TipoExame; linha: Linha | null } | null>(null)
  const [removendo, setRemovendo] = useState<string | null>(null)
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null)

  function showToast(type: 'ok' | 'err', msg: string) { setToast({ type, msg }); setTimeout(() => setToast(null), 4000) }

  /** Grava o conjunto inteiro; a tela só muda depois que o banco aceitou. */
  async function gravar(proximo: AsoData) {
    const res = await fetch(`/api/admin/candidatos/${candidateId}/aso-data`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', ...cabecalhoDoContrato() }, body: JSON.stringify(proximo),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(json.error || 'Erro ao salvar.')
    setForm(proximo)
  }

  async function salvarDaJanela({ tipo, date, file }: { tipo: TipoExame; date: string; file: UploadedFile | null }) {
    const linha = janela?.linha ?? null
    let proximo: AsoData | string
    if (linha) {
      proximo = comData(form, linha.chave, date)
      // O admissional da ficha passa a ter registro próprio aqui, com o mesmo arquivo.
      if (linha.chave === 'adm' && !form.admissional.file && linha.file) {
        proximo = { ...proximo, admissional: { date, file: linha.file } }
      }
    } else {
      if (!file) throw new Error('Anexe o arquivo do exame em PDF.')
      proximo = comExame(form, tipo, date, file)
    }
    if (typeof proximo === 'string') throw new Error(proximo)
    await gravar(proximo)
    setJanela(null)
    showToast('ok', linha ? 'Data do exame salva.' : 'Exame adicionado.')
  }

  async function remover(linha: Linha) {
    const quando = linha.date ? ` de ${formatDate(linha.date)}` : ''
    if (!(await confirmarExclusao(`Remover ${rotuloDoTipo(linha.tipo).toLowerCase()}${quando}?`, { titulo: 'Remover exame', confirmar: 'Remover' }))) return
    setRemovendo(linha.chave)
    try {
      await gravar(semExame(form, linha.chave))
      showToast('ok', 'Exame removido.')
    } catch (e) {
      showToast('err', (e as Error).message || 'Erro ao remover.')
    } finally {
      setRemovendo(null)
    }
  }

  const linhas = linhasPorQuadro(form, admissionalFile)

  // Próximo periódico sugerido = último exame (admissional ou periódico) + 1 ano.
  const ultimaData = linhas.periodicos.map(p => p.date).filter(Boolean).sort().slice(-1)[0] ?? form.admissional.date
  const proximoPeriodico = ultimaData ? addYear(ultimaData) : ''
  const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
  const periodicoVencido = !!proximoPeriodico && proximoPeriodico < hoje

  return (
    <div className="max-w-3xl space-y-4">
      {toast && (
        <div className={`fixed bottom-5 right-5 z-[70] flex items-center gap-2 px-4 py-3 rounded-xl shadow-lg text-sm font-medium ${toast.type === 'ok' ? 'bg-emerald-600 text-white' : 'bg-red-600 text-white'}`}>
          {toast.type === 'ok' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}{toast.msg}
        </div>
      )}

      {/* Cabeçalho */}
      <div className="bg-white rounded-2xl border shadow-sm p-5 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <Stethoscope className="w-5 h-5 text-[#333] shrink-0" />
          <div className="min-w-0">
            <h2 className="text-base font-bold text-gray-900">ASOs — Atestados de Saúde Ocupacional</h2>
            <p className="text-[12px] text-muted-foreground mt-0.5">Cada exame é salvo assim que é adicionado ou removido.</p>
          </div>
        </div>
        <Button type="button" onClick={() => setJanela({ tipo: 'periodico', linha: null })} className="gap-1.5 shrink-0">
          <Plus className="w-4 h-4" />Adicionar exame
        </Button>
      </div>

      {/* Um quadro por tipo */}
      {QUADROS.map(q => (
        <div key={q.id} className="bg-white rounded-2xl border shadow-sm p-5 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h3 className="text-sm font-bold text-gray-900">{q.titulo}</h3>
            <div className="flex items-center gap-2">
              {q.id === 'periodicos' && proximoPeriodico && (
                <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${periodicoVencido ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700'}`}>
                  <CalendarClock className="w-3 h-3 inline mr-1" />
                  Próximo até {formatDate(proximoPeriodico)}{periodicoVencido ? ' (vencido)' : ''}
                </span>
              )}
              <button onClick={() => setJanela({ tipo: tipoPadraoDoQuadro(q.id), linha: null })}
                className="flex items-center gap-1 text-[12px] font-medium text-gray-500 hover:text-primary" title={`Adicionar em ${q.titulo}`}>
                <Plus className="w-3.5 h-3.5" />Adicionar
              </button>
            </div>
          </div>

          {linhas[q.id].length === 0 ? (
            <p className="text-sm text-muted-foreground">{q.vazio}</p>
          ) : (
            <div className="space-y-2">
              {linhas[q.id].map(l => (
                <div key={l.chave} className="rounded-xl border p-3 flex items-center gap-x-4 gap-y-2 flex-wrap">
                  <div className="w-[104px] shrink-0">
                    <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Data do exame</p>
                    {l.date ? (
                      <p className="text-sm font-semibold text-gray-900">{formatDate(l.date)}</p>
                    ) : (
                      <button onClick={() => setJanela({ tipo: l.tipo, linha: l })}
                        className="flex items-center gap-1 text-[12px] font-medium text-amber-700 hover:underline">
                        <CalendarPlus className="w-3.5 h-3.5" />Informar data
                      </button>
                    )}
                  </div>
                  <div className="w-[190px] shrink-0">
                    <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Tipo do exame</p>
                    <p className="text-sm text-gray-800">{rotuloDoTipo(l.tipo)}</p>
                  </div>
                  <div className="flex-1 min-w-[180px]">
                    <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
                      Anexo{l.daFicha ? ' · da ficha cadastral' : ''}
                    </p>
                    {l.file ? (
                      <div className="flex items-center gap-1.5 min-w-0">
                        <FileText className="w-3.5 h-3.5 text-red-500 shrink-0" />
                        <a href={l.file.url} onClick={e => abrirArquivoAssinado(e, l.file!)} target="_blank" rel="noreferrer"
                          className="text-[12px] text-emerald-700 hover:underline truncate" title="Baixar">{l.file.name}</a>
                        <VerArquivo file={l.file} />
                      </div>
                    ) : (
                      <p className="text-[12px] text-gray-400">Sem arquivo</p>
                    )}
                  </div>
                  {l.removivel && (
                    <button onClick={() => remover(l)} disabled={removendo === l.chave}
                      className="ml-auto flex items-center gap-1 text-[12px] font-medium px-2.5 py-1.5 rounded-lg text-gray-500 hover:text-red-600 hover:bg-red-50 transition-colors disabled:opacity-50 shrink-0">
                      {removendo === l.chave ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}Remover
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ))}

      {janela && (
        <JanelaExame
          candidateId={candidateId}
          tipoInicial={janela.tipo}
          linha={janela.linha}
          onSalvar={salvarDaJanela}
          onFechar={() => setJanela(null)}
        />
      )}
    </div>
  )
}
