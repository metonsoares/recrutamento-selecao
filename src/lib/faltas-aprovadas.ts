import { somarDias } from '@/lib/aviso-previo'

/**
 * Quais faltas não justificadas CONTAM (quadro de férias e relatório de Faltas).
 *
 * Decisão do dono em 30/12/2026: só conta a falta aprovada em Folha de
 * pagamento → Faltas registradas, e cada dia conta uma vez só.
 *
 *  - Aprovada = lançada até a última aprovação do mês dela. A aprovação vale
 *    para o mês inteiro e reaprovar renova a data, então a falta lançada
 *    depois fica "aguardando aprovação" até alguém reaprovar o mês.
 *  - O mês é o do primeiro dia da falta, como na folha: a falta de 3 dias que
 *    começa em 30/11 é de novembro inteira.
 *  - Dia repetido (a mesma data em dois registros, um lançado à mão e outro
 *    vindo do RHiD) conta uma vez.
 *
 * Afastamento não passa por aqui: ele não é conferido contra o RHiD e segue
 * a regra própria (mais de 180 dias).
 *
 * Funções puras, usadas no servidor e na tela.
 */

/** 'AAAA-MM' → data e hora da última aprovação das faltas daquele mês. */
export type AprovacoesFaltas = Record<string, string>

/** Linhas de `folha_ciclos` (tipo 'faltas') viram o mapa por mês. */
export function mapaDeAprovacoes(
  ciclos: { competencia?: unknown; aprovado_em?: unknown }[] | null | undefined,
): AprovacoesFaltas {
  const mapa: AprovacoesFaltas = {}
  for (const c of ciclos ?? []) {
    const mes = String(c.competencia ?? '').slice(0, 7)
    if (/^\d{4}-\d{2}$/.test(mes) && typeof c.aprovado_em === 'string' && c.aprovado_em) mapa[mes] = c.aprovado_em
  }
  return mapa
}

export interface FaltaParaContar {
  id: string
  /** Primeiro dia da falta, 'AAAA-MM-DD'. */
  inicio: string | null
  dias: number
  /** Quando foi lançada (created_at). */
  criadoEm: string | null
}

/** A falta foi lançada até a última aprovação do mês dela? */
export function faltaAprovada(f: FaltaParaContar, aprovacoes: AprovacoesFaltas): boolean {
  const aprovadoEm = aprovacoes[(f.inicio ?? '').slice(0, 7)]
  if (!aprovadoEm) return false
  // Sem data de lançamento não dá para dizer que veio depois: vale a do mês.
  if (!f.criadoEm) return true
  const lancada = Date.parse(f.criadoEm)
  const aprovada = Date.parse(aprovadoEm)
  return Number.isNaN(lancada) || Number.isNaN(aprovada) ? true : lancada <= aprovada
}

/**
 * Cada dia coberto pela falta ('AAAA-MM-DD'). O registro guarda só o primeiro
 * dia e a quantidade; quem lê a lista precisa ver os dias, não o início.
 */
export function datasDaFalta(inicio: string | null, dias: number): string[] {
  if (!inicio || !/^\d{4}-\d{2}-\d{2}$/.test(inicio)) return []
  const total = Math.min(366, Math.max(1, Math.trunc(Number(dias)) || 1))
  return Array.from({ length: total }, (_, i) => somarDias(inicio, i))
}

/** Último dia do registro (o próprio início quando é de 1 dia). */
export function fimDaFalta(inicio: string, dias: number): string {
  return somarDias(inicio, Math.max(1, Math.trunc(Number(dias)) || 1) - 1)
}

/** '2026-11-05' → '05/11'. */
export function diaCurto(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
}

function diasDaFalta(f: FaltaParaContar): string[] {
  return datasDaFalta(f.inicio, f.dias)
}

export interface SituacaoDaFalta {
  aprovada: boolean
  /** Dias que este registro somou: fica menor que os dias dele quando a data já estava em outro. */
  contados: number
}

export interface ContagemDeFaltas {
  /** Dias de falta aprovada, sem repetir data. É o número que desconta férias. */
  aprovados: number
  /** Dias lançados que ainda esperam a aprovação do mês (fora os já contados). */
  pendentes: number
  porRegistro: Map<string, SituacaoDaFalta>
  /** As datas por trás dos dois números, para separar por período aquisitivo. */
  diasAprovados: string[]
  diasPendentes: string[]
}

/** Conta as faltas não justificadas de UMA pessoa. */
export function contarFaltas(faltas: FaltaParaContar[], aprovacoes: AprovacoesFaltas): ContagemDeFaltas {
  const porRegistro = new Map<string, SituacaoDaFalta>()
  // Ordem fixa: a mais antiga fica com o dia, a repetida aparece com menos.
  const emOrdem = [...faltas].sort((a, b) =>
    (a.inicio ?? '').localeCompare(b.inicio ?? '') || (a.criadoEm ?? '').localeCompare(b.criadoEm ?? ''))

  const contar = (lista: FaltaParaContar[], aprovada: boolean, vistos: Set<string>): string[] => {
    const datas: string[] = []
    for (const f of lista) {
      let novos = 0
      for (const dia of diasDaFalta(f)) {
        if (vistos.has(dia)) continue
        vistos.add(dia)
        datas.push(dia)
        novos++
      }
      porRegistro.set(f.id, { aprovada, contados: novos })
    }
    return datas
  }

  // As aprovadas primeiro: o dia que já conta não volta como pendente.
  const vistos = new Set<string>()
  const diasAprovados = contar(emOrdem.filter(f => faltaAprovada(f, aprovacoes)), true, vistos)
  const diasPendentes = contar(emOrdem.filter(f => !faltaAprovada(f, aprovacoes)), false, vistos)
  return { aprovados: diasAprovados.length, pendentes: diasPendentes.length, porRegistro, diasAprovados, diasPendentes }
}
