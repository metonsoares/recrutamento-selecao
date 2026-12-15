'use client'
import { useState, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import {
  Gift, Search, Download, CheckCircle2, AlertCircle, Loader2, Check,
  ExternalLink, History, ChevronLeft, ChevronRight, ChevronDown, Ban, Copy,
  FileSpreadsheet, FileText, FileCode, Trash2, Pencil, X, Undo2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { formatName, contemBusca } from '@/lib/helpers'
import { gerarXlsx, baixarArquivo } from '@/lib/xlsx'
import { gerarPdfTabela } from '@/lib/pdf'
import { MESES, maiuscula, mesVizinho, rotuloMes } from '@/lib/competencia'

// ─── Tipos ────────────────────────────────────────────────────────────────────

export interface LinhaCaju {
  candidate_id: string
  nome: string
  cargo: string | null
  empresa_id: string | null
  empresa: string | null
  faltas: number
  advertencias: number
  em_experiencia: boolean
  /** yyyy-mm-dd — fim do período de experiência (null = sem experiência ou sem data) */
  fim_experiencia: string | null
  sem_data_admissao: boolean
  /** Dias da competência em que a pessoa esteve de férias (0 = mês inteiro trabalhado). */
  dias_ferias: number
  /** Dias do mês da competência, base do cálculo proporcional. */
  dias_mes: number
  /** Passou o mês inteiro afastado (contrato suspenso, INSS): não recebe. */
  afastado_mes: boolean
  /** Marcado pelo master como sem direito nesta competência (null = sem marcação). */
  sem_direito: { motivo: string; por: string | null; em: string } | null
  elegivel: boolean
}

export interface EmpresaOpcao { id: string; nome: string }
export interface PagamentoHistorico {
  candidate_id: string
  competencia: string
  valor: number
  /** Snapshot da aprovação — usado na exportação de meses passados. */
  nome: string
  cargo: string | null
  empresa_id: string | null
  empresa_nome: string | null
}

interface CicloAprovado {
  valor_padrao: number
  total: number
  aprovado_por: string | null
  aprovado_em: string
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** "2026-07-01" → "julho de 2026" (sem passar por Date, que desloca fuso). */


/** Prazo de pagamento: dia 10 do mês seguinte à competência. */
function prazoPagamento(c: string): string {
  const [ano, mes] = c.split('-').map(Number)
  const d = new Date(ano, mes, 10)
  return `10/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`
}

const INPUT = 'h-9 w-full border border-gray-300 rounded-md px-2.5 text-sm bg-white'

/** Só a primeira letra em maiúscula ("julho de 2026" → "Julho de 2026"). */
/**
 * Saldo no CSV do pedido de premiação: inteiro sem casas ("250"); com
 * centavos usa vírgula ("250,50"), padrão brasileiro do arquivo com ";".
 */
function valorCsv(n: number): string {
  const v = Math.round(n * 100) / 100
  return Number.isInteger(v) ? String(v) : v.toFixed(2).replace('.', ',')
}

function brl(n: number): string {
  return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

// ─── Componente ───────────────────────────────────────────────────────────────

export function PremioCajuClient({
  competencia, linhas, empresas, historico, competenciasAprovadas, cpfs, cicloAprovado,
}: {
  competencia: string
  linhas: LinhaCaju[]
  empresas: EmpresaOpcao[]
  historico: PagamentoHistorico[]
  competenciasAprovadas: string[]
  /** candidate_id → CPF só com dígitos (para o CSV do pedido de premiação) */
  cpfs: Record<string, string>
  cicloAprovado: CicloAprovado | null
}) {
  const router = useRouter()
  const [busca, setBusca] = useState('')
  const [empresaFiltro, setEmpresaFiltro] = useState('')
  // Sempre começa em branco, mesmo em mês já aprovado: valor preenchido de
  // saída convida a aprovar sem conferir.
  const [valorPadrao, setValorPadrao] = useState('')
  const [ajustes, setAjustes] = useState<Record<string, string>>({})
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState('')
  const [ok, setOk] = useState('')
  const [confirmando, setConfirmando] = useState(false)
  const [historicoAberto, setHistoricoAberto] = useState<Set<string>>(new Set())
  const [menuExportar, setMenuExportar] = useState(false)
  const [removendo, setRemovendo] = useState<{ linha: LinhaCaju; pagamento: PagamentoHistorico } | null>(null)
  const [excluindo, setExcluindo] = useState(false)
  const [editandoPremio, setEditandoPremio] = useState<
    { linha: LinhaCaju; pagamento: PagamentoHistorico; valor: string } | null
  >(null)
  const [marcando, setMarcando] = useState<{ linha: LinhaCaju; motivo: string } | null>(null)
  const [desfazendo, setDesfazendo] = useState<string | null>(null)

  /** Marca (ou troca o motivo de) uma pessoa como sem direito ao prêmio no mês. */
  async function marcarSemDireito() {
    if (!marcando) return
    const motivo = marcando.motivo.trim()
    if (motivo.length < 3) { setErro('Escreva o motivo.'); return }
    setExcluindo(true); setErro(''); setOk('')
    try {
      const res = await fetch('/api/admin/folha-pagamento/premio-caju/sem-direito', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ competencia, candidate_id: marcando.linha.candidate_id, motivo }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || 'Erro ao marcar.')
      setOk(`${formatName(marcando.linha.nome)} marcado sem direito ao prêmio em ${rotuloMes(competencia)}.`)
      // O valor digitado na linha não vale mais: sai do ajuste.
      setAjustes(a => { const n = { ...a }; delete n[marcando.linha.candidate_id]; return n })
      setMarcando(null)
      router.refresh()
    } catch (e) {
      setErro((e as Error).message)
    } finally { setExcluindo(false) }
  }

  /** Desfaz a marcação: a pessoa volta às regras automáticas do mês. */
  async function desfazerSemDireito(l: LinhaCaju) {
    setDesfazendo(l.candidate_id); setErro(''); setOk('')
    try {
      const res = await fetch('/api/admin/folha-pagamento/premio-caju/sem-direito', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ competencia, candidate_id: l.candidate_id }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || 'Erro ao desfazer.')
      setOk(`${formatName(l.nome)} voltou a seguir as regras do mês.`)
      router.refresh()
    } catch (e) {
      setErro((e as Error).message)
    } finally { setDesfazendo(null) }
  }

  async function salvarValorPremio() {
    if (!editandoPremio) return
    const novo = Number(editandoPremio.valor.replace(/\./g, '').replace(',', '.')) || 0
    if (novo <= 0) { setErro('Informe um valor maior que zero.'); return }
    setExcluindo(true); setErro('')
    try {
      const res = await fetch('/api/admin/folha-pagamento/premio-caju', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidate_id: editandoPremio.linha.candidate_id,
          competencia: editandoPremio.pagamento.competencia,
          valor: novo,
        }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || 'Erro ao salvar.')
      setOk(`Prêmio de ${formatName(editandoPremio.linha.nome)} em ${rotuloMes(editandoPremio.pagamento.competencia)} alterado para ${brl(novo)}.`)
      setEditandoPremio(null)
      router.refresh()
    } catch (e) {
      setErro((e as Error).message)
    } finally { setExcluindo(false) }
  }

  async function removerPremio() {
    if (!removendo) return
    setExcluindo(true); setErro('')
    try {
      const res = await fetch('/api/admin/folha-pagamento/premio-caju', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidate_id: removendo.linha.candidate_id,
          competencia: removendo.pagamento.competencia,
        }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || 'Erro ao remover.')
      setOk(`Prêmio de ${formatName(removendo.linha.nome)} removido de ${rotuloMes(removendo.pagamento.competencia)}.`)
      setRemovendo(null)
      router.refresh()
    } catch (e) {
      setErro((e as Error).message)
    } finally { setExcluindo(false) }
  }

  const alternarHistorico = (id: string) => setHistoricoAberto(s => {
    const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n
  })

  const padraoNum = Number(valorPadrao.replace(/\./g, '').replace(',', '.')) || 0

  /**
   * Valor efetivo da pessoa: ajuste individual, senão o valor do mês.
   * NÃO herda o que já foi aprovado — o fechamento anterior fica visível no
   * histórico embaixo do nome, e a tela começa sempre zerada para o valor ser
   * uma decisão consciente a cada rodada.
   */
  /**
   * O que já foi aprovado NESTE mês, por pessoa. Mês fechado mostra o valor que
   * foi aprovado — antes a tela voltava zerada e o "Total do mês" não batia com
   * o fechamento.
   */
  const aprovadoPorCand = useMemo(() => {
    const m = new Map<string, number>()
    for (const h of historico) {
      if (h.competencia === competencia) m.set(h.candidate_id, Number(h.valor) || 0)
    }
    return m
  }, [historico, competencia])

  function valorDe(l: LinhaCaju): number {
    const aj = ajustes[l.candidate_id]
    if (aj !== undefined) return Number(aj.replace(/\./g, '').replace(',', '.')) || 0
    const aprovado = aprovadoPorCand.get(l.candidate_id)
    if (aprovado !== undefined) return aprovado
    return proporcionalDe(l)
  }

  /**
   * Valor do mês proporcional aos dias trabalhados: quem passou parte da
   * competência de férias recebe a parte do mês em que esteve trabalhando
   * (sai dia 15 de setembro → 14 dos 30 dias). Sem férias no mês, é o valor
   * cheio. O campo da linha continua mandando quando o RH digita outro valor.
   */
  function proporcionalDe(l: LinhaCaju): number {
    if (padraoNum <= 0 || l.dias_ferias <= 0 || l.dias_mes <= 0) return padraoNum
    const trabalhados = Math.max(0, l.dias_mes - l.dias_ferias)
    return Math.round((padraoNum * trabalhados / l.dias_mes) * 100) / 100
  }

  const historicoPorCand = useMemo(() => {
    const m = new Map<string, PagamentoHistorico[]>()
    for (const h of historico) {
      const arr = m.get(h.candidate_id) ?? []
      arr.push(h)
      m.set(h.candidate_id, arr)
    }
    for (const arr of m.values()) arr.sort((a, b) => b.competencia.localeCompare(a.competencia))
    return m
  }, [historico])

  const filtradas = linhas.filter(l => {
    if (empresaFiltro && l.empresa_id !== empresaFiltro) return false
    const termo = busca.trim()
    if (!termo) return true
    // Busca por CPF: compara só os dígitos, então funciona com ou sem máscara.
    const digitos = termo.replace(/\D/g, '')
    if (digitos.length >= 3 && (cpfs[l.candidate_id] ?? '').includes(digitos)) return true
    return contemBusca(`${l.nome} ${l.cargo ?? ''}`, termo)
  })

  const elegiveis = filtradas.filter(l => l.elegivel)
  // Quem entra no FECHAMENTO é a empresa inteira, não o que a busca deixou na
  // tela: a rota substitui o escopo, então aprovar com um nome digitado no
  // campo de busca apagaria todos os outros do mês. (Os cartões e o "aplicar a
  // todos" seguem a lista visível de propósito.)
  const elegiveisNoEscopo = linhas.filter(
    l => l.elegivel && (!empresaFiltro || l.empresa_id === empresaFiltro),
  )
  const bloqueados = filtradas.length - elegiveis.length
  // Marcados pelo master no escopo do fechamento (aviso no Aprovar).
  const marcadosNoEscopo = linhas.filter(
    l => l.sem_direito && (!empresaFiltro || l.empresa_id === empresaFiltro),
  )
  /**
   * Total do mês. Em mês já aprovado é a SOMA DO FECHAMENTO (inclusive de quem
   * saiu da lista depois, por falta ou desligamento); enquanto não há
   * aprovação, é o que está montado na tela.
   */
  const aprovadosDoMes = historico.filter(
    h => h.competencia === competencia && (!empresaFiltro || h.empresa_id === empresaFiltro),
  )
  const totalPagar = aprovadosDoMes.length > 0
    ? aprovadosDoMes.reduce((s, h) => s + (Number(h.valor) || 0), 0)
    : elegiveis.reduce((s, l) => s + valorDe(l), 0)
  // Só entram no fechamento quem tem valor > 0 — é isso que habilita o Aprovar
  // (antes o botão exigia o campo "Valor do mês", mesmo com valores por linha).
  const comValor = elegiveis.filter(l => valorDe(l) > 0).length
  const nomeEmpresa = empresas.find(e => e.id === empresaFiltro)?.nome

  /** Replica o valor do mês nas linhas que estão listadas no filtro atual. */
  function aplicarATodos() {
    setAjustes(a => {
      const novo = { ...a }
      // Cada linha recebe o SEU valor: quem teve férias no mês leva a parte
      // proporcional, não o valor cheio digitado em cima.
      for (const l of elegiveis) {
        novo[l.candidate_id] = proporcionalDe(l).toFixed(2).replace('.', ',')
      }
      return novo
    })
    setOk(`Valor aplicado a ${elegiveis.length} colaborador${elegiveis.length !== 1 ? 'es' : ''}${nomeEmpresa ? ` de ${nomeEmpresa}` : ''}.`)
  }

  /**
   * Exporta um período. Mês já aprovado sai do snapshot gravado (fiel ao que
   * foi aprovado); o mês em tela ainda não aprovado sai dos valores atuais.
   */
  async function exportar(periodo: string, empresaId: string, formato: 'xlsx' | 'pdf' | 'csv') {
    const aprovados = historico
      .filter(h => h.competencia === periodo && (!empresaId || h.empresa_id === empresaId))
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))

    const daTela = periodo === competencia
      ? linhas
          .filter(l => l.elegivel && (!empresaId || l.empresa_id === empresaId) && valorDe(l) > 0)
          .map(l => ({ candidate_id: l.candidate_id, nome: l.nome, empresa_nome: l.empresa, valor: valorDe(l) }))
      : []

    const itens = aprovados.length > 0
      ? aprovados.map(h => ({ candidate_id: h.candidate_id, nome: h.nome, empresa_nome: h.empresa_nome, valor: h.valor }))
      : daTela

    if (itens.length === 0) {
      setErro(`Nada para exportar em ${rotuloMes(periodo)}${empresaId ? ' nessa empresa' : ''}.`)
      return
    }

    const total = itens.reduce((s, i) => s + i.valor, 0)
    const empresaLabel = empresas.find(e => e.id === empresaId)?.nome
    const nomeArquivo = `premio-caju-${periodo.slice(0, 7)}${empresaLabel ? '-' + empresaLabel.replace(/[^\w]+/g, '-') : ''}`
    // CPF no Excel e no PDF (o CSV do pedido de premiação segue só "CPF;Saldo"):
    // sem ele, um CPF solto no arquivo não tem como ser conferido com a pessoa.
    const cabecalho = ['Funcionário', 'CPF', 'Empresa', 'Valor']
    const cpfDe = (id: string) => {
      const d = cpfs[id] ?? ''
      return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : '—'
    }
    const situacao = aprovados.length > 0 ? 'aprovado' : 'ainda não aprovado'

    if (formato === 'csv') {
      // Modelo do pedido de premiação: "CPF;Saldo", CPF só com dígitos.
      const comCpf = itens.filter(i => cpfs[i.candidate_id])
      const semCpf = itens.length - comCpf.length
      if (comCpf.length === 0) {
        setErro('Nenhum colaborador desse período tem CPF cadastrado.')
        return
      }
      const linhasCsv = comCpf.map(i => `${cpfs[i.candidate_id]};${valorCsv(i.valor)}`)
      const conteudo = ['CPF;Saldo', ...linhasCsv].join('\r\n') + '\r\n'
      baixarArquivo(new Blob([conteudo], { type: 'text/csv;charset=utf-8' }), `${nomeArquivo}.csv`)
      setOk(
        `${comCpf.length} lançamentos exportados de ${rotuloMes(periodo)}.` +
        (semCpf > 0 ? ` ${semCpf} ficaram de fora por não ter CPF cadastrado.` : ''),
      )
      setMenuExportar(false)
      return
    }

    if (formato === 'xlsx') {
      const corpo = itens.map(i => [formatName(i.nome), cpfDe(i.candidate_id), i.empresa_nome ?? '—', i.valor])
      baixarArquivo(await gerarXlsx([cabecalho, ...corpo, ['TOTAL', '', '', total]], 'Prêmio Caju'), `${nomeArquivo}.xlsx`)
    } else {
      const corpo = itens.map(i => [formatName(i.nome), cpfDe(i.candidate_id), i.empresa_nome ?? '—', brl(i.valor)])
      const blob = await gerarPdfTabela({
        titulo: 'Prêmio Caju',
        subtitulo: `${maiuscula(rotuloMes(periodo))} · ${empresaLabel ?? 'Todas as empresas'} · ${itens.length} colaboradores · Total ${brl(total)} · pagar até ${prazoPagamento(periodo)} · ${situacao}`,
        cabecalho,
        linhas: [...corpo, ['TOTAL', '', '', brl(total)]],
      })
      baixarArquivo(blob, `${nomeArquivo}.pdf`)
    }
    setOk(`${itens.length} lançamentos exportados de ${rotuloMes(periodo)}.`)
    setMenuExportar(false)
  }

  async function aprovar() {
    setSalvando(true); setErro(''); setOk('')
    try {
      const res = await fetch('/api/admin/folha-pagamento/premio-caju', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          competencia,
          valor_padrao: padraoNum,
          escopo_empresa: empresaFiltro || null,
          itens: elegiveisNoEscopo.map(l => ({
            candidate_id: l.candidate_id, nome: l.nome, cargo: l.cargo,
            empresa_id: l.empresa_id, empresa_nome: l.empresa, valor: valorDe(l),
          })),
        }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || 'Erro ao aprovar.')
      setOk(`${d.aprovados} colaboradores aprovados — ${brl(d.total)}.`)
      setConfirmando(false)
      router.refresh()
    } catch (e) {
      setErro((e as Error).message)
    } finally { setSalvando(false) }
  }

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-5">

      {/* ── Cabeçalho ── */}
      <div className="flex items-start gap-3 flex-wrap">
        <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
          <Gift className="w-5 h-5 text-primary" />
        </div>
        <div className="flex-1 min-w-[220px]">
          <h1 className="text-2xl font-bold leading-tight">Prêmio Caju</h1>
          <p className="text-sm text-muted-foreground">
            Competência <strong className="text-gray-700">{rotuloMes(competencia)}</strong> · pagar até {prazoPagamento(competencia)}
          </p>
        </div>
        {/* Navegador de mês: o período fica escrito entre as setas. */}
        <div className="inline-flex items-center rounded-lg border bg-white overflow-hidden">
          <Link href={`?competencia=${mesVizinho(competencia, -1)}`} scroll={false}
            className="p-2 hover:bg-gray-50" title="Mês anterior">
            <ChevronLeft className="w-4 h-4 text-gray-500" />
          </Link>
          <span className="px-3 text-[13px] font-semibold text-gray-800 border-x whitespace-nowrap">
            {maiuscula(rotuloMes(competencia))}
          </span>
          <Link href={`?competencia=${mesVizinho(competencia, 1)}`} scroll={false}
            className="p-2 hover:bg-gray-50" title="Mês seguinte">
            <ChevronRight className="w-4 h-4 text-gray-500" />
          </Link>
        </div>
      </div>

      {cicloAprovado && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 flex items-center gap-2 flex-wrap">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <p className="text-[13px] text-emerald-900 flex-1">
            Mês <strong>aprovado</strong> — {brl(cicloAprovado.total)}
            {cicloAprovado.aprovado_por ? ` por ${cicloAprovado.aprovado_por}` : ''}. Reaprovar substitui o fechamento.
          </p>
        </div>
      )}

      {/* ── Regra ── */}
      <div className="rounded-xl border bg-white p-3.5 text-[12.5px] text-gray-600 shadow-sm">
        Recebem os contratados <strong>já efetivados</strong> e <strong>sem falta injustificada e sem advertência</strong> em {rotuloMes(competencia)}.
        Quem ainda estava <strong>em experiência no último dia do mês</strong> não recebe — quem foi efetivado durante o mês recebe.
        Quem está com “Não aplicável” no documento não entra na lista. Afastamento e atestado não tiram o prêmio.
        O master pode marcar alguém como <strong>sem direito no mês</strong>, com o motivo — a pessoa fica de fora do fechamento.
      </div>

      {/* ── Filtros e valor ── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input value={busca} onChange={e => setBusca(e.target.value)} placeholder="Buscar por nome, cargo ou CPF…"
            className="h-9 w-full border border-gray-300 rounded-md pl-8 pr-2.5 text-sm bg-white" />
        </div>
        <select value={empresaFiltro} onChange={e => setEmpresaFiltro(e.target.value)}
          className="h-9 w-full border border-gray-300 rounded-md px-2.5 text-sm bg-white">
          <option value="">Todas as empresas</option>
          {empresas.map(e => <option key={e.id} value={e.id}>{e.nome}</option>)}
        </select>
        <div className="flex gap-2">
          <div className="relative flex-1">
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-400">R$</span>
            <input value={valorPadrao} onChange={e => setValorPadrao(e.target.value.replace(/[^\d,.]/g, ''))}
              placeholder="Valor do mês" inputMode="decimal"
              className="h-9 w-full border border-gray-300 rounded-md pl-9 pr-2.5 text-sm bg-white" />
          </div>
          <Button
            variant="outline" onClick={aplicarATodos} disabled={padraoNum <= 0 || elegiveis.length === 0}
            title={nomeEmpresa ? `Aplicar a todos de ${nomeEmpresa}` : 'Aplicar a todos os listados'}
            className="gap-1.5 shrink-0"
          >
            <Copy className="w-3.5 h-3.5" />Aplicar a todos
          </Button>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => { setErro(''); setOk(''); setMenuExportar(true) }}
            className="gap-1.5 flex-1">
            <Download className="w-3.5 h-3.5" />Exportar
          </Button>
          <Button onClick={() => { setErro(''); setOk(''); setConfirmando(true) }}
            disabled={comValor === 0}
            title={comValor === 0 ? 'Preencha o valor de pelo menos um colaborador' : undefined}
            className="gap-1.5 flex-1">
            <Check className="w-3.5 h-3.5" />Aprovar
          </Button>
        </div>
      </div>

      {/* ── Resumo ── */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Cartao titulo="Vão receber" valor={String(elegiveis.length)} cor="text-emerald-700" />
        <Cartao titulo="Sem direito" valor={String(bloqueados)} cor="text-red-600" />
        <Cartao titulo="Total do mês" valor={brl(totalPagar)} cor="text-gray-900"
          nota={aprovadosDoMes.length > 0
            ? `aprovado · ${aprovadosDoMes.length} colaborador${aprovadosDoMes.length !== 1 ? 'es' : ''}`
            : undefined} />
        <Cartao titulo="Empresa" valor={nomeEmpresa ?? 'Todas'} cor="text-gray-900" pequeno />
      </div>

      {erro && <p className="text-[13px] text-red-600 flex items-center gap-1"><AlertCircle className="w-3.5 h-3.5" />{erro}</p>}
      {ok && <p className="text-[13px] text-emerald-700 flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" />{ok}</p>}

      {/* ── Lista ── */}
      <div className="rounded-2xl border bg-white shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b">
              <tr className="text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2.5 font-semibold">Colaborador</th>
                <th className="px-4 py-2.5 font-semibold hidden md:table-cell">Cargo</th>
                <th className="px-4 py-2.5 font-semibold hidden sm:table-cell">Empresa</th>
                <th className="px-4 py-2.5 font-semibold">Situação no mês</th>
                <th className="px-4 py-2.5 font-semibold">Valor</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y">
              {filtradas.map(l => {
                const hist = historicoPorCand.get(l.candidate_id) ?? []
                return (
                  <tr key={l.candidate_id} className={l.elegivel ? 'hover:bg-gray-50' : 'bg-red-50/40'}>
                    <td className="px-4 py-2.5 font-medium text-gray-900 whitespace-nowrap">
                      {formatName(l.nome)}
                      {l.em_experiencia ? (
                        <span
                          title={l.fim_experiencia ? `Experiência até ${l.fim_experiencia.split('-').reverse().join('/')}` : undefined}
                          className="ml-2 text-[9px] font-bold uppercase tracking-wide rounded-full px-1.5 py-0.5 bg-amber-100 text-amber-700 align-middle"
                        >
                          Em experiência
                        </span>
                      ) : (
                        <span className="ml-2 text-[9px] font-bold uppercase tracking-wide rounded-full px-1.5 py-0.5 bg-emerald-100 text-emerald-700 align-middle">
                          Efetivado
                        </span>
                      )}
                      {l.dias_ferias > 0 && (
                        <span title={`${l.dias_ferias} de ${l.dias_mes} dias de férias no mês — prêmio proporcional aos ${l.dias_mes - l.dias_ferias} dias trabalhados`}
                          className="ml-1.5 text-[9px] font-bold uppercase tracking-wide rounded-full px-1.5 py-0.5 bg-sky-100 text-sky-700 align-middle">
                          Férias {l.dias_ferias}d
                        </span>
                      )}
                      {l.sem_data_admissao && (
                        <span title="Ficha sem data de admissão — não dá para calcular a experiência"
                          className="ml-1.5 text-[9px] font-bold uppercase tracking-wide rounded-full px-1.5 py-0.5 bg-gray-100 text-gray-500 align-middle">
                          Sem data
                        </span>
                      )}
                      {hist.length > 0 && (
                        <div className="mt-1">
                          <button onClick={() => alternarHistorico(l.candidate_id)}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline">
                            {historicoAberto.has(l.candidate_id)
                              ? <ChevronDown className="w-3 h-3" />
                              : <ChevronRight className="w-3 h-3" />}
                            <History className="w-3 h-3" />
                            {hist.length} prêmio{hist.length !== 1 ? 's' : ''} recebido{hist.length !== 1 ? 's' : ''}
                          </button>
                          {historicoAberto.has(l.candidate_id) && (
                            <div className="mt-1 ml-4 pl-2.5 border-l-2 border-emerald-200 space-y-0.5">
                              {hist.map(h => (
                                <p key={h.competencia} className="text-[11.5px] text-gray-600 font-normal flex items-center gap-1">
                                  <span>
                                    {maiuscula(rotuloMes(h.competencia))}
                                    {' — '}
                                    <strong className="text-emerald-700">{brl(h.valor)}</strong>
                                  </span>
                                  <button
                                    onClick={() => setEditandoPremio({ linha: l, pagamento: h, valor: String(h.valor).replace('.', ',') })}
                                    title="Editar o valor deste prêmio"
                                    className="p-1 text-gray-400 hover:text-primary hover:bg-gray-100 rounded"
                                  >
                                    <Pencil className="w-3 h-3" />
                                  </button>
                                  <button
                                    onClick={() => setRemovendo({ linha: l, pagamento: h })}
                                    title="Remover este prêmio"
                                    className="p-1 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                </p>
                              ))}
                              <p className="text-[11px] text-gray-500 font-normal pt-0.5 border-t mt-1">
                                Total: <strong className="text-gray-700">{brl(hist.reduce((s, h) => s + h.valor, 0))}</strong>
                              </p>
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-gray-600 hidden md:table-cell">{l.cargo ?? '—'}</td>
                    <td className="px-4 py-2.5 text-gray-600 hidden sm:table-cell">{l.empresa ?? '—'}</td>
                    <td className="px-4 py-2.5 min-w-[180px]">
                      {l.elegivel ? (
                        <span className="inline-flex flex-col items-start gap-0.5">
                          <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-emerald-700">
                            <CheckCircle2 className="w-3.5 h-3.5" />Sem ocorrência
                          </span>
                          {l.dias_ferias > 0 && (
                            <span className="text-[11px] text-sky-700">
                              Proporcional: {l.dias_mes - l.dias_ferias} de {l.dias_mes} dias
                            </span>
                          )}
                          <button
                            onClick={() => { setErro(''); setOk(''); setMarcando({ linha: l, motivo: '' }) }}
                            title="Tirar o prêmio desta pessoa neste mês, com o motivo"
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-gray-500 hover:text-red-600 hover:underline"
                          >
                            <Ban className="w-3 h-3" />Marcar sem direito
                          </button>
                        </span>
                      ) : (
                        <span className="inline-flex flex-col items-start gap-1">
                          {(() => {
                            const motivosRegra = [l.sem_data_admissao ? 'Sem data de admissão' : null,
                              l.afastado_mes ? 'Afastado o mês inteiro' : null,
                              l.em_experiencia ? 'Em experiência' : null,
                              l.faltas > 0 ? `${l.faltas} falta${l.faltas !== 1 ? 's' : ''}` : null,
                              l.advertencias > 0 ? `${l.advertencias} advertência${l.advertencias !== 1 ? 's' : ''}` : null,
                            ].filter(Boolean).join(' · ')
                            return motivosRegra ? (
                              <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-red-600">
                                <Ban className="w-3.5 h-3.5" />{motivosRegra}
                              </span>
                            ) : null
                          })()}
                          {l.sem_direito && (
                            <span className="block rounded-md border border-red-200 bg-white px-2 py-1 max-w-[280px]">
                              <span className="flex items-center gap-1 text-[12px] font-semibold text-red-600">
                                <Ban className="w-3.5 h-3.5 shrink-0" />Sem direito no mês
                              </span>
                              <span className="block text-[11.5px] text-gray-700 whitespace-normal break-words">
                                {l.sem_direito.motivo}
                              </span>
                              <span className="block text-[10.5px] text-muted-foreground">
                                {l.sem_direito.por ? `por ${l.sem_direito.por}` : 'marcado pelo master'}
                              </span>
                              <span className="flex items-center gap-3 mt-0.5">
                                <button
                                  onClick={() => { setErro(''); setOk(''); setMarcando({ linha: l, motivo: l.sem_direito?.motivo ?? '' }) }}
                                  className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                                >
                                  <Pencil className="w-3 h-3" />Motivo
                                </button>
                                <button
                                  onClick={() => desfazerSemDireito(l)}
                                  disabled={desfazendo === l.candidate_id}
                                  title="Tirar a marcação: a pessoa volta a seguir as regras do mês"
                                  className="inline-flex items-center gap-1 text-[11px] font-medium text-gray-600 hover:text-gray-900 hover:underline disabled:opacity-50"
                                >
                                  {desfazendo === l.candidate_id
                                    ? <Loader2 className="w-3 h-3 animate-spin" />
                                    : <Undo2 className="w-3 h-3" />}
                                  Desfazer
                                </button>
                              </span>
                            </span>
                          )}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      {l.elegivel ? (
                        <div className="relative w-28">
                          <span className="absolute left-2 top-1/2 -translate-y-1/2 text-[11px] text-gray-400">R$</span>
                          <input
                            value={ajustes[l.candidate_id] ?? ''}
                            onChange={e => setAjustes(a => ({ ...a, [l.candidate_id]: e.target.value.replace(/[^\d,.]/g, '') }))}
                            placeholder={padraoNum ? proporcionalDe(l).toFixed(2).replace('.', ',') : '0,00'}
                            inputMode="decimal"
                            className="h-8 w-full border border-gray-300 rounded-md pl-7 pr-2 text-[13px] bg-white"
                          />
                        </div>
                      ) : (
                        <span className="text-[12px] text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <Link href={`/admin/candidatos/${l.candidate_id}?tab=documentos`}
                        className="inline-flex items-center gap-1 text-[12px] font-medium text-primary hover:underline">
                        Ficha<ExternalLink className="w-3 h-3" />
                      </Link>
                    </td>
                  </tr>
                )
              })}
              {filtradas.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-10 text-center text-muted-foreground">Nenhum colaborador encontrado.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ── Confirmação de aprovação ── */}
      {confirmando && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4" onClick={() => !salvando && setConfirmando(false)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-2.5 px-5 py-4 border-b">
              <div className="w-9 h-9 rounded-full bg-emerald-50 flex items-center justify-center shrink-0"><Check className="w-4 h-4 text-emerald-600" /></div>
              <h2 className="text-base font-semibold">Aprovar {rotuloMes(competencia)}</h2>
            </div>
            <div className="px-5 py-4 text-sm text-gray-600 space-y-1.5">
              <p><strong>{comValor}</strong> colaboradores{nomeEmpresa ? ` de ${nomeEmpresa}` : ''} vão receber.</p>
              <p>Total: <strong className="text-gray-900">{brl(totalPagar)}</strong>.</p>
              {comValor < elegiveis.length && (
                <p className="text-[12px] text-amber-700">
                  {elegiveis.length - comValor} sem valor preenchido ficam de fora.
                </p>
              )}
              {marcadosNoEscopo.length > 0 && (
                <div className="text-[12px] text-red-700 rounded-md bg-red-50 border border-red-100 px-2.5 py-1.5">
                  <p className="font-semibold">
                    {marcadosNoEscopo.length} marcado{marcadosNoEscopo.length !== 1 ? 's' : ''} sem direito ficam de fora:
                  </p>
                  <ul className="mt-0.5 space-y-0.5">
                    {marcadosNoEscopo.map(l => (
                      <li key={l.candidate_id} className="break-words">
                        {formatName(l.nome)} — {l.sem_direito?.motivo}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <p className="text-[12px] text-gray-500">
                Fica registrado com seu usuário e a data.
                {nomeEmpresa
                  ? ` Reaprovar substitui apenas o fechamento de ${nomeEmpresa} neste mês; as outras empresas ficam intactas.`
                  : ' Reaprovar substitui o fechamento inteiro deste mês.'}
              </p>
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

      {/* ── Marcar sem direito no mês (só master: a tela inteira é do master) ── */}
      {marcando && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
          onClick={() => !excluindo && setMarcando(null)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-2.5 px-5 py-4 border-b">
              <div className="w-9 h-9 rounded-full bg-red-50 flex items-center justify-center shrink-0">
                <Ban className="w-4 h-4 text-red-600" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-gray-900 truncate">Sem direito ao prêmio</h2>
                <p className="text-[11px] text-muted-foreground truncate">
                  {formatName(marcando.linha.nome)} · {maiuscula(rotuloMes(competencia))}
                </p>
              </div>
            </div>
            <div className="px-5 py-4 space-y-1.5">
              <label htmlFor="motivo-sem-direito" className="text-[11px] font-medium text-gray-600">
                Motivo <span className="text-red-600">*</span>
              </label>
              <textarea
                id="motivo-sem-direito"
                value={marcando.motivo} autoFocus rows={3} maxLength={500}
                onChange={e => setMarcando(m => m && ({ ...m, motivo: e.target.value }))}
                placeholder="Ex.: atrasos recorrentes no mês"
                className="w-full border border-gray-300 rounded-md px-2.5 py-2 text-sm bg-white resize-y"
              />
              <p className="text-[11px] text-muted-foreground">
                Vale só para {rotuloMes(competencia)}: a pessoa sai de quem vai receber e fica de fora ao aprovar.
              </p>
              {aprovadoPorCand.has(marcando.linha.candidate_id) && (
                <p className="text-[11.5px] text-amber-700">
                  Ela já está no fechamento aprovado deste mês ({brl(aprovadoPorCand.get(marcando.linha.candidate_id) ?? 0)}).
                  Reaprove o mês para tirá-la do pagamento.
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-2xl">
              <Button variant="outline" onClick={() => setMarcando(null)} disabled={excluindo}>Cancelar</Button>
              <Button variant="destructive" onClick={marcarSemDireito}
                disabled={excluindo || marcando.motivo.trim().length < 3} className="gap-1.5">
                {excluindo ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Ban className="w-3.5 h-3.5" />}Marcar sem direito
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Exportar: período, empresa e formato ── */}
      {menuExportar && (
        <ModalExportar
          competenciaAtual={competencia}
          competenciasAprovadas={competenciasAprovadas}
          empresas={empresas}
          empresaInicial={empresaFiltro}
          onExportar={exportar}
          onClose={() => setMenuExportar(false)}
        />
      )}

      {/* ── Editar o valor de um período já aprovado ── */}
      {editandoPremio && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
          onClick={() => !excluindo && setEditandoPremio(null)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-2.5 px-5 py-4 border-b">
              <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                <Pencil className="w-4 h-4 text-primary" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-gray-900 truncate">{formatName(editandoPremio.linha.nome)}</h2>
                <p className="text-[11px] text-muted-foreground">
                  {maiuscula(rotuloMes(editandoPremio.pagamento.competencia))}
                </p>
              </div>
            </div>
            <div className="px-5 py-4 space-y-1">
              <label className="text-[11px] font-medium text-gray-600">Valor do prêmio</label>
              <div className="relative">
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-400">R$</span>
                <input
                  value={editandoPremio.valor} inputMode="decimal" autoFocus
                  onChange={e => setEditandoPremio(p => p && ({ ...p, valor: e.target.value.replace(/[^\d,.]/g, '') }))}
                  className="h-9 w-full border border-gray-300 rounded-md pl-9 pr-2.5 text-sm bg-white"
                />
              </div>
              <p className="text-[11px] text-muted-foreground pt-1">
                Altera o fechamento já aprovado deste mês e recalcula o total.
              </p>
            </div>
            <div className="flex justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-2xl">
              <Button variant="outline" onClick={() => setEditandoPremio(null)} disabled={excluindo}>Cancelar</Button>
              <Button onClick={salvarValorPremio} disabled={excluindo} className="gap-1.5">
                {excluindo ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}Salvar
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Remover prêmio de um período ── */}
      {removendo && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
          onClick={() => !excluindo && setRemovendo(null)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-2.5 px-5 py-4 border-b">
              <div className="w-9 h-9 rounded-full bg-red-50 flex items-center justify-center shrink-0">
                <Trash2 className="w-4 h-4 text-red-600" />
              </div>
              <h2 className="text-base font-semibold text-gray-900">Remover prêmio</h2>
            </div>
            <div className="px-5 py-4 text-sm text-gray-600">
              Remover o prêmio de <strong>{formatName(removendo.linha.nome)}</strong> referente a{' '}
              <strong>{rotuloMes(removendo.pagamento.competencia)}</strong> ({brl(removendo.pagamento.valor)})?
              <span className="block mt-1 text-gray-500">
                Sai do fechamento do mês e o total é recalculado. Se ninguém mais restar no mês, o fechamento é desfeito.
              </span>
            </div>
            <div className="flex justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-2xl">
              <Button variant="outline" onClick={() => setRemovendo(null)} disabled={excluindo}>Cancelar</Button>
              <Button variant="destructive" onClick={removerPremio} disabled={excluindo} className="gap-1.5">
                {excluindo ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}Remover
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Modal: exportar (período + empresa + formato) ────────────────────────────

function ModalExportar({
  competenciaAtual, competenciasAprovadas, empresas, empresaInicial, onExportar, onClose,
}: {
  competenciaAtual: string
  competenciasAprovadas: string[]
  empresas: EmpresaOpcao[]
  empresaInicial: string
  onExportar: (periodo: string, empresaId: string, formato: 'xlsx' | 'pdf' | 'csv') => Promise<void>
  onClose: () => void
}) {
  // O mês em tela sempre aparece, mesmo que ainda não tenha sido aprovado.
  const periodos = Array.from(new Set([competenciaAtual, ...competenciasAprovadas])).sort().reverse()
  const [periodo, setPeriodo] = useState(competenciaAtual)
  const [empresa, setEmpresa] = useState(empresaInicial)
  const [formato, setFormato] = useState<'xlsx' | 'pdf' | 'csv'>('csv')
  const [gerando, setGerando] = useState(false)

  async function confirmar() {
    setGerando(true)
    try { await onExportar(periodo, empresa, formato) } finally { setGerando(false) }
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
      onClick={() => !gerando && onClose()}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b">
          <h2 className="text-base font-semibold flex items-center gap-2">
            <Download className="w-4 h-4 text-primary" />Exportar Prêmio Caju
          </h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X className="w-4 h-4" /></button>
        </div>

        <div className="px-5 py-4 space-y-3">
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-gray-600">Período</label>
            <select value={periodo} onChange={e => setPeriodo(e.target.value)} className={INPUT}>
              {periodos.map(p => (
                <option key={p} value={p}>
                  {maiuscula(rotuloMes(p))}
                  {competenciasAprovadas.includes(p) ? '' : ' — ainda não aprovado'}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-medium text-gray-600">Empresa</label>
            <select value={empresa} onChange={e => setEmpresa(e.target.value)} className={INPUT}>
              <option value="">Todas as empresas</option>
              {empresas.map(e => <option key={e.id} value={e.id}>{e.nome}</option>)}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-medium text-gray-600">Formato</label>
            <button onClick={() => setFormato('csv')}
              className={`w-full flex items-center gap-2 rounded-lg border px-3 py-2.5 text-[13px] font-medium transition-colors ${
                formato === 'csv' ? 'border-primary bg-primary/5 text-primary' : 'border-gray-300 text-gray-600 hover:bg-gray-50'
              }`}>
              <FileCode className="w-4 h-4 text-amber-600 shrink-0" />
              <span className="flex-1 text-left">
                CSV — pedido de premiação
                <span className="block text-[10px] font-normal text-muted-foreground">CPF e saldo, pronto para importar</span>
              </span>
            </button>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button onClick={() => setFormato('xlsx')}
                className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 text-[13px] font-medium transition-colors ${
                  formato === 'xlsx' ? 'border-primary bg-primary/5 text-primary' : 'border-gray-300 text-gray-600 hover:bg-gray-50'
                }`}>
                <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" />Excel
              </button>
              <button onClick={() => setFormato('pdf')}
                className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 text-[13px] font-medium transition-colors ${
                  formato === 'pdf' ? 'border-primary bg-primary/5 text-primary' : 'border-gray-300 text-gray-600 hover:bg-gray-50'
                }`}>
                <FileText className="w-4 h-4 text-red-600 shrink-0" />PDF
              </button>
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-2xl">
          <Button variant="outline" onClick={onClose} disabled={gerando}>Cancelar</Button>
          <Button onClick={confirmar} disabled={gerando} className="gap-1.5">
            {gerando ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}Exportar
          </Button>
        </div>
      </div>
    </div>
  )
}

function Cartao({ titulo, valor, cor, pequeno, nota }: {
  titulo: string; valor: string; cor: string; pequeno?: boolean
  /** Uma linha curta embaixo do número, dizendo de onde ele veio. */
  nota?: string
}) {
  return (
    <div className="rounded-xl border bg-white p-3.5 shadow-sm">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground font-semibold">{titulo}</p>
      <p className={`${pequeno ? 'text-sm font-semibold' : 'text-2xl font-bold'} ${cor} mt-0.5 truncate`}>{valor}</p>
      {nota && <p className="text-[11px] text-muted-foreground mt-0.5 truncate">{nota}</p>}
    </div>
  )
}
