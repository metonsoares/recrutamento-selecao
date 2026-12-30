'use client'
import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  CalendarX, Search, CheckCircle2, ExternalLink, Download, AlertTriangle,
  ChevronLeft, ChevronRight, ChevronDown, FileSpreadsheet, FileText,
  Loader2, RefreshCw, Check, AlertCircle,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { formatName, contemBusca } from '@/lib/helpers'
import { gerarXlsx, baixarArquivo } from '@/lib/xlsx'
import { gerarPdfTabela } from '@/lib/pdf'
import { mesVizinho, rotuloMes } from '@/lib/competencia'
import { comAvisoDeFolhaFechada, perguntarFolhaFechada } from '@/lib/falta-mes-fechado'

export interface LinhaFalta {
  candidate_id: string
  nome: string
  cpf: string | null
  cargo: string | null
  empresa_id: string | null
  empresa: string | null
  vinculo: 'contratado' | 'intermitente'
  /** Já desligado: entra na lista só no mês em que tem falta lançada. */
  desligado?: boolean
  /** total de dias de falta no mês */
  dias: number
  registros: number
  datas: string[]
  tipos: string[]
  /** Cada dia de falta injustificada no mês (a falta de 2 dias vira 2 datas). */
  datasInjustificadas: string[]
  /** Dias fora com motivo (afastamento, férias): falta do RHiD ali não é divergência. */
  datasCobertas: string[]
  /** Cargo de confiança (ficha): não bate ponto — falta é informada à mão. */
  confianca: boolean
}

/** Quem não é consultado no RHiD (pedido do dono, 08/12/2026). */
function foraDoRhid(l: LinhaFalta): boolean {
  return l.confianca || l.vinculo === 'intermitente'
}

export interface EmpresaOpcao { id: string; nome: string }

interface Aprovacao {
  aprovado_por: string | null
  aprovado_em: string
  dias: number
  dias_rhid: number
}

/** Padrão: só quem teve falta no mês (no app ou no RHiD). */
type Situacao = 'com_falta' | 'divergente' | 'sem_falta' | 'todos'

type Motivo = 'sem_cpf' | 'nao_encontrado'

interface EstadoRhid {
  estado: 'carregando' | 'ok' | 'erro'
  faltas: Record<string, string[]>
  pendentes: Record<string, Motivo>
  /** Último dia lido (yyyy-mm-dd); no mês em andamento, ontem. */
  ate: string | null
  erro: string
}

interface Comparacao {
  status: 'confere' | 'diverge' | 'sem_rhid' | 'intermitente' | 'manual_pendente'
  /** De onde vem o número comparado. */
  origem: 'rhid' | 'manual' | 'nenhuma'
  /** Datas de falta segundo o RHiD (vazio quando a origem não é o RHiD). */
  rhid: string[]
  /** Faltas informadas à mão (cargo de confiança). */
  manual?: number
  soRhid: string[]
  soApp: string[]
  motivo?: Motivo
}

function dataCurta(iso: string): string {
  const [, m, d] = iso.split('-')
  return `${d}/${m}`
}

function dataHora(iso: string): string {
  return new Date(iso).toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}

const TIPO_LABEL: Record<string, string> = {
  injustificada: 'Injustificada',
  afastamento: 'Afastamento',
}

const MOTIVO_LABEL: Record<Motivo, string> = {
  sem_cpf: 'Sem CPF na ficha',
  nao_encontrado: 'Não está no RHiD',
}

/** ['05/11','06/11','08/11'] → [['05/11','06/11'], ['08/11']] (datas yyyy-mm-dd em ordem). */
function blocosSeguidos(datas: string[]): string[][] {
  const blocos: string[][] = []
  for (const d of [...datas].sort()) {
    const ultimo = blocos[blocos.length - 1]
    const anterior = ultimo?.[ultimo.length - 1]
    const seguinte = anterior
      ? new Date(Date.UTC(+anterior.slice(0, 4), +anterior.slice(5, 7) - 1, +anterior.slice(8, 10) + 1)).toISOString().slice(0, 10)
      : null
    if (ultimo && seguinte === d) ultimo.push(d)
    else blocos.push([d])
  }
  return blocos
}

