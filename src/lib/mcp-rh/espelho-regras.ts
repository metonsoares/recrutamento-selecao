/**
 * Regras do download de espelho de ponto pelo ChatGPT — funções puras, sem
 * banco nem rede (testadas em scripts/mcp/espelho.test.mjs).
 *
 * Duas provas independentes, ambas exigidas:
 *  1. LOTAÇÃO: a pessoa estava na filial em algum dia da competência, pelo
 *     histórico de fichas — o cadastro de hoje sozinho não autoriza nem nega;
 *  2. ORIGEM FISCAL: o CNPJ impresso no PDF é o da filial.
 * Prova contrária ("divergente") nega sempre. Falta de prova ("insuficiente")
 * nega, a menos que alguém tenha conferido aquele arquivo e registrado isso
 * na aprovação, que é sempre amarrada ao SHA-256 dele.
 */

/** Piloto: fiscalização do Bistrô Filial. Ampliar exige mudar o código. */
export const PILOTO = {
  cnpj: '43944802000243',
  competencias: ['2026-09', '2026-10', '2026-11'],
} as const

export type Prova = 'comprovada' | 'divergente' | 'insuficiente'

/** "09/2026" → "2026-09". Intervalo ou texto livre não é uma competência única: null. */
export function competenciaUnica(referencia: unknown): string | null {
  const m = /^\s*(\d{1,2})\/(\d{4})\s*$/.exec(String(referencia ?? ''))
  if (!m) return null
  const mes = Number(m[1])
  return mes >= 1 && mes <= 12 ? `${m[2]}-${String(mes).padStart(2, '0')}` : null
}

export function soDigitos(v: unknown): string {
  return String(v ?? '').replace(/\D/g, '')
}

function cnpjValido(c: string): boolean {
  if (!/^\d{14}$/.test(c) || /^(\d)\1+$/.test(c)) return false
  const digito = (n: number) => {
    let peso = n - 7
    let soma = 0
    for (let i = 0; i < n; i++) {
      soma += Number(c[i]) * peso
      peso = peso === 2 ? 9 : peso - 1
    }
    const r = soma % 11
    return r < 2 ? 0 : 11 - r
  }
  return digito(12) === Number(c[12]) && digito(13) === Number(c[13])
}

/** CNPJs válidos (com dígito verificador) que aparecem no texto, só os dígitos. */
export function cnpjsDoTexto(texto: string): string[] {
  // Hífens tipográficos contam como hífen: senão um CNPJ contrário passaria batido.
  const achados = texto.replace(/[\u2010-\u2015\u2212]/g, '-').match(/(?<!\d)\d{2}[.\s]*\d{3}[.\s]*\d{3}\s*\/?\s*\d{4}\s*-?\s*\d{2}(?!\d)/g) ?? []
  return [...new Set(achados.map(soDigitos).filter(cnpjValido))]
}

/**
 * O PDF é da filial? Contam contra os CNPJs das outras empresas cadastradas e
 * os de mesma raiz (matriz e demais filiais, cadastradas ou não). O de terceiro
 * não diz nada: o rodapé pode trazer o do fabricante do relógio.
 */
export function origemFiscal(cnpjsNoPdf: string[], cnpjFilial: string, cnpjsDaCasa: string[]): Prova {
  if (cnpjsNoPdf.some(c => c !== cnpjFilial
    && (cnpjsDaCasa.includes(c) || c.slice(0, 8) === cnpjFilial.slice(0, 8)))) return 'divergente'
  return cnpjsNoPdf.includes(cnpjFilial) ? 'comprovada' : 'insuficiente'
}

type Ficha = Record<string, unknown>

export interface CandidaturaComHistorico {
  admission_form?: unknown
  admission_form_history?: unknown
  terminated_at?: unknown
}

function dia(v: unknown): string | null {
  const s = typeof v === 'string' ? v.slice(0, 10) : ''
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null
}

/** Dia em São Paulo de um instante gravado em UTC (22h do dia 31 ainda é dia 31). */
function diaSp(v: unknown): string | null {
  if (typeof v !== 'string' || !dia(v)) return null
  if (v.length === 10) return v
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
}

/**
 * A pessoa estava lotada na empresa em algum dia da competência?
 *
 * Cada ficha (arquivadas + ativa) vale da admissão — ou da troca anterior, a
 * que for mais tarde — até a véspera da própria troca, ou até o desligamento.
 *
 * Só o histórico nega: sem nenhuma ficha arquivada, a empresa de hoje pode ter
 * sido trocada direto na ficha, então "está em outra empresa" vira
 * "insuficiente", não "divergente". Datas que se contradizem também.
 */
export function lotacaoNaCompetencia(app: CandidaturaComHistorico, empresaId: string, competencia: string): Prova {
  const primeiro = `${competencia}-01`
  const ultimo = `${competencia}-31` // comparação de texto; nenhum dia real passa disto
  const historico = (Array.isArray(app.admission_form_history) ? app.admission_form_history as Ficha[] : [])
    .filter(h => h && typeof h === 'object')
    .map(ficha => {
      const declarada = dia(ficha.transferida_em)
      // Antes de 10/09/2026 só havia o dia do clique, não o da transferência.
      return { ficha, troca: declarada ?? diaSp(ficha.arquivada_em), soClique: !declarada }
    })
  if (historico.some(h => !h.troca)) return 'insuficiente'
  historico.sort((a, b) => a.troca!.localeCompare(b.troca!))

  let trocaAnterior: string | null = null
  const periodos = [
    ...historico.map(h => ({ ...h, ultimoDia: dia(h.ficha.desligada_em) })),
    { ficha: (app.admission_form ?? {}) as Ficha, troca: null, soClique: false, ultimoDia: diaSp(app.terminated_at) },
  ].map(({ ficha, troca, soClique, ultimoDia }) => {
    const adm = dia(ficha.admission_date)
    const ini: string | null = adm && trocaAnterior ? (adm > trocaAnterior ? adm : trocaAnterior) : adm ?? trocaAnterior
    trocaAnterior = troca
    return {
      empresa: (typeof ficha.selected_company_id === 'string' && ficha.selected_company_id) || null,
      ini, troca, ultimoDia,
      // Sem início conhecido, ou saída lançada neste mês sem a data real.
      incerto: ini === null || (soClique && troca!.slice(0, 7) === competencia),
      contraditorio: ini !== null && ((troca !== null && ini >= troca) || (ultimoDia !== null && ini > ultimoDia)),
    }
  })
  if (periodos.some(p => p.contraditorio)) return 'insuficiente'

  const doMes = periodos.filter(p =>
    (p.ini === null || p.ini <= ultimo)
    && (p.troca === null || p.troca > primeiro)
    && (p.ultimoDia === null || p.ultimoDia >= primeiro))
  const daFilial = doMes.filter(p => p.empresa === empresaId)
  if (daFilial.some(p => !p.incerto)) return 'comprovada'
  if (daFilial.length > 0 || doMes.some(p => p.empresa === null) || historico.length === 0) return 'insuficiente'
  return 'divergente'
}

/** Nome de arquivo sem dado pessoal: competência + começo do id do documento. */
export function nomeSeguro(competencia: string, documentoId: string): string {
  return `espelho_ponto_${competencia}_${documentoId.replace(/^ef_/, '').slice(0, 8)}.pdf`
}
