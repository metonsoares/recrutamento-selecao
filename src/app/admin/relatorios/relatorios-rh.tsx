'use client'
import { Fragment, useEffect, useRef, useState } from 'react'
import {
  Wallet, FileClock, Cake, Search, Download, Palmtree, ShieldAlert,
  ChevronDown, ChevronRight, FileText, FileDown, FolderArchive, Loader2,
  CalendarDays, ChevronsDownUp, ChevronsUpDown, CalendarX, Stethoscope,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { formatName, contemBusca } from '@/lib/helpers'
import { gerarXlsx, baixarArquivo } from '@/lib/xlsx'
import { abrirArquivoAssinado } from '@/lib/abrir-arquivo'
import {
  FeriasRegistro, StatusFerias, situacaoFerias,
  hoje, paraData, formatarData, somarDias, diasEntre,
} from '@/lib/ferias'
import { diaDaSemana } from '@/lib/feriados'
import { contarFaltas, datasDaFalta, fimDaFalta, diaCurto, type AprovacoesFaltas } from '@/lib/faltas-aprovadas'

// ─── Tipos ────────────────────────────────────────────────────────────────────

export interface ColaboradorRelatorio {
  candidate_id: string
  nome: string
  cargo: string | null
  empresa_id: string | null
  empresa: string | null
  /** como veio da ficha: "1.892,34" */
  salario: string | null
  admissao: string | null            // yyyy-mm-dd
  contrato_experiencia: string | null // "45 + 45 dias" | "Sem experiência"
  nascimento: string | null          // yyyy-mm-dd
  vinculo: 'contratado' | 'intermitente'
  /** Só a aba Folhas de ponto recebe desligados. */
  desligado?: boolean
}

export interface EmpresaOpcao { id: string; nome: string }

export type { FeriasRegistro }

/** Uma linha de `warnings`: a advertência e o documento dela. */
export interface AdvertenciaRegistro {
  id: string
  candidate_id: string
  data: string | null   // yyyy-mm-dd
  motivo: string
  file_url: string | null
  file_path: string | null
  file_name: string | null
}

/** Uma folha de ponto anexada na ficha (`employee_files`, kind folha_ponto). */
export interface FolhaPontoRegistro {
  id: string
  candidate_id: string
  referencia: string | null   // "11/2026", "01/2026 a 04/2026"…
  file_url: string | null
  file_path: string | null
  file_name: string | null
  criado_em: string
}

/** Uma linha de `absences`: falta não justificada ou afastamento. */
export interface FaltaRegistro {
  id: string
  candidate_id: string
  data: string | null   // yyyy-mm-dd (no afastamento, o dia em que começou)
  dias: number
  tipo: 'injustificada' | 'afastamento'
  /** Afastamento sem data de retorno: conta do início até hoje. */
  em_aberto: boolean
  observacao: string
  /** Quando foi lançada: decide se entrou na aprovação do mês. */
  criado_em: string | null
}

/** Uma linha de `medical_certificates`: o atestado e o arquivo dele. */
export interface AtestadoRegistro {
  id: string
  candidate_id: string
  data: string | null   // yyyy-mm-dd
  observacao: string
  file_url: string | null
  file_path: string | null
  file_name: string | null
}

type Aba = 'salarios' | 'experiencia' | 'aniversarios' | 'ferias' | 'advertencias' | 'ponto' | 'faltas' | 'atestados'

/** "2026-11-03" → "11/2026": o mês do registro, para o filtro de meses. */
function mesDe(data: string | null): string {
  const m = /^(\d{4})-(\d{2})/.exec(data ?? '')
  return m ? `${m[2]}/${m[1]}` : ''
}

/** Dias da falta. Afastamento em aberto conta do início até hoje (igual à ficha). */
function diasDaFalta(f: FaltaRegistro): number {
  if (!f.em_aberto) return f.dias
  if (!f.data) return 0
  return Math.max(1, diasEntre(paraData(f.data), hoje()) + 1)
}

/**
 * Os dias do registro, não só o primeiro: "05/11 a 14/11/2026". O registro
 * guarda o início e a quantidade, e mostrar só o início parecia a data em que
 * a falta foi lançada.
 */
function periodoDaFalta(f: FaltaRegistro): string {
  if (!f.data) return 'sem data'
  if (f.em_aberto) return `desde ${formatarData(f.data)}`
  if (f.dias <= 1) return formatarData(f.data)
  return `${diaCurto(f.data)} a ${formatarData(fimDaFalta(f.data, f.dias))}`
}

/** Último dia em que a pessoa faltou, entre os registros dados. */
function ultimaFalta(itens: FaltaRegistro[]): string | null {
  let ultima: string | null = null
  for (const f of itens) {
    if (!f.data) continue
    const fim = f.em_aberto ? f.data : fimDaFalta(f.data, f.dias)
    if (!ultima || fim > ultima) ultima = fim
  }
  return ultima
}

const ROTULO_FALTA: Record<FaltaRegistro['tipo'], { texto: string; classe: string }> = {
  injustificada: { texto: 'Falta não justificada', classe: 'bg-amber-100 text-amber-800 border-amber-200' },
  afastamento:   { texto: 'Afastamento',           classe: 'bg-blue-100 text-blue-700 border-blue-200' },
}

/**
 * Competência → AAAAMM para ordenar (mais recente primeiro). Período
 * ("01/2026 a 04/2026") vale pelo último mês. Texto fora do padrão vai pro fim.
 */
function chaveCompetencia(ref: string | null): number {
  const meses = [...(ref ?? '').matchAll(/(\d{1,2})[/\-.](\d{4}|\d{2})(?!\d)/g)]
  const m = meses[meses.length - 1]
  if (!m) return -1
  const ano = m[2].length === 2 ? 2000 + Number(m[2]) : Number(m[2])
  return ano * 100 + Number(m[1])
}

// ─── Helpers de data e valor ──────────────────────────────────────────────────

/** "1.892,34" → 1892.34 */
function paraNumero(v: string | null): number {
  if (!v) return 0
  return Number(v.replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.')) || 0
}

function brl(n: number): string {
  return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

/**
 * Valor da ficha que é remuneração por HORA, não mensal. Salário mensal no
 * Brasil não fica abaixo de R$ 100 — valores como "R$ 8,60" são valor/hora
 * (padrão dos intermitentes).
 */
function ehPorHora(salario: string | null): boolean {
  const v = paraNumero(salario)
  return v > 0 && v < 100
}

function tempoDeCasa(admissao: string | null): string {
  if (!admissao) return '—'
  const ini = paraData(admissao)
  const hj = hoje()
  let meses = (hj.getFullYear() - ini.getFullYear()) * 12 + (hj.getMonth() - ini.getMonth())
  if (hj.getDate() < ini.getDate()) meses--
  if (meses < 0) return '—'
  const anos = Math.floor(meses / 12)
  const m = meses % 12
  const partes: string[] = []
  if (anos > 0) partes.push(`${anos} ano${anos !== 1 ? 's' : ''}`)
  if (m > 0) partes.push(`${m} ${m !== 1 ? 'meses' : 'mês'}`)
  return partes.length ? partes.join(' e ') : 'menos de 1 mês'
}

/** Dias até o próximo aniversário (0 = hoje). */
function diasAteAniversario(nascimento: string): number {
  const hj = hoje()
  const [, m, d] = nascimento.split('-').map(Number)
  let prox = new Date(hj.getFullYear(), m - 1, d)
  if (prox < hj) prox = new Date(hj.getFullYear() + 1, m - 1, d)
  return diasEntre(hj, prox)
}

/** Idade que a pessoa completa no PRÓXIMO aniversário. */
function idadeQueFaz(nascimento: string): number {
  const [ano, m, d] = nascimento.split('-').map(Number)
  const hj = hoje()
  const esteAno = new Date(hj.getFullYear(), m - 1, d)
  const anoDoProximo = esteAno < hj ? hj.getFullYear() + 1 : hj.getFullYear()
  return anoDoProximo - ano
}

/** Soma os dias do contrato: "45 + 45 dias" → 90; "Sem experiência" → 0. */
function diasExperiencia(contrato: string | null): number {
  return (contrato?.match(/\d+/g) ?? []).reduce((s, n) => s + Number(n), 0)
}


// Regra de férias (períodos aquisitivo/concessivo): src/lib/ferias.ts

const ROTULO_FERIAS: Record<StatusFerias, { texto: string; classe: string }> = {
  vencida:      { texto: 'Vencidas',            classe: 'bg-red-100 text-red-700 border-red-200' },
  agendar:      { texto: 'Precisa agendar',     classe: 'bg-amber-100 text-amber-800 border-amber-200' },
  agendada:     { texto: 'Agendada',            classe: 'bg-emerald-100 text-emerald-700 border-emerald-200' },
  aguardando:   { texto: 'Ainda não pode',      classe: 'bg-gray-100 text-gray-600 border-gray-200' },
  sem_admissao: { texto: 'Sem admissão',        classe: 'bg-gray-100 text-gray-500 border-gray-200' },
}

// ─── Componente ───────────────────────────────────────────────────────────────

export function RelatoriosRh({
  colaboradores, empresas, ferias, advertencias, folhasPonto, desligados, faltas, atestados, aprovacoesFaltas,
  aprovacoesIndisponiveis = false,
}: {
  colaboradores: ColaboradorRelatorio[]
  empresas: EmpresaOpcao[]
  ferias: FeriasRegistro[]
  advertencias: AdvertenciaRegistro[]
  folhasPonto: FolhaPontoRegistro[]
  desligados: ColaboradorRelatorio[]
  faltas: FaltaRegistro[]
  atestados: AtestadoRegistro[]
  /** Meses com faltas aprovadas em Folha → Faltas registradas ('AAAA-MM' → quando). */
  aprovacoesFaltas: AprovacoesFaltas
  /** A leitura das aprovações falhou: a aba avisa em vez de mostrar tudo como pendente calada. */
  aprovacoesIndisponiveis?: boolean
}) {
  const [aba, setAba] = useState<Aba>('salarios')
  const [empresaFiltro, setEmpresaFiltro] = useState('')
  const [busca, setBusca] = useState('')
  const [somenteMes, setSomenteMes] = useState(true)
  const [statusFerias, setStatusFerias] = useState<StatusFerias | ''>('')
  const [abertos, setAbertos] = useState<Set<string>>(new Set())
  const [erroArquivo, setErroArquivo] = useState('')
  /** Advertências: quem está marcado para entrar no ZIP. */
  const [marcados, setMarcados] = useState<Set<string>>(new Set())
  const [zipando, setZipando] = useState(false)
  /** Folhas de ponto: seleção e linhas abertas próprias — não se misturam com Advertências. */
  const [marcadosPonto, setMarcadosPonto] = useState<Set<string>>(new Set())
  const [abertosPonto, setAbertosPonto] = useState<Set<string>>(new Set())
  /** Competências marcadas no filtro; vazio = todas. */
  const [competenciasMarcadas, setCompetenciasMarcadas] = useState<Set<string>>(new Set())
  /** Ativos × desligados: vale para as abas que mostram quem já saiu (ponto, faltas, atestados). */
  const [situacaoQuadro, setSituacaoQuadro] = useState<'' | 'ativos' | 'desligados'>('')
  /** Faltas e Atestados: meses marcados (vazio = todos) e linhas abertas, cada aba com os seus. */
  const [mesesFaltas, setMesesFaltas] = useState<Set<string>>(new Set())
  const [mesesAtestados, setMesesAtestados] = useState<Set<string>>(new Set())
  const [abertosFaltas, setAbertosFaltas] = useState<Set<string>>(new Set())
  const [abertosAtestados, setAbertosAtestados] = useState<Set<string>>(new Set())
  const [tipoFalta, setTipoFalta] = useState<'' | FaltaRegistro['tipo']>('')
  const [progressoPonto, setProgressoPonto] = useState('')

  const nomeEmpresa = empresas.find(e => e.id === empresaFiltro)?.nome
  const sufixo = nomeEmpresa ? '-' + nomeEmpresa.replace(/[^\w]+/g, '-') : ''

  const passaFiltro = (c: ColaboradorRelatorio) => {
    if (empresaFiltro && c.empresa_id !== empresaFiltro) return false
    if (!busca.trim()) return true
    return contemBusca(`${c.nome} ${c.cargo ?? ''}`, busca)
  }
  const base = colaboradores.filter(passaFiltro)

  // ── Salários ──
  // Intermitentes costumam ter VALOR/HORA na ficha (ex.: R$ 8,60). Somar isso
  // com salário mensal daria um total falso, então o total só considera os
  // valores mensais e os por hora ficam marcados.
  const salarios = [...base].sort((a, b) => paraNumero(b.salario) - paraNumero(a.salario))
  const mensais = salarios.filter(c => !ehPorHora(c.salario))
  const folhaTotal = mensais.reduce((s, c) => s + paraNumero(c.salario), 0)
  const qtdPorHora = salarios.length - mensais.length

  // ── Contratos de experiência (quem ainda está no período) ──
  const hj = hoje()
  const experiencia = base
    .map(c => {
      const dias = diasExperiencia(c.contrato_experiencia)
      if (!c.admissao || dias <= 0) return null
      const fim = somarDias(c.admissao, dias)
      if (paraData(fim) < hj) return null
      return { ...c, inicio: c.admissao, fim, restantes: diasEntre(hj, paraData(fim)) }
    })
    .filter(Boolean)
    .sort((a, b) => a!.restantes - b!.restantes) as (ColaboradorRelatorio & { inicio: string; fim: string; restantes: number })[]

  // ── Aniversariantes ──
  const mesAtual = hj.getMonth() + 1
  const aniversariantes = base
    .filter(c => c.nascimento)
    .map(c => ({
      ...c,
      dias: diasAteAniversario(c.nascimento as string),
      mes: Number((c.nascimento as string).split('-')[1]),
    }))
    .filter(c => (somenteMes ? c.mes === mesAtual : true))
    .sort((a, b) => (somenteMes
      ? Number(a.nascimento!.split('-')[2]) - Number(b.nascimento!.split('-')[2])
      : a.dias - b.dias))

  // ── Férias ──
  const feriasPorCand = new Map<string, FeriasRegistro[]>()
  for (const f of ferias) {
    const arr = feriasPorCand.get(f.candidate_id) ?? []
    arr.push(f)
    feriasPorCand.set(f.candidate_id, arr)
  }

  // Intermitente não entra: sem jornada contínua, não há período aquisitivo
  // correndo, então cobrar prazo de férias dele seria alarme falso.
  const baseFerias = base.filter(c => c.vinculo !== 'intermitente')

  const feriasLinhas = baseFerias
    .map(c => ({ ...c, situacao: situacaoFerias(c.admissao, feriasPorCand.get(c.candidate_id) ?? []) }))
    .filter(c => (statusFerias ? c.situacao.status === statusFerias : true))
    // Mais urgente primeiro: vencidas (ordem negativa), depois o prazo mais curto.
    .sort((a, b) => a.situacao.ordem - b.situacao.ordem)

  // ── Advertências ──
  // Só quem tem alguma: a lista responde "quem levou e quantas", não serve de
  // segunda lista de colaboradores.
  const advPorCand = new Map<string, AdvertenciaRegistro[]>()
  for (const a of advertencias) {
    const arr = advPorCand.get(a.candidate_id) ?? []
    arr.push(a)
    advPorCand.set(a.candidate_id, arr)
  }

  const advLinhas = base
    .map(c => ({ ...c, itens: advPorCand.get(c.candidate_id) ?? [] }))
    .filter(c => c.itens.length > 0)
    .sort((a, b) => b.itens.length - a.itens.length || a.nome.localeCompare(b.nome, 'pt-BR'))

  const totalAdvertencias = advLinhas.reduce((s, c) => s + c.itens.length, 0)

  const alternarMarcado = (id: string) => setMarcados(s => {
    const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n
  })

  const alternarLinha = (id: string) => setAbertos(s => {
    const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n
  })

  async function abrirDocumento(e: React.MouseEvent, a: AdvertenciaRegistro) {
    const erro = await abrirArquivoAssinado(e, { url: a.file_url, path: a.file_path, name: a.file_name })
    setErroArquivo(erro ?? '')
  }

  // ── Folhas de ponto ──
  // Mesma ideia das Advertências: lista quem tem folha anexada; o filtro de
  // competência recorta as folhas (e quem fica sem nenhuma sai da lista).
  // Aqui entram também os desligados — a folha de quem saiu também se baixa.
  const competenciasPonto = [...new Set(folhasPonto.map(f => f.referencia ?? ''))]
    .sort((a, b) => chaveCompetencia(b) - chaveCompetencia(a) || a.localeCompare(b))

  const pontoPorCand = new Map<string, FolhaPontoRegistro[]>()
  for (const f of folhasPonto) {
    if (competenciasMarcadas.size > 0 && !competenciasMarcadas.has(f.referencia ?? '')) continue
    const arr = pontoPorCand.get(f.candidate_id) ?? []
    arr.push(f)
    pontoPorCand.set(f.candidate_id, arr)
  }
  for (const arr of pontoPorCand.values()) {
    arr.sort((a, b) => chaveCompetencia(b.referencia) - chaveCompetencia(a.referencia)
      || b.criado_em.localeCompare(a.criado_em))
  }

  const baseComDesligados = [...base, ...desligados.filter(passaFiltro)].filter(c =>
    situacaoQuadro === 'ativos' ? !c.desligado : situacaoQuadro === 'desligados' ? !!c.desligado : true)

  const pontoLinhas = baseComDesligados
    .map(c => ({ ...c, folhas: pontoPorCand.get(c.candidate_id) ?? [] }))
    .filter(c => c.folhas.length > 0)
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))

  const totalFolhasPonto = pontoLinhas.reduce((s, c) => s + c.folhas.length, 0)
  const pontoDesligados = pontoLinhas.filter(c => c.desligado).length
  const marcadosPontoVisiveis = pontoLinhas.filter(c => marcadosPonto.has(c.candidate_id))
  const todosPontoAbertos = pontoLinhas.length > 0 && pontoLinhas.every(c => abertosPonto.has(c.candidate_id))

  const alternarMarcadoPonto = (id: string) => setMarcadosPonto(s => {
    const n = new Set(s)
    if (n.has(id)) n.delete(id); else n.add(id)
    return n
  })
  const alternarLinhaPonto = (id: string) => setAbertosPonto(s => {
    const n = new Set(s)
    if (n.has(id)) n.delete(id); else n.add(id)
    return n
  })

  async function abrirFolha(e: React.MouseEvent, f: FolhaPontoRegistro) {
    const erro = await abrirArquivoAssinado(e, { url: f.file_url, path: f.file_path, name: f.file_name })
    setErroArquivo(erro ?? '')
  }

  /**
   * ZIP das folhas de ponto dos marcados: uma pasta por pessoa, com as folhas
   * da competência filtrada (ou todas). Montado no navegador.
   */
  async function baixarZipPonto() {
    const pessoas = marcadosPontoVisiveis
    if (pessoas.length === 0) { setErroArquivo('Marque ao menos um colaborador para baixar as folhas de ponto.'); return }
    setErroArquivo('')
    setZipando(true)
    try {
      const { gerarZipFolhasPonto } = await import('@/lib/zip-folhas-ponto')
      const { blob, arquivos, falhas } = await gerarZipFolhasPonto(
        pessoas.map(c => ({
          nome: formatName(c.nome),
          folhas: c.folhas.map(f => ({ id: f.id, reference: f.referencia, file_name: f.file_name, file_path: f.file_path })),
        })),
        (feitos, total) => setProgressoPonto(`${feitos} de ${total}`),
      )
      const comp = competenciasMarcadas.size === 1
        ? '-' + [...competenciasMarcadas][0].replace(/[^\w]+/g, '-')
        : competenciasMarcadas.size > 1 ? `-${competenciasMarcadas.size}-competencias` : ''
      if (arquivos > 0) baixarArquivo(blob, `folhas-de-ponto${comp}${sufixo}.zip`)
      if (falhas.length > 0) {
        setErroArquivo(`${falhas.length} folha(s) não entraram no ZIP: ${falhas.slice(0, 3).join(' · ')}`)
      } else if (arquivos === 0) {
        setErroArquivo('Nenhuma folha de ponto para baixar nos colaboradores marcados.')
      }
    } catch (e) {
      setErroArquivo((e as Error).message || 'Não foi possível montar o ZIP.')
    } finally { setZipando(false); setProgressoPonto('') }
  }

  // ── Faltas ──
  // Quem teve falta ou afastamento no recorte (meses, tipo, situação). A
  // ordem é por dias: quem mais faltou aparece primeiro.
  const mesesComFalta = [...new Set(faltas.map(f => mesDe(f.data)))]
    .sort((a, b) => chaveCompetencia(b) - chaveCompetencia(a))

  const faltasPorCand = new Map<string, FaltaRegistro[]>()
  for (const f of faltas) {
    if (mesesFaltas.size > 0 && !mesesFaltas.has(mesDe(f.data))) continue
    if (tipoFalta && f.tipo !== tipoFalta) continue
    const arr = faltasPorCand.get(f.candidate_id) ?? []
    arr.push(f)
    faltasPorCand.set(f.candidate_id, arr)
  }

  // Falta não justificada: só conta a aprovada em Folha → Faltas registradas,
  // e cada dia uma vez (a mesma regra do quadro de férias; lá, quem foi
  // readmitido só soma o contrato atual, aqui o relatório é por período).
  // A conta é sobre TODAS as faltas da pessoa, antes do filtro de mês: senão
  // a data repetida na virada do mês contaria uma vez em cada mês filtrado.
  const injustificadasPorCand = new Map<string, FaltaRegistro[]>()
  for (const f of faltas) {
    if (f.tipo !== 'injustificada') continue
    const arr = injustificadasPorCand.get(f.candidate_id) ?? []
    arr.push(f)
    injustificadasPorCand.set(f.candidate_id, arr)
  }

  const faltasLinhas = baseComDesligados
    .map(c => {
      const itens = faltasPorCand.get(c.candidate_id) ?? []
      const situacao = contarFaltas(
        (injustificadasPorCand.get(c.candidate_id) ?? [])
          .map(f => ({ id: f.id, inicio: f.data, dias: f.dias, criadoEm: f.criado_em })),
        aprovacoesFaltas).porRegistro
      let dias = 0
      let pendentes = 0
      for (const f of itens) {
        if (f.tipo === 'afastamento') { dias += diasDaFalta(f); continue }
        const s = situacao.get(f.id)
        if (s?.aprovada) dias += s.contados
        else pendentes += s?.contados ?? 0
      }
      return { ...c, itens, situacao, dias, pendentes }
    })
    .filter(c => c.itens.length > 0)
    .sort((a, b) => b.dias - a.dias || b.pendentes - a.pendentes
      || b.itens.length - a.itens.length || a.nome.localeCompare(b.nome, 'pt-BR'))

  /** Quantos dias o registro soma no total: afastamento inteiro; falta só o que foi aprovado e não repete. */
  const diasQueContam = (c: (typeof faltasLinhas)[number], f: FaltaRegistro) =>
    f.tipo === 'afastamento' ? diasDaFalta(f) : (c.situacao.get(f.id)?.aprovada ? c.situacao.get(f.id)!.contados : 0)

  const totalFaltas = faltasLinhas.reduce((s, c) => s + c.itens.length, 0)
  const totalDiasFalta = faltasLinhas.reduce((s, c) => s + c.dias, 0)
  const totalPendentesFalta = faltasLinhas.reduce((s, c) => s + c.pendentes, 0)
  const todasFaltasAbertas = faltasLinhas.length > 0 && faltasLinhas.every(c => abertosFaltas.has(c.candidate_id))

  // ── Atestados ──
  const mesesComAtestado = [...new Set(atestados.map(a => mesDe(a.data)))]
    .sort((a, b) => chaveCompetencia(b) - chaveCompetencia(a))

  const atestadosPorCand = new Map<string, AtestadoRegistro[]>()
  for (const a of atestados) {
    if (mesesAtestados.size > 0 && !mesesAtestados.has(mesDe(a.data))) continue
    const arr = atestadosPorCand.get(a.candidate_id) ?? []
    arr.push(a)
    atestadosPorCand.set(a.candidate_id, arr)
  }

  const atestadosLinhas = baseComDesligados
    .map(c => ({ ...c, itens: atestadosPorCand.get(c.candidate_id) ?? [] }))
    .filter(c => c.itens.length > 0)
    .sort((a, b) => b.itens.length - a.itens.length || a.nome.localeCompare(b.nome, 'pt-BR'))

  const totalAtestados = atestadosLinhas.reduce((s, c) => s + c.itens.length, 0)
  const todosAtestadosAbertos = atestadosLinhas.length > 0 && atestadosLinhas.every(c => abertosAtestados.has(c.candidate_id))

  const alternarEm = (mudar: React.Dispatch<React.SetStateAction<Set<string>>>, id: string) => mudar(s => {
    const n = new Set(s)
    if (n.has(id)) n.delete(id); else n.add(id)
    return n
  })

  async function abrirAtestado(e: React.MouseEvent, a: AtestadoRegistro) {
    const erro = await abrirArquivoAssinado(e, { url: a.file_url, path: a.file_path, name: a.file_name })
    setErroArquivo(erro ?? '')
  }

  const contagemFerias = baseFerias.reduce((acc, c) => {
    const st = situacaoFerias(c.admissao, feriasPorCand.get(c.candidate_id) ?? []).status
    acc[st] = (acc[st] ?? 0) + 1
    return acc
  }, {} as Record<StatusFerias, number>)

  /**
   * ZIP das advertências dos marcados: uma pasta por pessoa. O arquivo é
   * montado no navegador (ver `zip-advertencias.ts`).
   */
  async function baixarZip() {
    const pessoas = advLinhas.filter(c => marcados.has(c.candidate_id))
    if (pessoas.length === 0) { setErroArquivo('Marque ao menos um colaborador para baixar as advertências.'); return }
    setErroArquivo('')
    setZipando(true)
    try {
      const { gerarZipAdvertencias } = await import('@/lib/zip-advertencias')
      const { blob, arquivos, falhas } = await gerarZipAdvertencias(
        pessoas.map(c => ({ nome: formatName(c.nome), empresa: c.empresa, cargo: c.cargo, itens: c.itens })),
      )
      if (arquivos > 0) baixarArquivo(blob, `advertencias${sufixo}.zip`)
      // Avisar o que ficou de fora vale mais do que um ZIP completo pela metade.
      if (falhas.length > 0) {
        setErroArquivo(`${falhas.length} documento(s) não entraram no ZIP: ${falhas.slice(0, 3).join(' · ')}`)
      } else if (arquivos === 0) {
        setErroArquivo('Nenhum documento para baixar nos colaboradores marcados.')
      }
    } catch (e) {
      setErroArquivo((e as Error).message || 'Não foi possível montar o ZIP.')
    } finally { setZipando(false) }
  }

  async function exportar() {
    if (aba === 'faltas') {
      // Uma linha por registro: no Excel dá para somar por mês, tipo ou empresa.
      const linhas = faltasLinhas.flatMap(c => c.itens.map(f => [
        formatName(c.nome), c.empresa ?? '—', c.cargo ?? '—', c.desligado ? 'Desligado' : 'Ativo',
        periodoDaFalta(f), ROTULO_FALTA[f.tipo].texto, diasDaFalta(f),
        diasQueContam(c, f),
        f.tipo === 'afastamento' ? '—' : c.situacao.get(f.id)?.aprovada ? 'Aprovada' : 'Aguardando aprovação',
        // Cada dia de falta, por extenso: é o que se confere contra o ponto.
        f.tipo === 'injustificada' ? datasDaFalta(f.data, f.dias).map(d => formatarData(d)).join(', ') : '',
        f.em_aberto ? `Em aberto. ${f.observacao}`.trim() : f.observacao,
      ]))
      return baixarArquivo(
        await gerarXlsx([
          ['Nome', 'Empresa', 'Cargo', 'Situação', 'Período', 'Tipo', 'Dias', 'Dias que contam', 'Aprovação', 'Dias da falta', 'Observação'],
          ...linhas,
          ['TOTAL', '', '', '', '', '', '', totalDiasFalta, '', '', ''],
        ], 'Faltas'),
        `relatorio-faltas${sufixo}.xlsx`,
      )
    }
    if (aba === 'atestados') {
      const linhas = atestadosLinhas.flatMap(c => c.itens.map(a => [
        formatName(c.nome), c.empresa ?? '—', c.cargo ?? '—', c.desligado ? 'Desligado' : 'Ativo',
        c.itens.length, a.data ? formatarData(a.data) : '—', a.observacao, a.file_name ?? '',
      ]))
      return baixarArquivo(
        await gerarXlsx([
          ['Nome', 'Empresa', 'Cargo', 'Situação', 'Total de atestados', 'Data', 'Observação', 'Arquivo'],
          ...linhas,
        ], 'Atestados'),
        `relatorio-atestados${sufixo}.xlsx`,
      )
    }
    if (aba === 'ponto') {
      // Uma linha por folha: no Excel dá para ver quem tem qual competência.
      const linhas = pontoLinhas.flatMap(c => c.folhas.map(f => [
        formatName(c.nome), c.empresa ?? '—', c.cargo ?? '—', f.referencia ?? '—', f.file_name ?? '',
      ]))
      return baixarArquivo(
        await gerarXlsx([['Nome', 'Empresa', 'Cargo', 'Competência', 'Arquivo'], ...linhas], 'Folhas de ponto'),
        `folhas-de-ponto${sufixo}.xlsx`,
      )
    }
    if (aba === 'advertencias') {
      // Uma linha por advertência: no Excel o que se filtra é a ocorrência,
      // não a pessoa.
      const linhas = advLinhas.flatMap(c => c.itens.map(a => [
        formatName(c.nome), c.empresa ?? '—', c.cargo ?? '—', c.itens.length,
        a.data ? formatarData(a.data) : '—', a.motivo, a.file_name ?? '',
      ]))
      return baixarArquivo(
        await gerarXlsx([
          ['Nome', 'Empresa', 'Cargo', 'Total de advertências', 'Data', 'Motivo', 'Documento'],
          ...linhas,
        ], 'Advertências'),
        `relatorio-advertencias${sufixo}.xlsx`,
      )
    }
    if (aba === 'ferias') {
      const linhas = feriasLinhas.map(c => [
        formatName(c.nome), c.empresa ?? '—', c.cargo ?? '—',
        c.situacao.prazo, ROTULO_FERIAS[c.situacao.status].texto,
        c.situacao.inicioLimite ? formatarData(c.situacao.inicioLimite) : '',
        c.situacao.pagarAte ? formatarData(c.situacao.pagarAte) : '',
        c.situacao.avisoInicio ?? '',
      ])
      return baixarArquivo(
        await gerarXlsx([[
          'Nome', 'Empresa', 'Cargo', 'Quanto tempo para tirar férias', 'Status',
          'Começar até', 'Pagar até', 'Alerta de início',
        ], ...linhas], 'Férias'),
        `ferias${sufixo}.xlsx`,
      )
    }
    if (aba === 'salarios') {
      const linhas = salarios.map(c => [
        formatName(c.nome), c.empresa ?? '—', c.cargo ?? '—', tempoDeCasa(c.admissao),
        paraNumero(c.salario), ehPorHora(c.salario) ? 'Por hora' : 'Mensal',
      ])
      baixarArquivo(
        await gerarXlsx([
          ['Nome', 'Empresa', 'Cargo', 'Tempo de casa', 'Salário', 'Tipo'],
          ...linhas,
          ['TOTAL MENSAL', '', '', '', folhaTotal, ''],
        ], 'Salários'),
        `relatorio-salarios${sufixo}.xlsx`,
      )
    } else if (aba === 'experiencia') {
      const linhas = experiencia.map(c => [
        formatName(c.nome), c.empresa ?? '—', c.cargo ?? '—',
        formatarData(c.inicio), formatarData(c.fim), c.restantes, c.contrato_experiencia ?? '',
      ])
      baixarArquivo(
        await gerarXlsx([['Nome', 'Empresa', 'Cargo', 'Início', 'Término', 'Dias restantes', 'Contrato'], ...linhas], 'Experiência'),
        `relatorio-experiencia${sufixo}.xlsx`,
      )
    } else {
      const linhas = aniversariantes.map(c => [
        formatName(c.nome), c.empresa ?? '—', formatarData(c.nascimento as string), c.dias,
      ])
      baixarArquivo(
        await gerarXlsx([['Nome', 'Empresa', 'Aniversário', 'Dias para o aniversário'], ...linhas], 'Aniversariantes'),
        `relatorio-aniversariantes${sufixo}.xlsx`,
      )
    }
  }

  /** "1 colaborador" / "3 colaboradores" — o relatório fala com gente. */
  const plural = (n: number, singular: string, pluralForma: string) =>
    `${n} ${n === 1 ? singular : pluralForma}`

  /** " · 2 desligados incluídos" — avisa quando a lista traz quem já saiu. */
  const incluiDesligados = (linhas: { desligado?: boolean }[]) => {
    const n = linhas.filter(c => c.desligado).length
    return n > 0 ? ` · ${plural(n, 'desligado', 'desligados')} incluído${n !== 1 ? 's' : ''}` : ''
  }

  /**
   * Quantos aparecem na aba aberta. Nem toda aba lista todo mundo: Advertências
   * só mostra quem levou alguma, Aniversariantes só quem faz no mês, e por aí.
   */
  const recorteDaAba: Record<Aba, string | null> = {
    salarios: null,
    experiencia: plural(experiencia.length, 'em contrato de experiência', 'em contrato de experiência'),
    aniversarios: somenteMes
      ? plural(aniversariantes.length, 'aniversariante no mês', 'aniversariantes no mês')
      : plural(aniversariantes.length, 'aniversariante', 'aniversariantes'),
    ferias: feriasLinhas.length === baseFerias.length
      ? null
      : plural(feriasLinhas.length, 'na situação escolhida', 'na situação escolhida'),
    advertencias: `${plural(advLinhas.length, 'com advertência', 'com advertência')} (${plural(totalAdvertencias, 'advertência', 'advertências')})`,
    ponto: `${plural(pontoLinhas.length, 'com folha de ponto', 'com folha de ponto')} (${plural(totalFolhasPonto, 'folha', 'folhas')})`
      + (pontoDesligados > 0 ? ` · ${plural(pontoDesligados, 'desligado', 'desligados')} incluído${pontoDesligados !== 1 ? 's' : ''}` : ''),
    faltas: `${plural(faltasLinhas.length, 'com falta', 'com falta')} (${plural(totalFaltas, 'registro', 'registros')}, ${plural(totalDiasFalta, 'dia', 'dias')}${totalPendentesFalta > 0 ? ` + ${totalPendentesFalta} a aprovar` : ''})`
      + incluiDesligados(faltasLinhas),
    atestados: `${plural(atestadosLinhas.length, 'com atestado', 'com atestado')} (${plural(totalAtestados, 'atestado', 'atestados')})`
      + incluiDesligados(atestadosLinhas),
  }

  const ABAS: { id: Aba; label: string; icone: React.ElementType; qtd: number }[] = [
    { id: 'salarios', label: 'Salários', icone: Wallet, qtd: salarios.length },
    { id: 'experiencia', label: 'Contratos de experiência', icone: FileClock, qtd: experiencia.length },
    { id: 'aniversarios', label: 'Aniversariantes', icone: Cake, qtd: aniversariantes.length },
    { id: 'ferias', label: 'Férias', icone: Palmtree, qtd: feriasLinhas.length },
    { id: 'advertencias', label: 'Advertências', icone: ShieldAlert, qtd: advLinhas.length },
    { id: 'ponto', label: 'Folhas de ponto', icone: CalendarDays, qtd: pontoLinhas.length },
    { id: 'faltas', label: 'Faltas', icone: CalendarX, qtd: faltasLinhas.length },
    { id: 'atestados', label: 'Atestados', icone: Stethoscope, qtd: atestadosLinhas.length },
  ]

  const seletorSituacao = (
    <select value={situacaoQuadro} onChange={e => setSituacaoQuadro(e.target.value as '' | 'ativos' | 'desligados')}
      aria-label="Situação"
      className="h-9 border border-gray-300 rounded-md px-2.5 text-sm bg-white min-w-[150px]">
      <option value="">Ativos e desligados</option>
      <option value="ativos">Só ativos</option>
      <option value="desligados">Só desligados</option>
    </select>
  )

  return (
    <div className="rounded-2xl border bg-white shadow-sm overflow-hidden">
      {/* Abas */}
      <div className="flex gap-1 p-2 border-b overflow-x-auto">
        {ABAS.map(a => {
          const Icone = a.icone
          return (
            <button key={a.id} onClick={() => setAba(a.id)}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-[13px] font-semibold whitespace-nowrap transition-colors ${
                aba === a.id ? 'bg-primary text-primary-foreground' : 'text-gray-600 hover:bg-gray-100'
              }`}>
              <Icone className="w-3.5 h-3.5" />{a.label}
              <span className={`text-[10px] ${aba === a.id ? 'text-primary-foreground/70' : 'text-gray-400'}`}>{a.qtd}</span>
            </button>
          )
        })}
      </div>

      {/* Filtros */}
      <div className="flex flex-wrap gap-2 p-3 border-b bg-gray-50/60">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input value={busca} onChange={e => setBusca(e.target.value)} placeholder="Buscar por nome ou cargo…"
            className="h-9 w-full border border-gray-300 rounded-md pl-8 pr-2.5 text-sm bg-white" />
        </div>
        <select value={empresaFiltro} onChange={e => setEmpresaFiltro(e.target.value)}
          className="h-9 border border-gray-300 rounded-md px-2.5 text-sm bg-white min-w-[180px]">
          <option value="">Todas as empresas</option>
          {empresas.map(e => <option key={e.id} value={e.id}>{e.nome}</option>)}
        </select>
        {aba === 'ferias' && (
          <select value={statusFerias} onChange={e => setStatusFerias(e.target.value as StatusFerias | '')}
            className="h-9 border border-gray-300 rounded-md px-2.5 text-sm bg-white min-w-[170px]">
            <option value="">Todas as situações</option>
            <option value="vencida">Vencidas ({contagemFerias.vencida ?? 0})</option>
            <option value="agendar">Precisa agendar ({contagemFerias.agendar ?? 0})</option>
            <option value="agendada">Agendadas ({contagemFerias.agendada ?? 0})</option>
            <option value="aguardando">Ainda não pode ({contagemFerias.aguardando ?? 0})</option>
            <option value="sem_admissao">Sem admissão ({contagemFerias.sem_admissao ?? 0})</option>
          </select>
        )}
        {aba === 'aniversarios' && (
          <button onClick={() => setSomenteMes(s => !s)}
            className={`h-9 px-3 rounded-md text-[12.5px] font-semibold border transition-colors ${
              somenteMes ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-white text-gray-600 border-gray-300'
            }`}>
            {somenteMes ? 'Aniversariantes do mês' : 'Todos, por proximidade'}
          </button>
        )}
        {aba === 'advertencias' && (
          <Button variant="outline" onClick={baixarZip} disabled={zipando}
            title="Baixa as advertências dos marcados, uma pasta por colaborador"
            className="gap-1.5 shrink-0">
            {zipando
              ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
              : <FolderArchive className="w-3.5 h-3.5" />}
            Baixar ZIP{marcados.size > 0 ? ` (${marcados.size})` : ''}
          </Button>
        )}
        {aba === 'ponto' && (
          <>
            <SeletorCompetencias opcoes={competenciasPonto} marcadas={competenciasMarcadas}
              aoMudar={setCompetenciasMarcadas} />
            {seletorSituacao}
            <Button variant="outline" className="gap-1.5 shrink-0"
              onClick={() => setAbertosPonto(todosPontoAbertos ? new Set() : new Set(pontoLinhas.map(c => c.candidate_id)))}>
              {todosPontoAbertos
                ? <><ChevronsDownUp className="w-3.5 h-3.5" />Recolher</>
                : <><ChevronsUpDown className="w-3.5 h-3.5" />Expandir</>}
            </Button>
            <Button variant="outline" onClick={baixarZipPonto} disabled={zipando}
              title="Baixa as folhas de ponto dos marcados, uma pasta por colaborador"
              className="gap-1.5 shrink-0">
              {zipando
                ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                : <FolderArchive className="w-3.5 h-3.5" />}
              {zipando && progressoPonto
                ? `Baixando ${progressoPonto}…`
                : `Baixar ZIP${marcadosPontoVisiveis.length > 0 ? ` (${marcadosPontoVisiveis.length})` : ''}`}
            </Button>
          </>
        )}
        {aba === 'faltas' && (
          <>
            {aprovacoesIndisponiveis && (
              <p className="w-full text-[12px] text-red-700">
                Não foi possível ler as aprovações de faltas: os dias abaixo podem aparecer como a aprovar. Recarregue a página.
              </p>
            )}
            <SeletorCompetencias opcoes={mesesComFalta} marcadas={mesesFaltas} aoMudar={setMesesFaltas}
              rotulos={ROTULOS_MESES} />
            <select value={tipoFalta} onChange={e => setTipoFalta(e.target.value as '' | FaltaRegistro['tipo'])}
              aria-label="Tipo"
              className="h-9 border border-gray-300 rounded-md px-2.5 text-sm bg-white min-w-[170px]">
              <option value="">Faltas e afastamentos</option>
              <option value="injustificada">Só faltas não justificadas</option>
              <option value="afastamento">Só afastamentos</option>
            </select>
            {seletorSituacao}
            <Button variant="outline" className="gap-1.5 shrink-0"
              onClick={() => setAbertosFaltas(todasFaltasAbertas ? new Set() : new Set(faltasLinhas.map(c => c.candidate_id)))}>
              {todasFaltasAbertas
                ? <><ChevronsDownUp className="w-3.5 h-3.5" />Recolher</>
                : <><ChevronsUpDown className="w-3.5 h-3.5" />Expandir</>}
            </Button>
          </>
        )}
        {aba === 'atestados' && (
          <>
            <SeletorCompetencias opcoes={mesesComAtestado} marcadas={mesesAtestados} aoMudar={setMesesAtestados}
              rotulos={ROTULOS_MESES} />
            {seletorSituacao}
            <Button variant="outline" className="gap-1.5 shrink-0"
              onClick={() => setAbertosAtestados(todosAtestadosAbertos ? new Set() : new Set(atestadosLinhas.map(c => c.candidate_id)))}>
              {todosAtestadosAbertos
                ? <><ChevronsDownUp className="w-3.5 h-3.5" />Recolher</>
                : <><ChevronsUpDown className="w-3.5 h-3.5" />Expandir</>}
            </Button>
          </>
        )}
        <Button variant="outline" onClick={exportar} className="gap-1.5 shrink-0">
          <Download className="w-3.5 h-3.5" />Exportar
        </Button>
      </div>

      {/* Quantos colaboradores o filtro alcançou — a pergunta que a tela sempre
          responde primeiro, com ou sem filtro aplicado. */}
      <div className="px-3 py-2 border-b flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-gray-600">
        {base.length === 0 ? (
          <span>Nenhum colaborador com os filtros aplicados.</span>
        ) : (
          <>
            <span>
              <strong className="text-gray-900">{plural(base.length, 'colaborador', 'colaboradores')}</strong>
              {nomeEmpresa ? <> em <strong className="text-gray-900">{nomeEmpresa}</strong></> : ' em todas as empresas'}
            </span>
            {busca.trim() && <span className="text-gray-400">· busca “{busca.trim()}”</span>}
            {recorteDaAba[aba] && <span className="text-gray-400">· {recorteDaAba[aba]}</span>}
            {(empresaFiltro || busca.trim()) && (
              <span className="text-gray-400">· {colaboradores.length} no total</span>
            )}
          </>
        )}
      </div>

      {erroArquivo && (
        <p className="px-3 py-2 text-[12.5px] text-red-600 border-b bg-red-50">{erroArquivo}</p>
      )}

      {/* Conteúdo */}
      <div className="overflow-x-auto">
        {aba === 'advertencias' && (
          <table className="w-full text-sm">
            {/* A primeira coluna é a marcação para o ZIP; o cabeçalho dela é
                o "marcar todos" da lista FILTRADA, não da base inteira. */}
            <thead>
              <tr className="bg-gray-50 text-left text-[11px] uppercase tracking-wide text-gray-500">
                <th className="px-3 py-2 w-9">
                  <input type="checkbox" aria-label="Marcar todos"
                    checked={advLinhas.length > 0 && advLinhas.every(c => marcados.has(c.candidate_id))}
                    onChange={e => setMarcados(e.target.checked
                      ? new Set(advLinhas.map(c => c.candidate_id))
                      : new Set())}
                    className="accent-primary w-3.5 h-3.5 align-middle" />
                </th>
                {['Colaborador', 'Empresa', 'Cargo', 'Desde a admissão', 'Advertências'].map(t => (
                  <th key={t} className="px-4 py-2 font-semibold whitespace-nowrap">{t}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {advLinhas.map(c => {
                const aberto = abertos.has(c.candidate_id)
                return (
                  <Fragment key={c.candidate_id}>
                    <tr className="hover:bg-gray-50 cursor-pointer"
                      onClick={() => alternarLinha(c.candidate_id)}>
                      {/* stopPropagation: marcar não pode abrir/fechar a linha. */}
                      <td className="px-3 py-2.5" onClick={e => e.stopPropagation()}>
                        <input type="checkbox" aria-label={`Marcar ${c.nome}`}
                          checked={marcados.has(c.candidate_id)}
                          onChange={() => alternarMarcado(c.candidate_id)}
                          className="accent-primary w-3.5 h-3.5 align-middle" />
                      </td>
                      <td className="px-4 py-2.5 font-medium text-gray-900 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5">
                          {aberto
                            ? <ChevronDown className="w-3.5 h-3.5 text-gray-400" />
                            : <ChevronRight className="w-3.5 h-3.5 text-gray-400" />}
                          {formatName(c.nome)}
                        </span>
                        {c.vinculo === 'intermitente' && <Selo texto="Intermitente" />}
                      </td>
                      <td className="px-4 py-2.5 text-gray-600 whitespace-nowrap">{c.empresa ?? '—'}</td>
                      <td className="px-4 py-2.5 text-gray-600">{c.cargo ?? '—'}</td>
                      <td className="px-4 py-2.5 text-gray-600 whitespace-nowrap">{tempoDeCasa(c.admissao)}</td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span className={`inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full border ${
                          c.itens.length >= 3
                            ? 'bg-red-100 text-red-700 border-red-200'
                            : c.itens.length === 2
                              ? 'bg-amber-100 text-amber-800 border-amber-200'
                              : 'bg-gray-100 text-gray-700 border-gray-200'
                        }`}>
                          <ShieldAlert className="w-3 h-3" />
                          {c.itens.length}
                        </span>
                      </td>
                    </tr>
                    {aberto && (
                      <tr className="bg-gray-50/70">
                        <td colSpan={6} className="px-4 py-3">
                          <ul className="space-y-2">
                            {c.itens.map(a => (
                              <li key={a.id} className="flex flex-wrap items-start gap-2 text-[13px]">
                                <span className="font-semibold text-gray-900 whitespace-nowrap w-[92px] shrink-0">
                                  {a.data ? formatarData(a.data) : 'sem data'}
                                </span>
                                <span className="flex-1 min-w-[200px] text-gray-700 whitespace-pre-wrap">
                                  {a.motivo || <span className="text-gray-400">sem motivo registrado</span>}
                                </span>
                                {a.file_url ? (
                                  <a href={a.file_url} onClick={e => abrirDocumento(e, a)}
                                    target="_blank" rel="noreferrer" download
                                    className="inline-flex items-center gap-1.5 text-[12px] font-medium text-emerald-700 hover:underline whitespace-nowrap">
                                    {a.file_name?.endsWith('.pdf')
                                      ? <FileText className="w-3.5 h-3.5 text-red-500" />
                                      : <FileDown className="w-3.5 h-3.5 text-blue-500" />}
                                    Baixar advertência
                                  </a>
                                ) : (
                                  <span className="text-[12px] text-gray-400 whitespace-nowrap">sem documento</span>
                                )}
                              </li>
                            ))}
                          </ul>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
              {advLinhas.length === 0 && <Vazio colunas={5} />}
            </tbody>
            {advLinhas.length > 0 && (
              <tfoot className="bg-gray-50 border-t">
                <tr>
                  <td colSpan={4} className="px-4 py-2.5 text-[12px] font-semibold text-gray-600">
                    {advLinhas.length} colaborador{advLinhas.length !== 1 ? 'es' : ''} com advertência
                  </td>
                  <td className="px-4 py-2.5 font-bold text-gray-900 whitespace-nowrap">{totalAdvertencias}</td>
                </tr>
              </tfoot>
            )}
          </table>
        )}

        {aba === 'ponto' && (
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-gray-50 text-left text-[11px] uppercase tracking-wide text-gray-500">
                <th className="px-3 py-2 w-9">
                  <input type="checkbox" aria-label="Marcar todos"
                    checked={pontoLinhas.length > 0 && pontoLinhas.every(c => marcadosPonto.has(c.candidate_id))}
                    onChange={e => setMarcadosPonto(e.target.checked
                      ? new Set(pontoLinhas.map(c => c.candidate_id))
                      : new Set())}
                    className="accent-primary w-3.5 h-3.5 align-middle" />
                </th>
                {['Colaborador', 'Empresa', 'Cargo', 'Última competência', 'Folhas'].map(t => (
                  <th key={t} className="px-4 py-2 font-semibold whitespace-nowrap">{t}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {pontoLinhas.map(c => {
                const aberto = abertosPonto.has(c.candidate_id)
                return (
                  <Fragment key={c.candidate_id}>
                    <tr className="hover:bg-gray-50 cursor-pointer" aria-expanded={aberto}
                      onClick={() => alternarLinhaPonto(c.candidate_id)}>
                      <td className="px-3 py-2.5" onClick={e => e.stopPropagation()}>
                        <input type="checkbox" aria-label={`Marcar ${c.nome}`}
                          checked={marcadosPonto.has(c.candidate_id)}
                          onChange={() => alternarMarcadoPonto(c.candidate_id)}
                          className="accent-primary w-3.5 h-3.5 align-middle" />
                      </td>
                      <td className="px-4 py-2.5 font-medium text-gray-900 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5">
                          {aberto
                            ? <ChevronDown className="w-3.5 h-3.5 text-gray-400" />
                            : <ChevronRight className="w-3.5 h-3.5 text-gray-400" />}
                          {formatName(c.nome)}
                        </span>
                        {c.vinculo === 'intermitente' && <Selo texto="Intermitente" />}
                        {c.desligado && <Selo texto="Desligado" />}
                      </td>
                      <td className="px-4 py-2.5 text-gray-600 whitespace-nowrap">{c.empresa ?? '—'}</td>
                      <td className="px-4 py-2.5 text-gray-600">{c.cargo ?? '—'}</td>
                      <td className="px-4 py-2.5 text-gray-600 whitespace-nowrap">{c.folhas[0]?.referencia ?? '—'}</td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full border bg-gray-100 text-gray-700 border-gray-200">
                          <CalendarDays className="w-3 h-3" />
                          {c.folhas.length}
                        </span>
                      </td>
                    </tr>
                    {aberto && (
                      <tr className="bg-gray-50/70">
                        <td colSpan={6} className="px-4 py-3">
                          <ul className="space-y-2">
                            {c.folhas.map(f => (
                              <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
                                <span className="font-semibold text-gray-900 whitespace-nowrap min-w-[92px]">
                                  {f.referencia ?? 'sem competência'}
                                </span>
                                <span className="flex-1 min-w-[160px] text-gray-600 truncate" title={f.file_name ?? ''}>
                                  {f.file_name ?? 'arquivo'}
                                </span>
                                {f.file_path || f.file_url ? (
                                  <a href={f.file_url ?? undefined} onClick={e => abrirFolha(e, f)}
                                    target="_blank" rel="noreferrer" download
                                    className="inline-flex items-center gap-1.5 text-[12px] font-medium text-emerald-700 hover:underline whitespace-nowrap">
                                    {f.file_name?.toLowerCase().endsWith('.pdf')
                                      ? <FileText className="w-3.5 h-3.5 text-red-500" />
                                      : <FileDown className="w-3.5 h-3.5 text-blue-500" />}
                                    Baixar
                                  </a>
                                ) : (
                                  <span className="text-[12px] text-gray-400 whitespace-nowrap">sem arquivo</span>
                                )}
                              </li>
                            ))}
                          </ul>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
              {pontoLinhas.length === 0 && (
                <Vazio colunas={6} texto={competenciasMarcadas.size > 0
                  ? 'Nenhuma folha de ponto nas competências marcadas.'
                  : 'Nenhuma folha de ponto anexada.'} />
              )}
            </tbody>
            {pontoLinhas.length > 0 && (
              <tfoot className="bg-gray-50 border-t">
                <tr>
                  <td colSpan={5} className="px-4 py-2.5 text-[12px] font-semibold text-gray-600">
                    {pontoLinhas.length} colaborador{pontoLinhas.length !== 1 ? 'es' : ''} com folha de ponto
                  </td>
                  <td className="px-4 py-2.5 font-bold text-gray-900 whitespace-nowrap">{totalFolhasPonto}</td>
                </tr>
              </tfoot>
            )}
          </table>
        )}

        {aba === 'faltas' && (
          <table className="w-full text-sm">
            <Cabecalho colunas={['Colaborador', 'Empresa', 'Cargo', 'Última ocorrência', 'Registros', 'Dias']} />
            <tbody className="divide-y">
              {faltasLinhas.map(c => {
                const aberto = abertosFaltas.has(c.candidate_id)
                return (
                  <Fragment key={c.candidate_id}>
                    <tr className="hover:bg-gray-50 cursor-pointer" aria-expanded={aberto}
                      onClick={() => alternarEm(setAbertosFaltas, c.candidate_id)}>
                      <td className="px-4 py-2.5 font-medium text-gray-900 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5">
                          {aberto
                            ? <ChevronDown className="w-3.5 h-3.5 text-gray-400" />
                            : <ChevronRight className="w-3.5 h-3.5 text-gray-400" />}
                          {formatName(c.nome)}
                        </span>
                        {c.vinculo === 'intermitente' && <Selo texto="Intermitente" />}
                        {c.desligado && <Selo texto="Desligado" />}
                      </td>
                      <td className="px-4 py-2.5 text-gray-600 whitespace-nowrap">{c.empresa ?? '—'}</td>
                      <td className="px-4 py-2.5 text-gray-600">{c.cargo ?? '—'}</td>
                      <td className="px-4 py-2.5 text-gray-600 whitespace-nowrap">
                        {ultimaFalta(c.itens) ? formatarData(ultimaFalta(c.itens)!) : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-gray-600 whitespace-nowrap">{c.itens.length}</td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full border bg-gray-100 text-gray-700 border-gray-200">
                          <CalendarX className="w-3 h-3" />
                          {c.dias}
                        </span>
                        {c.pendentes > 0 && (
                          <span className="ml-1.5 text-[11px] font-semibold px-2 py-0.5 rounded-full border bg-amber-50 text-amber-800 border-amber-200"
                            title="Dias lançados que ainda não foram aprovados em Folha de pagamento → Faltas registradas">
                            +{c.pendentes} a aprovar
                          </span>
                        )}
                      </td>
                    </tr>
                    {aberto && (
                      <tr className="bg-gray-50/70">
                        <td colSpan={6} className="px-4 py-3">
                          <ul className="space-y-2">
                            {c.itens.map(f => (
                              <li key={f.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 text-[13px]">
                                <span className="font-semibold text-gray-900 whitespace-nowrap w-[150px] shrink-0">
                                  {periodoDaFalta(f)}
                                </span>
                                <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border whitespace-nowrap ${ROTULO_FALTA[f.tipo].classe}`}>
                                  {ROTULO_FALTA[f.tipo].texto}
                                </span>
                                <span className="text-gray-700 whitespace-nowrap">
                                  {plural(diasDaFalta(f), 'dia', 'dias')}{f.em_aberto ? ' até hoje (em aberto)' : ''}
                                </span>
                                {f.tipo === 'injustificada' && !c.situacao.get(f.id)?.aprovada && (c.situacao.get(f.id)?.contados ?? 0) > 0 && (
                                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full border border-amber-300 text-amber-800 bg-white whitespace-nowrap"
                                    title="Ainda não conta: aprove o mês em Folha de pagamento → Faltas registradas">
                                    Aguardando aprovação
                                  </span>
                                )}
                                {f.tipo === 'injustificada' && (c.situacao.get(f.id)?.contados ?? 0) < f.dias && (
                                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full border border-gray-300 text-gray-600 bg-white whitespace-nowrap"
                                    title="A mesma data já está em outro registro e conta uma vez só">
                                    {plural(f.dias - (c.situacao.get(f.id)?.contados ?? 0), 'dia repetido', 'dias repetidos')}
                                  </span>
                                )}
                                <span className="flex-1 min-w-[160px] text-gray-600 whitespace-pre-wrap">
                                  {f.observacao || <span className="text-gray-400">sem observação</span>}
                                </span>
                                {f.tipo === 'injustificada' && f.dias > 1 && f.data && (
                                  <span className="basis-full text-[12px] text-gray-600 sm:pl-[162px]">
                                    <span className="font-semibold text-gray-700">Dias de falta:</span>{' '}
                                    {datasDaFalta(f.data, f.dias).map(diaCurto).join(', ')}
                                  </span>
                                )}
                              </li>
                            ))}
                          </ul>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
              {faltasLinhas.length === 0 && (
                <Vazio colunas={6} texto={mesesFaltas.size > 0 || tipoFalta
                  ? 'Nenhuma falta com os filtros aplicados.'
                  : 'Nenhuma falta registrada.'} />
              )}
            </tbody>
            {faltasLinhas.length > 0 && (
              <tfoot className="bg-gray-50 border-t">
                <tr>
                  <td colSpan={4} className="px-4 py-2.5 text-[12px] font-semibold text-gray-600">
                    {faltasLinhas.length} colaborador{faltasLinhas.length !== 1 ? 'es' : ''} com falta
                  </td>
                  <td className="px-4 py-2.5 font-bold text-gray-900 whitespace-nowrap">{totalFaltas}</td>
                  <td className="px-4 py-2.5 font-bold text-gray-900 whitespace-nowrap">
                    {plural(totalDiasFalta, 'dia', 'dias')}
                    {totalPendentesFalta > 0 && (
                      <span className="block text-[11px] font-semibold text-amber-700">+{totalPendentesFalta} a aprovar</span>
                    )}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        )}

        {aba === 'atestados' && (
          <table className="w-full text-sm">
            <Cabecalho colunas={['Colaborador', 'Empresa', 'Cargo', 'Último atestado', 'Atestados']} />
            <tbody className="divide-y">
              {atestadosLinhas.map(c => {
                const aberto = abertosAtestados.has(c.candidate_id)
                return (
                  <Fragment key={c.candidate_id}>
                    <tr className="hover:bg-gray-50 cursor-pointer" aria-expanded={aberto}
                      onClick={() => alternarEm(setAbertosAtestados, c.candidate_id)}>
                      <td className="px-4 py-2.5 font-medium text-gray-900 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5">
                          {aberto
                            ? <ChevronDown className="w-3.5 h-3.5 text-gray-400" />
                            : <ChevronRight className="w-3.5 h-3.5 text-gray-400" />}
                          {formatName(c.nome)}
                        </span>
                        {c.vinculo === 'intermitente' && <Selo texto="Intermitente" />}
                        {c.desligado && <Selo texto="Desligado" />}
                      </td>
                      <td className="px-4 py-2.5 text-gray-600 whitespace-nowrap">{c.empresa ?? '—'}</td>
                      <td className="px-4 py-2.5 text-gray-600">{c.cargo ?? '—'}</td>
                      <td className="px-4 py-2.5 text-gray-600 whitespace-nowrap">
                        {c.itens[0]?.data ? formatarData(c.itens[0].data) : '—'}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full border bg-gray-100 text-gray-700 border-gray-200">
                          <Stethoscope className="w-3 h-3" />
                          {c.itens.length}
                        </span>
                      </td>
                    </tr>
                    {aberto && (
                      <tr className="bg-gray-50/70">
                        <td colSpan={5} className="px-4 py-3">
                          <ul className="space-y-2">
                            {c.itens.map(a => (
                              <li key={a.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 text-[13px]">
                                <span className="font-semibold text-gray-900 whitespace-nowrap w-[92px] shrink-0">
                                  {a.data ? formatarData(a.data) : 'sem data'}
                                </span>
                                <span className="flex-1 min-w-[200px] text-gray-700 whitespace-pre-wrap">
                                  {a.observacao || <span className="text-gray-400">sem observação</span>}
                                </span>
                                {a.file_path || a.file_url ? (
                                  <a href={a.file_url ?? undefined} onClick={e => abrirAtestado(e, a)}
                                    target="_blank" rel="noreferrer" download
                                    className="inline-flex items-center gap-1.5 text-[12px] font-medium text-emerald-700 hover:underline whitespace-nowrap">
                                    {a.file_name?.toLowerCase().endsWith('.pdf')
                                      ? <FileText className="w-3.5 h-3.5 text-red-500" />
                                      : <FileDown className="w-3.5 h-3.5 text-blue-500" />}
                                    Baixar atestado
                                  </a>
                                ) : (
                                  <span className="text-[12px] text-gray-400 whitespace-nowrap">sem arquivo</span>
                                )}
                              </li>
                            ))}
                          </ul>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
              {atestadosLinhas.length === 0 && (
                <Vazio colunas={5} texto={mesesAtestados.size > 0
                  ? 'Nenhum atestado nos meses marcados.'
                  : 'Nenhum atestado registrado.'} />
              )}
            </tbody>
            {atestadosLinhas.length > 0 && (
              <tfoot className="bg-gray-50 border-t">
                <tr>
                  <td colSpan={4} className="px-4 py-2.5 text-[12px] font-semibold text-gray-600">
                    {atestadosLinhas.length} colaborador{atestadosLinhas.length !== 1 ? 'es' : ''} com atestado
                  </td>
                  <td className="px-4 py-2.5 font-bold text-gray-900 whitespace-nowrap">{totalAtestados}</td>
                </tr>
              </tfoot>
            )}
          </table>
        )}

        {aba === 'salarios' && (
          <table className="w-full text-sm">
            <Cabecalho colunas={['Nome', 'Empresa', 'Cargo', 'Tempo de casa', 'Salário']} />
            <tbody className="divide-y">
              {salarios.map(c => (
                <tr key={c.candidate_id} className="hover:bg-gray-50">
                  <td className="px-4 py-2.5 font-medium text-gray-900 whitespace-nowrap">
                    {formatName(c.nome)}
                    {c.vinculo === 'intermitente' && <Selo texto="Intermitente" />}
                  </td>
                  <td className="px-4 py-2.5 text-gray-600 whitespace-nowrap">{c.empresa ?? '—'}</td>
                  <td className="px-4 py-2.5 text-gray-600">{c.cargo ?? '—'}</td>
                  <td className="px-4 py-2.5 text-gray-600 whitespace-nowrap">{tempoDeCasa(c.admissao)}</td>
                  <td className="px-4 py-2.5 font-semibold text-gray-900 whitespace-nowrap">
                    {c.salario ? brl(paraNumero(c.salario)) : '—'}
                    {ehPorHora(c.salario) && (
                      <span className="ml-1 text-[11px] font-normal text-sky-700">/hora</span>
                    )}
                  </td>
                </tr>
              ))}
              {salarios.length === 0 && <Vazio colunas={5} />}
            </tbody>
            {salarios.length > 0 && (
              <tfoot className="bg-gray-50 border-t">
                <tr>
                  <td colSpan={4} className="px-4 py-2.5 text-[12px] font-semibold text-gray-600">
                    Total mensal ({mensais.length} colaborador{mensais.length !== 1 ? 'es' : ''})
                    {qtdPorHora > 0 && (
                      <span className="font-normal text-muted-foreground">
                        {' '}— {qtdPorHora} com valor por hora fora da soma
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 font-bold text-gray-900 whitespace-nowrap">{brl(folhaTotal)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        )}

        {aba === 'experiencia' && (
          <table className="w-full text-sm">
            <Cabecalho colunas={['Nome', 'Empresa', 'Início', 'Término', 'Faltam', 'Contrato']} />
            <tbody className="divide-y">
              {experiencia.map(c => (
                <tr key={c.candidate_id} className="hover:bg-gray-50">
                  <td className="px-4 py-2.5 font-medium text-gray-900 whitespace-nowrap">
                    {formatName(c.nome)}
                    <span className="block text-[11px] text-muted-foreground">{c.cargo ?? '—'}</span>
                  </td>
                  <td className="px-4 py-2.5 text-gray-600 whitespace-nowrap">{c.empresa ?? '—'}</td>
                  <td className="px-4 py-2.5 text-gray-600 whitespace-nowrap">{formatarData(c.inicio)}</td>
                  <td className="px-4 py-2.5 font-medium text-gray-900 whitespace-nowrap">{formatarData(c.fim)}</td>
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    <span className={`text-[11px] font-bold uppercase tracking-wide rounded-full px-2 py-0.5 ${
                      c.restantes <= 7 ? 'bg-red-100 text-red-700'
                        : c.restantes <= 15 ? 'bg-amber-100 text-amber-700'
                        : 'bg-gray-100 text-gray-600'
                    }`}>
                      {c.restantes === 0 ? 'termina hoje' : `${c.restantes} dia${c.restantes !== 1 ? 's' : ''}`}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-gray-500 whitespace-nowrap">{c.contrato_experiencia ?? '—'}</td>
                </tr>
              ))}
              {experiencia.length === 0 && <Vazio colunas={6} texto="Ninguém em contrato de experiência." />}
            </tbody>
          </table>
        )}

        {aba === 'ferias' && (
          <select value={statusFerias} onChange={e => setStatusFerias(e.target.value as StatusFerias | '')}
            className="h-9 border border-gray-300 rounded-md px-2.5 text-sm bg-white min-w-[170px]">
            <option value="">Todas as situações</option>
            <option value="vencida">Vencidas ({contagemFerias.vencida ?? 0})</option>
            <option value="agendar">Precisa agendar ({contagemFerias.agendar ?? 0})</option>
            <option value="agendada">Agendadas ({contagemFerias.agendada ?? 0})</option>
            <option value="aguardando">Ainda não pode ({contagemFerias.aguardando ?? 0})</option>
            <option value="sem_admissao">Sem admissão ({contagemFerias.sem_admissao ?? 0})</option>
          </select>
        )}
        {aba === 'aniversarios' && (
          <table className="w-full text-sm">
            <Cabecalho colunas={['Nome', 'Empresa', 'Aniversário', 'Faltam']} />
            <tbody className="divide-y">
              {aniversariantes.map(c => (
                <tr key={c.candidate_id} className={`hover:bg-gray-50 ${c.dias === 0 ? 'bg-amber-50' : ''}`}>
                  <td className="px-4 py-2.5 font-medium text-gray-900 whitespace-nowrap">
                    {formatName(c.nome)}
                    <span className="block text-[11px] text-muted-foreground">{c.cargo ?? '—'}</span>
                  </td>
                  <td className="px-4 py-2.5 text-gray-600 whitespace-nowrap">{c.empresa ?? '—'}</td>
                  <td className="px-4 py-2.5 text-gray-600 whitespace-nowrap">
                    {formatarData(c.nascimento as string)}
                    <span className="text-[11px] text-muted-foreground"> · faz {idadeQueFaz(c.nascimento as string)}</span>
                  </td>
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    {c.dias === 0 ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide rounded-full px-2 py-0.5 bg-amber-100 text-amber-700">
                        <Cake className="w-3 h-3" />é hoje!
                      </span>
                    ) : (
                      <span className="text-[12px] text-gray-600">
                        {c.dias} dia{c.dias !== 1 ? 's' : ''}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
              {aniversariantes.length === 0 && (
                <Vazio colunas={4} texto={somenteMes ? 'Nenhum aniversariante neste mês.' : 'Sem datas de nascimento.'} />
              )}
            </tbody>
          </table>
        )}

        {aba === 'ferias' && (
          <table className="w-full text-sm">
            <Cabecalho colunas={['Nome', 'Empresa', 'Quanto tempo para tirar férias', 'Status']} />
            <tbody className="divide-y">
              {feriasLinhas.map(c => {
                const r = ROTULO_FERIAS[c.situacao.status]
                return (
                  <tr key={c.candidate_id}
                    className={`hover:bg-gray-50 ${c.situacao.status === 'vencida' ? 'bg-red-50/60' : ''}`}>
                    <td className="px-4 py-2.5 font-medium text-gray-900 whitespace-nowrap">
                      {formatName(c.nome)}
                      <span className="block text-[11px] text-muted-foreground">{c.cargo ?? '—'}</span>
                    </td>
                    <td className="px-4 py-2.5 text-gray-600 whitespace-nowrap">{c.empresa ?? '—'}</td>
                    <td className="px-4 py-2.5 text-gray-600">
                      {c.situacao.prazo}
                      {/* O dia em que as férias podem COMEÇAR tem regra própria
                          (CLT art. 134, §3º): nada de feriado, fim de semana ou
                          a véspera deles. */}
                      {c.situacao.inicioLimite && (
                        <span className="block text-[11.5px] text-muted-foreground">
                          começar até {formatarData(c.situacao.inicioLimite)} ({diaDaSemana(c.situacao.inicioLimite)})
                        </span>
                      )}
                      {c.situacao.avisoInicio && (
                        <span className="block text-[11.5px] text-red-600 font-medium">
                          início inválido: {c.situacao.avisoInicio}
                        </span>
                      )}
                      {c.situacao.pagarAte && !c.situacao.avisoInicio && (
                        <span className="block text-[11.5px] text-muted-foreground">
                          pagar até {formatarData(c.situacao.pagarAte)} (art. 145)
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <span className={`inline-flex items-center text-[11px] font-bold uppercase tracking-wide rounded-full px-2 py-0.5 border ${r.classe}`}>
                        {r.texto}
                      </span>
                    </td>
                  </tr>
                )
              })}
              {feriasLinhas.length === 0 && (
                <Vazio colunas={4} texto="Nenhum colaborador nesta situação." />
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}

// ─── Sub-componentes ──────────────────────────────────────────────────────────

function Cabecalho({ colunas }: { colunas: string[] }) {
  return (
    <thead className="bg-gray-50 border-b">
      <tr className="text-left text-[11px] uppercase tracking-wide text-muted-foreground">
        {colunas.map(c => <th key={c} className="px-4 py-2.5 font-semibold whitespace-nowrap">{c}</th>)}
      </tr>
    </thead>
  )
}

function Vazio({ colunas, texto = 'Nenhum colaborador encontrado.' }: { colunas: number; texto?: string }) {
  return (
    <tr><td colSpan={colunas} className="px-4 py-10 text-center text-muted-foreground">{texto}</td></tr>
  )
}

function Selo({ texto }: { texto: string }) {
  return (
    <span className="ml-2 text-[9px] font-bold uppercase tracking-wide rounded-full px-1.5 py-0.5 bg-sky-100 text-sky-700 align-middle">
      {texto}
    </span>
  )
}

/**
 * Filtro de competências com caixas de marcar: escolhe um ou mais meses.
 * Nenhuma marcada = todas. Painel próprio (não <select multiple>, que no
 * desktop exige Ctrl+clique e ninguém descobre).
 */
interface RotulosSeletor { todas: string; varias: string; vazia: string }

const ROTULOS_COMPETENCIAS: RotulosSeletor = { todas: 'Todas as competências', varias: 'competências', vazia: 'Sem competência' }
const ROTULOS_MESES: RotulosSeletor = { todas: 'Todos os meses', varias: 'meses', vazia: 'Sem data' }

function SeletorCompetencias({ opcoes, marcadas, aoMudar, rotulos = ROTULOS_COMPETENCIAS }: {
  opcoes: string[]
  marcadas: Set<string>
  aoMudar: (s: Set<string>) => void
  /** Troca o vocabulário: a mesma caixa filtra competências (ponto) e meses (faltas, atestados). */
  rotulos?: RotulosSeletor
}) {
  const [aberto, setAberto] = useState(false)
  const caixa = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!aberto) return
    const fora = (e: MouseEvent) => { if (!caixa.current?.contains(e.target as Node)) setAberto(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setAberto(false) }
    document.addEventListener('mousedown', fora)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', fora); document.removeEventListener('keydown', esc) }
  }, [aberto])

  const alternar = (r: string) => {
    const n = new Set(marcadas)
    if (n.has(r)) n.delete(r); else n.add(r)
    aoMudar(n)
  }

  const rotulo = marcadas.size === 0
    ? rotulos.todas
    : marcadas.size === 1
      ? ([...marcadas][0] || rotulos.vazia)
      : `${marcadas.size} ${rotulos.varias}`

  return (
    <div ref={caixa} className="relative">
      <button type="button" onClick={() => setAberto(a => !a)} aria-expanded={aberto} aria-haspopup="listbox"
        className={`h-9 w-full sm:w-auto min-w-[190px] border rounded-md px-2.5 text-sm bg-white inline-flex items-center justify-between gap-2 ${
          marcadas.size > 0 ? 'border-primary text-gray-900 font-medium' : 'border-gray-300'
        }`}>
        <span className="truncate">{rotulo}</span>
        <ChevronDown className="w-3.5 h-3.5 text-gray-400 shrink-0" />
      </button>
      {aberto && (
        <div className="absolute z-30 mt-1 left-0 w-[min(260px,calc(100vw-2rem))] rounded-lg border bg-white shadow-lg">
          <div className="flex items-center justify-between px-3 py-2 border-b text-[12px]">
            <span className="text-gray-500">{marcadas.size > 0 ? `${marcadas.size} de ${opcoes.length}` : 'Sem marcar = tudo'}</span>
            <span className="flex gap-3">
              <button type="button" className="text-emerald-700 font-medium hover:underline"
                onClick={() => aoMudar(new Set(opcoes))}>Marcar tudo</button>
              <button type="button" className="text-gray-500 hover:underline"
                onClick={() => aoMudar(new Set())}>Limpar</button>
            </span>
          </div>
          <ul role="listbox" aria-multiselectable="true" className="max-h-72 overflow-y-auto py-1">
            {opcoes.map(r => (
              <li key={r}>
                <label className="flex items-center gap-2 px-3 py-2 sm:py-1.5 text-sm cursor-pointer hover:bg-gray-50">
                  <input type="checkbox" checked={marcadas.has(r)} onChange={() => alternar(r)}
                    className="accent-primary w-4 h-4" />
                  {r || rotulos.vazia}
                </label>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