/** Busca as faltas do mês no RHiD (via API) e devolve o estado pronto. */
async function lerFaltasRhid(competencia: string, linhas: LinhaFalta[]): Promise<EstadoRhid> {
  try {
    const res = await fetch('/api/admin/folha-pagamento/faltas/rhid', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        competencia,
        // Cargo de confiança e intermitente não batem ponto: ficam de fora.
        colaboradores: linhas.filter(l => !foraDoRhid(l)).map(l => ({ candidate_id: l.candidate_id, cpf: l.cpf })),
      }),
    })
    const d = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(d.error || 'Não foi possível ler o RHiD.')
    const fimLido = d.periodo?.fim ? String(d.periodo.fim) : null
    return {
      estado: 'ok',
      faltas: d.faltas ?? {},
      pendentes: d.pendentes ?? {},
      ate: fimLido ? `${fimLido.slice(0, 4)}-${fimLido.slice(4, 6)}-${fimLido.slice(6, 8)}` : null,
      erro: '',
    }
  } catch (e) {
    return { estado: 'erro', faltas: {}, pendentes: {}, ate: null, erro: (e as Error).message }
  }
}

export function FaltasClient({
  competencia, linhas, empresas, aprovacao, manualAprovado, aposAprovacao, lidoEm,
}: {
  competencia: string
  linhas: LinhaFalta[]
  empresas: EmpresaOpcao[]
  aprovacao: Aprovacao | null
  /** candidate_id → faltas informadas à mão na última aprovação do mês. */
  manualAprovado: Record<string, number>
  /** Dias de falta lançados depois da última aprovação do mês (ainda não contam nas férias). */
  aposAprovacao: number
  /** Quando o servidor leu as faltas desta tela: a aprovação vale para o que existia até aí. */
  lidoEm: string
}) {
  const router = useRouter()
  const [busca, setBusca] = useState('')
  const [empresaFiltro, setEmpresaFiltro] = useState('')
  const [situacao, setSituacao] = useState<Situacao>('com_falta')
  const [menuExportar, setMenuExportar] = useState(false)
  const [rhid, setRhid] = useState<EstadoRhid>({ estado: 'carregando', faltas: {}, pendentes: {}, ate: null, erro: '' })
  const [confirmando, setConfirmando] = useState(false)
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState('')
  const [ok, setOk] = useState('')
  // Faltas do cargo de confiança, digitadas aqui; mês aprovado reabre com o que foi aprovado.
  const [manual, setManual] = useState<Record<string, string>>(
    () => Object.fromEntries(Object.entries(manualAprovado).map(([id, n]) => [id, String(n)])))

  // Faltas do RHiD: puxa sozinho ao abrir o mês (leva uns 20 s para todos).
  // A página remonta esta tela a cada mês (key), então o estado inicial já é
  // "carregando" e o efeito só busca. `linhas` vem junto com a competência.
  useEffect(() => {
    lerFaltasRhid(competencia, linhas).then(setRhid)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [competencia])

  function carregarRhid() {
    setRhid(r => ({ ...r, estado: 'carregando', erro: '' }))
    lerFaltasRhid(competencia, linhas).then(setRhid)
  }

  /** O que o RHiD diz × o que está lançado no app, por colaborador. */
  const comparacoes = useMemo(() => {
    const m = new Map<string, Comparacao>()
    for (const l of linhas) {
      // Intermitente só trabalha quando é chamado: não consulta nem compara.
      if (l.vinculo === 'intermitente' && !l.confianca) {
        m.set(l.candidate_id, { status: 'intermitente', origem: 'nenhuma', rhid: [], soRhid: [], soApp: [] })
        continue
      }
      // Cargo de confiança: o número digitado aqui contra as faltas do app.
      if (l.confianca) {
        const bruto = (manual[l.candidate_id] ?? '').trim()
        const n = bruto === '' ? undefined : Math.max(0, Math.trunc(Number(bruto)) || 0)
        const app = l.datasInjustificadas.length
        m.set(l.candidate_id, {
          status: n === undefined ? 'manual_pendente' : n === app ? 'confere' : 'diverge',
          origem: 'manual', rhid: [], manual: n, soRhid: [], soApp: [],
        })
        continue
      }
      if (rhid.estado !== 'ok') continue
      const motivo = rhid.pendentes[l.candidate_id]
      if (motivo) { m.set(l.candidate_id, { status: 'sem_rhid', origem: 'nenhuma', rhid: [], soRhid: [], soApp: [], motivo }); continue }
      const datasRhid = rhid.faltas[l.candidate_id] ?? []
      const noRhid = new Set(datasRhid)
      const noApp = new Set(l.datasInjustificadas)
      const cobertas = new Set(l.datasCobertas)
      const soRhid = datasRhid.filter(d => !noApp.has(d) && !cobertas.has(d))
      // No mês em andamento o RHiD só foi lido até ontem: falta lançada para
      // hoje ou adiante ainda não tem como aparecer lá.
      const soApp = l.datasInjustificadas.filter(d => !noRhid.has(d) && (!rhid.ate || d <= rhid.ate))
      m.set(l.candidate_id, {
        status: soRhid.length || soApp.length ? 'diverge' : 'confere',
        origem: 'rhid', rhid: datasRhid, soRhid, soApp,
      })
    }
    return m
  }, [linhas, rhid, manual])

  /** Faltas segundo a fonte de conferência: RHiD, ou o número manual do cargo de confiança. */
  const faltasRhid = (l: LinhaFalta) => {
    const c = comparacoes.get(l.candidate_id)
    if (!c) return 0
    if (c.origem === 'manual') return c.manual ?? 0
    return c.origem === 'rhid' ? c.rhid.length : 0
  }
  const pendentesManual = linhas.filter(l => comparacoes.get(l.candidate_id)?.status === 'manual_pendente')
  const diverge = (l: LinhaFalta) => comparacoes.get(l.candidate_id)?.status === 'diverge'

  const filtradas = linhas.filter(l => {
    // Cargo de confiança sem o número informado aparece sempre: é onde se preenche.
    const aPreencher = comparacoes.get(l.candidate_id)?.status === 'manual_pendente'
    if (situacao === 'com_falta' && l.dias === 0 && faltasRhid(l) === 0 && !aPreencher) return false
    if (situacao === 'divergente' && !diverge(l)) return false
    if (situacao === 'sem_falta' && (l.dias > 0 || faltasRhid(l) > 0)) return false
    if (empresaFiltro && l.empresa_id !== empresaFiltro) return false
    const termo = busca.trim()
    if (!termo) return true
    const digitos = termo.replace(/\D/g, '')
    if (digitos.length >= 3 && (l.cpf ?? '').includes(digitos)) return true
    return contemBusca(`${l.nome} ${l.cargo ?? ''}`, termo)
  })

  const comFalta = linhas.filter(l => l.dias > 0)
  const totalDias = filtradas.reduce((s, l) => s + l.dias, 0)
  const divergentes = linhas.filter(diverge)
  const nomeEmpresa = empresas.find(e => e.id === empresaFiltro)?.nome
  const baseNome = `faltas-${competencia.slice(0, 7)}${nomeEmpresa ? '-' + nomeEmpresa.replace(/[^\w]+/g, '-') : ''}`

  /** Texto curto da comparação (exportação e observação da aprovação). */
  function textoComparacao(l: LinhaFalta): string {
    const c = comparacoes.get(l.candidate_id)
    if (!c) return rhid.estado === 'erro' ? 'RHiD indisponível' : '—'
    if (c.status === 'sem_rhid') return c.motivo ? MOTIVO_LABEL[c.motivo] : '—'
    if (c.status === 'intermitente') return 'Intermitente (fora do RHiD)'
    if (c.status === 'manual_pendente') return 'Cargo de confiança: faltas não informadas'
    if (c.status === 'confere') return 'Confere'
    if (c.origem === 'manual') return `Manual: ${c.manual ?? 0} · App: ${l.datasInjustificadas.length}`
    const partes: string[] = []
    if (c.soRhid.length) partes.push(`Só no RHiD: ${c.soRhid.map(dataCurta).join(', ')}`)
    if (c.soApp.length) partes.push(`Só no app: ${c.soApp.map(dataCurta).join(', ')}`)
    return partes.join(' · ')
  }

  const CABECALHO = ['Colaborador', 'Empresa', 'Cargo', 'Faltas (dias)', 'Registros', 'Datas', 'Faltas RHiD', 'Datas RHiD', 'Comparação']
  const corpo = () => filtradas.map(l => {
    const c = comparacoes.get(l.candidate_id)
    return [
      formatName(l.nome), l.empresa ?? '—', l.cargo ?? '—',
      l.dias, l.registros, l.datas.map(dataCurta).join(', '),
      c?.origem === 'manual' ? (c.manual ?? '—') : c?.origem === 'rhid' ? c.rhid.length : '—',
      c?.origem === 'manual' ? 'Manual (cargo de confiança)' : c ? c.rhid.map(dataCurta).join(', ') : '',
      textoComparacao(l),
    ]
  })

  async function exportarXlsx() {
    setMenuExportar(false)
    baixarArquivo(await gerarXlsx([CABECALHO, ...corpo()], 'Faltas'), `${baseNome}.xlsx`)
  }

  async function exportarPdf() {
    setMenuExportar(false)
    const blob = await gerarPdfTabela({
      titulo: 'Faltas registradas',
      subtitulo: `${rotuloMes(competencia)} · ${nomeEmpresa ?? 'Todas as empresas'} · ${filtradas.length} colaboradores · ${totalDias} dia(s)`,
      cabecalho: CABECALHO,
      linhas: corpo(),
      paisagem: true,
      compacto: true,
    })
    baixarArquivo(blob, `${baseNome}.pdf`)
  }

  // O mês inteiro (todas as empresas), não só o que está filtrado na tela.
  const paraAprovar = linhas.filter(l => l.dias > 0 || faltasRhid(l) > 0
    || (l.confianca && comparacoes.get(l.candidate_id)?.manual !== undefined))
  const diasRhidTotal = linhas.reduce((s, l) => s + faltasRhid(l), 0)
  const diasAppTotal = linhas.reduce((s, l) => s + l.dias, 0)

  /** Faltas que só o RHiD tem → gravadas na ficha como injustificadas. */
  const [registrando, setRegistrando] = useState<{ linha: LinhaFalta; datas: string[] } | null>(null)
  async function registrarFaltas() {
    if (!registrando) return
    setSalvando(true); setErro(''); setOk('')
    const { linha, datas } = registrando
    try {
      // Dias seguidos viram um lançamento só (05/11 a 14/11 = 10 dias).
      // Folha do mês já aprovada: pergunta uma vez e vale para os blocos seguintes.
      let confirmado = false
      for (const bloco of blocosSeguidos(datas)) {
        const r = await comAvisoDeFolhaFechada(
          segunda => fetch(`/api/admin/candidatos/${linha.candidate_id}/absences`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              absence_date: bloco[0], days: bloco.length, kind: 'injustificada',
              comment: 'Registrada a partir do RHiD (Faltas registradas).',
              confirmar_mes_fechado: confirmado || segunda,
            }),
          }),
          async aviso => {
            confirmado = await perguntarFolhaFechada(aviso, 'lancar')
            return confirmado
          },
        )
        // Desistiu no aviso (só acontece no primeiro bloco): nada foi gravado.
        if (r.cancelado) return
        if (!r.ok) throw new Error(String(r.json.error ?? 'Erro ao registrar a falta.'))
      }
      setOk(`${datas.length} falta(s) de ${formatName(linha.nome)} registrada(s) na ficha.`)
      setRegistrando(null)
      router.refresh()
    } catch (e) {
      setErro((e as Error).message)
    } finally { setSalvando(false) }
  }

  async function aprovar() {
    setSalvando(true); setErro(''); setOk('')
    try {
      const res = await fetch('/api/admin/folha-pagamento/faltas', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          competencia,
          lido_em: lidoEm,
          itens: paraAprovar.map(l => ({
            candidate_id: l.candidate_id, nome: l.nome, cargo: l.cargo,
            empresa_id: l.empresa_id, empresa_nome: l.empresa,
            dias: l.dias, rhid: faltasRhid(l),
            // Guarda o número manual mesmo quando é zero: o mês reabre preenchido.
            manual: l.confianca && comparacoes.get(l.candidate_id)?.manual !== undefined,
            observacao: [
              l.datas.length ? `App: ${l.datas.map(dataCurta).join(', ')}` : '',
              l.confianca
                ? `Manual (cargo de confiança): ${comparacoes.get(l.candidate_id)?.manual ?? '—'}`
                : faltasRhid(l) ? `RHiD: ${(comparacoes.get(l.candidate_id)?.rhid ?? []).map(dataCurta).join(', ')}` : '',
              diverge(l) ? textoComparacao(l) : '',
            ].filter(Boolean).join(' | '),
          })),
        }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || 'Erro ao aprovar.')
      setOk(`Faltas de ${rotuloMes(competencia).toLowerCase()} aprovadas — ${d.dias} dia(s) de ${d.colaboradores} colaborador(es).`)
      setConfirmando(false)
      router.refresh()
    } catch (e) {
      setErro((e as Error).message)
    } finally { setSalvando(false) }
  }

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-5">

      {/* Cabeçalho */}
      <div className="flex items-start gap-3 flex-wrap">
        <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
          <CalendarX className="w-5 h-5 text-primary" />
        </div>
        <div className="flex-1 min-w-[220px]">
          <h1 className="text-2xl font-bold leading-tight">Faltas registradas</h1>
          <p className="text-sm text-muted-foreground">
            {rotuloMes(competencia)} — {comFalta.length} colaborador{comFalta.length !== 1 ? 'es' : ''} com falta no mês
          </p>
        </div>
        {/* Navegador de mês: o período fica escrito entre as setas. */}
        <div className="inline-flex items-center rounded-lg border bg-white overflow-hidden">
          <Link href={`?competencia=${mesVizinho(competencia, -1)}`} scroll={false}
            className="p-2 hover:bg-gray-50" title="Mês anterior">
            <ChevronLeft className="w-4 h-4 text-gray-500" />
          </Link>
          <span className="px-3 text-[13px] font-semibold text-gray-800 border-x whitespace-nowrap">
            {rotuloMes(competencia)}
          </span>
          <Link href={`?competencia=${mesVizinho(competencia, 1)}`} scroll={false}
            className="p-2 hover:bg-gray-50" title="Mês seguinte">
            <ChevronRight className="w-4 h-4 text-gray-500" />
          </Link>
        </div>
        <div className="relative">
          <Button variant="outline" onClick={() => setMenuExportar(o => !o)}
            disabled={filtradas.length === 0} className="gap-1.5">
            <Download className="w-3.5 h-3.5" />Exportar
            <ChevronDown className="w-3.5 h-3.5 opacity-60" />
          </Button>
          {menuExportar && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setMenuExportar(false)} />
              <div className="absolute right-0 mt-1 z-20 w-52 rounded-xl border bg-white shadow-lg overflow-hidden">
                <button onClick={exportarXlsx}
                  className="w-full flex items-center gap-2 px-3 py-2.5 text-[13px] text-left hover:bg-gray-50">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Excel <span className="text-muted-foreground">(.xlsx)</span></span>
                </button>
                <button onClick={exportarPdf}
                  className="w-full flex items-center gap-2 px-3 py-2.5 text-[13px] text-left hover:bg-gray-50 border-t">
                  <FileText className="w-4 h-4 text-red-600 shrink-0" />
                  <span>PDF <span className="text-muted-foreground">(.pdf)</span></span>
                </button>
              </div>
            </>
          )}
        </div>
        <Button onClick={() => { setErro(''); setConfirmando(true) }}
          disabled={rhid.estado === 'carregando'}
          title={rhid.estado === 'carregando' ? 'Aguarde a leitura do RHiD' : undefined}
          className="gap-1.5">
          <Check className="w-3.5 h-3.5" />{aprovacao ? 'Reaprovar' : 'Aprovar'} faltas
        </Button>
      </div>

      {aprovacao && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 flex items-center gap-2 flex-wrap">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <p className="text-[13px] text-emerald-900 flex-1">
            Faltas do mês <strong>aprovadas</strong> — {aprovacao.dias} dia(s) no app, {aprovacao.dias_rhid} no RHiD
            {aprovacao.aprovado_por ? ` · por ${aprovacao.aprovado_por}` : ''} em {dataHora(aprovacao.aprovado_em)}.
            Reaprovar substitui a aprovação.
          </p>
        </div>
      )}
      {aprovacao && aposAprovacao > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <p className="text-[13px] text-amber-900 flex-1">
            <strong>{aposAprovacao} dia{aposAprovacao !== 1 ? 's' : ''} de falta</strong> {aposAprovacao !== 1 ? 'foram lançados' : 'foi lançado'} depois
            desta aprovação e ainda não {aposAprovacao !== 1 ? 'contam' : 'conta'} nas férias nem no relatório de Faltas.
            Reaprove o mês para incluir.
          </p>
        </div>
      )}
      {!aprovacao && comFalta.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <p className="text-[13px] text-amber-900 flex-1">
            Mês ainda <strong>não aprovado</strong>: as faltas dele só contam no quadro de férias da ficha e no
            relatório de Faltas depois da aprovação.
          </p>
        </div>
      )}
      {ok && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-[13px] text-emerald-900 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />{ok}
        </div>
      )}
      {erro && !confirmando && !registrando && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-[13px] text-red-800 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />{erro}
        </div>
      )}

      {/* Situação da leitura do RHiD */}
      {rhid.estado === 'carregando' && (
        <div className="rounded-xl border bg-white p-3 text-[13px] text-gray-600 flex items-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-primary shrink-0" />
          Lendo as faltas no RHiD… pode levar uns 20 segundos.
        </div>
      )}
      {rhid.estado === 'erro' && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-[13px] text-amber-900 flex items-center gap-2 flex-wrap">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span className="flex-1">RHiD: {rhid.erro}</span>
          <Button variant="outline" size="sm" onClick={carregarRhid} className="gap-1.5">
            <RefreshCw className="w-3.5 h-3.5" />Tentar de novo
          </Button>
        </div>
      )}
      {rhid.estado === 'ok' && (
        <div className="flex items-center gap-2 text-[12px] text-muted-foreground flex-wrap">
          <span>
            RHiD lido{rhid.ate ? ` até ${dataCurta(rhid.ate)}` : ''}.
            {Object.keys(rhid.pendentes).length > 0 && ` ${Object.keys(rhid.pendentes).length} colaborador(es) sem cadastro no RHiD.`}
          </span>
          <button onClick={carregarRhid} className="inline-flex items-center gap-1 text-primary font-medium hover:underline">
            <RefreshCw className="w-3 h-3" />Ler de novo
          </button>
        </div>
      )}

      {/* Filtros */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input value={busca} onChange={e => setBusca(e.target.value)}
            placeholder="Buscar por nome, cargo ou CPF…"
            className="h-9 w-full border border-gray-300 rounded-md pl-8 pr-2.5 text-sm bg-white" />
        </div>
        <select value={empresaFiltro} onChange={e => setEmpresaFiltro(e.target.value)}
          className="h-9 w-full border border-gray-300 rounded-md px-2.5 text-sm bg-white">
          <option value="">Todas as empresas</option>
          {empresas.map(e => <option key={e.id} value={e.id}>{e.nome}</option>)}
        </select>
        <select value={situacao} onChange={e => setSituacao(e.target.value as Situacao)}
          className="h-9 w-full border border-gray-300 rounded-md px-2.5 text-sm bg-white">
          <option value="com_falta">Só quem teve falta (app ou RHiD)</option>
          <option value="divergente">Só divergências com o RHiD</option>
          <option value="sem_falta">Só quem não teve falta</option>
          <option value="todos">Todos os colaboradores</option>
        </select>
      </div>

      {/* Resumo */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Cartao titulo="Listados" valor={String(filtradas.length)} cor="text-gray-900" />
        <Cartao titulo="Com falta no mês" valor={String(comFalta.length)} cor="text-red-600" />
        <Cartao titulo="Dias de falta" valor={String(totalDias)} cor="text-amber-600" />
        <Cartao titulo="Divergências RHiD"
          valor={rhid.estado === 'ok' ? String(divergentes.length) : '…'}
          cor={divergentes.length > 0 ? 'text-amber-600' : 'text-emerald-600'} />
      </div>

      {/* Lista */}
      <div className="rounded-2xl border bg-white shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b">
              <tr className="text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2.5 font-semibold">Colaborador</th>
                <th className="px-4 py-2.5 font-semibold hidden md:table-cell">Empresa</th>
                <th className="px-4 py-2.5 font-semibold">Situação</th>
                <th className="px-4 py-2.5 font-semibold">Falta RHiD</th>
                <th className="px-4 py-2.5 font-semibold">Comparação</th>
                <th className="px-4 py-2.5 font-semibold hidden xl:table-cell">Datas</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y">
              {filtradas.map(l => {
                const c = comparacoes.get(l.candidate_id)
                return (
                  <tr key={l.candidate_id}
                    className={`hover:bg-gray-50 ${c?.status === 'diverge' ? 'bg-amber-50/40' : l.dias > 0 ? 'bg-red-50/30' : ''}`}>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <span className="font-medium text-gray-900">{formatName(l.nome)}</span>
                      {l.vinculo === 'intermitente' && (
                        <span className="ml-2 text-[9px] font-bold uppercase tracking-wide rounded-full px-1.5 py-0.5 bg-sky-100 text-sky-700 align-middle">
                          Intermitente
                        </span>
                      )}
                      {l.desligado && (
                        <span title="Desligado — aparece por ter falta lançada neste mês"
                          className="ml-2 text-[9px] font-bold uppercase tracking-wide rounded-full px-1.5 py-0.5 bg-gray-200 text-gray-600 align-middle">
                          Desligado
                        </span>
                      )}
                      {l.cargo && <span className="block text-[11px] text-muted-foreground">{l.cargo}</span>}
                      <span className="block md:hidden text-[11px] text-muted-foreground">{l.empresa ?? '—'}</span>
                    </td>
                    <td className="px-4 py-2.5 text-gray-600 whitespace-nowrap hidden md:table-cell">{l.empresa ?? '—'}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      {l.dias > 0 ? (
                        <>
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide rounded-full px-2 py-0.5 bg-red-100 text-red-700">
                            <AlertTriangle className="w-3 h-3" />
                            {l.dias} falta{l.dias !== 1 ? 's' : ''}
                          </span>
                          <span className="block text-[11px] text-muted-foreground mt-0.5">
                            {l.registros} registro{l.registros !== 1 ? 's' : ''}
                            {l.tipos.length > 0 && ` · ${l.tipos.map(t => TIPO_LABEL[t] ?? t).join(', ')}`}
                          </span>
                        </>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide rounded-full px-2 py-0.5 bg-emerald-100 text-emerald-700">
                          <CheckCircle2 className="w-3 h-3" />Sem falta
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      {l.confianca ? (
                        <div>
                          <input type="number" min={0} max={31} inputMode="numeric"
                            value={manual[l.candidate_id] ?? ''} placeholder="—"
                            onChange={e => setManual(m => ({ ...m, [l.candidate_id]: e.target.value.replace(/\D/g, '').slice(0, 2) }))}
                            aria-label={`Faltas de ${formatName(l.nome)} (manual)`}
                            className="h-8 w-16 border border-gray-300 rounded-md px-2 text-sm bg-white text-right" />
                          <span className="block text-[10px] text-muted-foreground mt-0.5">Cargo de confiança · manual</span>
                        </div>
                      ) : l.vinculo === 'intermitente' ? (
                        <span className="text-[11px] text-gray-500">Intermitente · fora do RHiD</span>
                      ) : (
                        <CelulaRhid estado={rhid.estado} comparacao={c} />
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      <CelulaComparacao estado={rhid.estado} comparacao={c} app={l.datasInjustificadas.length} />
                      {c?.origem === 'rhid' && c.soRhid.length > 0 && (
                        <button onClick={() => { setErro(''); setRegistrando({ linha: l, datas: c.soRhid }) }}
                          className="mt-1.5 inline-flex items-center gap-1 rounded-md border border-red-200 bg-white px-2 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-50">
                          <CalendarX className="w-3 h-3" />Registrar faltas injustificadas
                        </button>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-gray-600 hidden xl:table-cell">
                      {l.datas.length > 0 ? l.datas.map(dataCurta).join(', ') : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <Link href={`/admin/candidatos/${l.candidate_id}?tab=ferias`}
                        className="inline-flex items-center gap-1 text-[12px] font-medium text-primary hover:underline whitespace-nowrap">
                        Ficha<ExternalLink className="w-3 h-3" />
                      </Link>
                    </td>
                  </tr>
                )
              })}
              {filtradas.length === 0 && (
                <tr><td colSpan={7} className="px-4 py-10 text-center text-muted-foreground">
                  {situacao === 'com_falta'
                    ? `Nenhuma falta registrada em ${rotuloMes(competencia).toLowerCase()}.`
                    : situacao === 'divergente'
                      ? (rhid.estado === 'ok' ? 'Nenhuma divergência com o RHiD.' : 'Aguardando a leitura do RHiD.')
                      : 'Nenhum colaborador encontrado.'}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Registrar na ficha as faltas que só o RHiD tem */}
      {registrando && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
          onClick={() => !salvando && setRegistrando(null)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-2.5 px-5 py-4 border-b">
              <div className="w-9 h-9 rounded-full bg-red-50 flex items-center justify-center shrink-0">
                <CalendarX className="w-4 h-4 text-red-600" />
              </div>
              <h2 className="text-base font-semibold">Registrar faltas injustificadas</h2>
            </div>
            <div className="px-5 py-4 text-sm text-gray-600 space-y-1.5">
              <p>
                <strong className="text-gray-900">{formatName(registrando.linha.nome)}</strong> —{' '}
                <strong>{registrando.datas.length}</strong> falta(s) que estão só no RHiD:
              </p>
              <p className="text-[12px] text-gray-800">{registrando.datas.map(dataCurta).join(', ')}</p>
              <p className="text-[12px] text-gray-500">
                Ficam lançadas na ficha do colaborador (aba Férias) como injustificadas e entram
                no fechamento da folha. Dias seguidos viram um lançamento só.
              </p>
              {erro && <p className="text-[12px] text-red-700">{erro}</p>}
            </div>
            <div className="flex justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-2xl">
              <Button variant="outline" onClick={() => setRegistrando(null)} disabled={salvando}>Cancelar</Button>
              <Button onClick={registrarFaltas} disabled={salvando}
                className="gap-1.5 bg-red-600 hover:bg-red-700 text-white">
                {salvando ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CalendarX className="w-3.5 h-3.5" />}Registrar
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmar aprovação */}
      {confirmando && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
          onClick={() => !salvando && setConfirmando(false)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-2.5 px-5 py-4 border-b">
              <div className="w-9 h-9 rounded-full bg-emerald-50 flex items-center justify-center shrink-0">
                <Check className="w-4 h-4 text-emerald-600" />
              </div>
              <h2 className="text-base font-semibold">Aprovar faltas de {rotuloMes(competencia).toLowerCase()}</h2>
            </div>
            <div className="px-5 py-4 text-sm text-gray-600 space-y-1.5">
              <p><strong>{comFalta.length}</strong> colaborador(es) com falta no app — <strong>{diasAppTotal}</strong> dia(s).</p>
              <p>No RHiD: <strong>{rhid.estado === 'ok' ? `${diasRhidTotal} dia(s)` : 'não lido'}</strong>.</p>
              {divergentes.length > 0 && (
                <p className="text-[12px] text-amber-700">
                  Ainda há <strong>{divergentes.length}</strong> divergência(s). Aprovar assim registra as
                  faltas como estão no app; o que não bateu fica anotado na aprovação.
                </p>
              )}
              {rhid.estado === 'erro' && (
                <p className="text-[12px] text-amber-700">O RHiD não respondeu: a aprovação fica sem a comparação.</p>
              )}
              {pendentesManual.length > 0 && (
                <p className="text-[12px] text-amber-700">
                  {pendentesManual.length} de cargo de confiança sem as faltas informadas
                  ({pendentesManual.map(l => formatName(l.nome).split(' ')[0]).join(', ')}).
                </p>
              )}
              <p className="text-[12px] text-gray-500">
                As faltas aprovadas passam a contar no quadro de férias da ficha e no relatório de Faltas.
              </p>
              <p className="text-[12px] text-gray-500">
                Vale para o mês inteiro (todas as empresas). Fica registrado com seu usuário e a data.
                {aprovacao ? ' Reaprovar substitui a aprovação anterior.' : ''}
              </p>
              {erro && <p className="text-[12px] text-red-700">{erro}</p>}
            </div>
            <div className="flex justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-2xl">
              <Button variant="outline" onClick={() => setConfirmando(false)} disabled={salvando}>Cancelar</Button>
              <Button onClick={aprovar} disabled={salvando} className="gap-1.5">
                {salvando ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}Aprovar
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function CelulaRhid({ estado, comparacao }: { estado: EstadoRhid['estado']; comparacao?: Comparacao }) {
  if (estado === 'carregando') return <Loader2 className="w-4 h-4 animate-spin text-gray-400" />
  if (estado === 'erro' || !comparacao) return <span className="text-gray-400">—</span>
  if (comparacao.status === 'sem_rhid') {
    return <span className="text-[11px] text-gray-500">{comparacao.motivo ? MOTIVO_LABEL[comparacao.motivo] : '—'}</span>
  }
  const n = comparacao.rhid.length
  if (n === 0) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide rounded-full px-2 py-0.5 bg-emerald-100 text-emerald-700">
        <CheckCircle2 className="w-3 h-3" />Sem falta
      </span>
    )
  }
  return (
    <>
      <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide rounded-full px-2 py-0.5 bg-red-100 text-red-700">
        <AlertTriangle className="w-3 h-3" />{n} falta{n !== 1 ? 's' : ''}
      </span>
      <span className="block text-[11px] text-muted-foreground mt-0.5 whitespace-normal">
        {comparacao.rhid.map(dataCurta).join(', ')}
      </span>
    </>
  )
}

function CelulaComparacao({ estado, comparacao, app }: { estado: EstadoRhid['estado']; comparacao?: Comparacao; app: number }) {
  if (comparacao?.status === 'manual_pendente') {
    return <span className="text-[11px] text-amber-700">Informe as faltas</span>
  }
  if (comparacao?.origem === 'manual' && comparacao.status === 'diverge') {
    return (
      <div className="space-y-0.5">
        <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide rounded-full px-2 py-0.5 bg-amber-100 text-amber-800">
          <AlertCircle className="w-3 h-3" />Diverge
        </span>
        <span className="block text-[11px] text-amber-800">Manual: {comparacao.manual ?? 0} · App: {app}</span>
      </div>
    )
  }
  if (estado === 'carregando' && comparacao?.origem !== 'manual' && comparacao?.status !== 'intermitente') {
    return <Loader2 className="w-4 h-4 animate-spin text-gray-400" />
  }
  if (!comparacao || comparacao.status === 'sem_rhid') return <span className="text-gray-400">—</span>
  if (comparacao.status === 'intermitente') {
    return <span className="text-[11px] text-gray-500" title="Intermitente trabalha quando é convocado: não é consultado no RHiD.">—</span>
  }
  if (comparacao.status === 'confere') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide rounded-full px-2 py-0.5 bg-emerald-100 text-emerald-700">
        <Check className="w-3 h-3" />Confere
      </span>
    )
  }
  return (
    <div className="space-y-0.5">
      <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide rounded-full px-2 py-0.5 bg-amber-100 text-amber-800">
        <AlertCircle className="w-3 h-3" />Diverge
      </span>
      {comparacao.soRhid.length > 0 && (
        <span className="block text-[11px] text-amber-800">Só no RHiD: {comparacao.soRhid.map(dataCurta).join(', ')}</span>
      )}
      {comparacao.soApp.length > 0 && (
        <span className="block text-[11px] text-amber-800">Só no app: {comparacao.soApp.map(dataCurta).join(', ')}</span>
      )}
    </div>
  )
}

function Cartao({ titulo, valor, cor }: { titulo: string; valor: string; cor: string }) {
  return (
    <div className="rounded-xl border bg-white p-3.5 shadow-sm">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground font-semibold">{titulo}</p>
      <p className={`text-2xl font-bold ${cor} mt-0.5`}>{valor}</p>
    </div>
  )
}
