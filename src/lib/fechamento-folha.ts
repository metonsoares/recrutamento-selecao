import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { fimDoMes } from '@/lib/competencia'
import { fichaDaCompetencia, foraDaCompetencia, vinculoDaCompetencia } from '@/lib/ficha-competencia'
import { agruparAumentos, salarioVigente } from '@/lib/salario-vigente'
import { diasDeFeriasNoPeriodo } from '@/lib/ferias'
import { LANCAMENTOS } from '@/lib/folha-lancamentos'
import { diaDoDesligamento } from '@/lib/desligamento'

/**
 * Montagem do fechamento de folha de um mês.
 *
 * Vive aqui porque DUAS telas mostram exatamente a mesma tabela: o Fechamento
 * de folha (onde se confere e aprova) e as Folhas aprovadas (onde se consulta
 * o que já foi fechado). Duplicar a consolidação garantiria que um dia as duas
 * mostrariam números diferentes para o mesmo mês.
 */

export interface LinhaFechamento {
  candidate_id: string
  nome: string
  cpf: string | null
  cargo: string | null
  /** Data de início do afastamento que alcança este mês (null = não afastado). */
  afastado_desde?: string | null
  /** Dias de afastamento dentro da competência (separados das faltas). */
  afastamento_dias: number
  /** Data do desligamento, quando a pessoa já saiu mas ainda pertence a este mês. */
  desligado_em?: string | null
  empresa_id: string | null
  empresa: string | null
  vinculo: 'contratado' | 'intermitente'
  dias_trabalhados: number
  /** Dias da competência em que a pessoa esteve de férias. */
  dias_ferias: number
  faltas: number
  /** null = a ficha ainda não respondeu */
  vale_transporte: boolean | null
  mensalidade_sindical: boolean | null
  gorjeta: number
  cargo_confianca: boolean | null
  insalubridade_20: boolean | null
  quebra_caixa_15: boolean | null
  /** como veio da ficha: "R$ 1.892,34" */
  salario: string | null
  comentario: string

  // ── Lançamentos aprovados do mês (0 = não houve) ──
  domingos: number
  feriados: number
  avarias: number
  adiantamento: number
  /** Soma dos estornos do mês (lançamento próprio, independente das avarias). */
  estorno: number
  horas_normais: number
  horas_50: number
  horas_100: number
  adicional_noturno: number
  gratificacao: number
  /** prêmios lançados no mês (não é o Prêmio Caju) */
  premio: number
  /** valor do adicional de cargo de confiança lançado no mês */
  confianca_valor: number
  /** valor da quebra de caixa lançada no mês (já com o desconto) */
  quebra_valor: number
  atrasos: number
}

export interface EmpresaOpcao { id: string; nome: string }

/** Só os lançamentos, para somar por colaborador sem repetir onze zeros. */
type Lancamentos = Pick<LinhaFechamento,
  'domingos' | 'feriados' | 'avarias' | 'adiantamento' | 'estorno' | 'horas_normais' | 'horas_50'
  | 'horas_100' | 'adicional_noturno' | 'gratificacao' | 'premio' | 'confianca_valor' | 'quebra_valor' | 'atrasos'>

/** "R$ 1.234,56" -> 1234.56 (o salario da ficha e texto). */
function paraNumero(v: string | null): number {
  if (!v) return 0
  return Number(String(v).replace(/[^0-9,.-]/g, '').replace(/\./g, '').replace(',', '.')) || 0
}

/**
 * Percentual do salario, com a MESMA regra da tela de lancamento: salario
 * abaixo de R$ 100 na ficha e valor/HORA (padrao do intermitente) e nao serve
 * de base — calcular sobre ele daria um adicional irrisorio e enganoso.
 */
function percentualDoSalario(salario: string | null, percentual: number): number {
  const base = paraNumero(salario)
  if (base < 100) return 0
  return Math.round(base * percentual * 100) / 100
}

function lancamentosZerados(): Lancamentos {
  return {
    domingos: 0, feriados: 0, avarias: 0, adiantamento: 0, estorno: 0, horas_normais: 0,
    horas_50: 0, horas_100: 0, adicional_noturno: 0, gratificacao: 0, premio: 0,
    confianca_valor: 0, quebra_valor: 0, atrasos: 0,
  }
}

/** Sim/Não da ficha: null quando ninguém respondeu ainda. */
function simNao(v: unknown): boolean | null {
  if (v === true || v === 'true') return true
  if (v === false || v === 'false') return false
  return null
}

/** dd/mm/aaaa sem passar por Date (evita o fuso trocar o dia). */
function dataBr(iso: string): string {
  const [a, m, d] = iso.slice(0, 10).split('-')
  return `${d}/${m}/${a}`
}

/**
 * Estagiário não entra na folha de pagamento (decisão do dono, 03/11/2026):
 * não tem dias lançados nem vale-transporte, e aparecia todo mês com zero,
 * virando ruído em quem confere "quem não trabalhou".
 */
function ehEstagiario(cargo: string | null | undefined): boolean {
  return /estagi/i.test(cargo ?? '')
}

export async function montarFechamento(competencia: string): Promise<{
  linhas: LinhaFechamento[]
  empresas: EmpresaOpcao[]
  temFechamentoVt: boolean
  temFechamentoGorjeta: boolean
}> {
  const fim = fimDoMes(competencia)
  const supabase = await createSupabaseServiceClient()

  // Consultas simples e cruzamento em memória: embeds !inner do PostgREST já
  // falharam silenciosamente neste projeto.
  const [
    { data: apps }, { data: empresas }, { data: vtCiclo }, { data: gorjetaCiclo },
    { data: faltas }, { data: comentarios }, { data: feriasMes }, { data: afastamentos },
  ] = await Promise.all([
    supabase.from('applications')
      // Desligado também vem: quem saiu dentro do mês (ou depois dele) ainda
      // trabalhou o mês e tem faltas e lançamentos a fechar. Abaixo ele só
      // fica se a saída não for anterior à competência.
      .select('candidate_id, admission_form, admission_form_history, status, termination_data, terminated_at, company_docs')
      .in('status', ['contratado', 'em_contrato', 'aprovado', 'desligado'])
      .eq('is_latest', true),
    supabase.from('companies').select('id, apelido, razao_social'),
    supabase.from('vt_ciclos').select('id').eq('competencia', competencia).maybeSingle(),
    supabase.from('gorjeta_ciclos').select('id').eq('competencia', competencia).maybeSingle(),
    // Só falta INJUSTIFICADA entra na coluna de faltas. Afastamento é outra
    // coisa (benefício, não desconto) e tem coluna própria — antes os dois
    // caíam no mesmo número.
    supabase.from('absences')
      .select('candidate_id, days')
      .eq('kind', 'injustificada')
      .gte('absence_date', competencia).lte('absence_date', fim),
    supabase.from('fechamento_comentarios')
      .select('candidate_id, comentario').eq('competencia', competencia),
    // Férias que cruzam o mês: quem fecha a folha precisa ver quem esteve fora.
    supabase.from('vacations').select('candidate_id, start_date, end_date')
      .lte('start_date', fim).gte('end_date', competencia),
    // Afastamentos que alcançam o mês. Sem piso de data: afastamento em aberto
    // (contrato suspenso) começa num mês e segue valendo nos seguintes.
    supabase.from('absences').select('candidate_id, absence_date, days, em_aberto')
      .eq('kind', 'afastamento').lte('absence_date', fim),
  ])

  // Lançamentos do mês (avarias, horas extras, gratificação…): o fechamento
  // consolida o que já foi aprovado em cada tela, não pede para digitar de novo.
  const { data: ciclosLanc } = await supabase
    .from('folha_ciclos').select('id, tipo').eq('competencia', competencia)
  const idsLanc = (ciclosLanc ?? []).map(c => c.id as string)
  const tipoPorCiclo = new Map((ciclosLanc ?? []).map(c => [c.id as string, c.tipo as string]))

  const { data: itensLanc } = idsLanc.length
    ? await supabase.from('folha_itens')
        .select('ciclo_id, candidate_id, quantidade, quantidade2, quantidade3, quantidade4, quantidade5, valor')
        .in('ciclo_id', idsLanc)
    : { data: [] as Record<string, unknown>[] }

  const lancPorCand = new Map<string, Lancamentos>()
  for (const i of itensLanc ?? []) {
    const tipo = tipoPorCiclo.get(i.ciclo_id as string)
    if (!tipo) continue
    const id = i.candidate_id as string
    const atual = lancPorCand.get(id) ?? lancamentosZerados()
    const n = (v: unknown) => Number(v) || 0
    switch (tipo) {
      case 'avarias': atual.avarias += n(i.valor); break
      case 'adiantamento-salarial': atual.adiantamento += n(i.valor); break
      case 'estornos': atual.estorno += n(i.valor); break
      case 'gratificacao': atual.gratificacao += n(i.valor); break
      case 'premio': atual.premio += n(i.valor); break
      case 'cargo-confianca': atual.confianca_valor += n(i.valor); break
      case 'quebra-caixa': atual.quebra_valor += n(i.valor); break
      case 'domingos-feriados':
        atual.domingos += n(i.quantidade)
        atual.feriados += n(i.quantidade2)
        break
      case 'horas-extras':
        atual.adicional_noturno += n(i.quantidade)
        atual.horas_50 += n(i.quantidade2)
        atual.horas_100 += n(i.quantidade3)
        atual.horas_normais += n(i.quantidade4)
        atual.atrasos += n(i.quantidade5)
        break
    }
    lancPorCand.set(id, atual)
  }

  const [{ data: vtItens }, { data: gorjetaItens }] = await Promise.all([
    vtCiclo?.id
      ? supabase.from('vt_itens').select('candidate_id, dias').eq('ciclo_id', vtCiclo.id)
      : Promise.resolve({ data: [] as { candidate_id: string; dias: number }[] }),
    gorjetaCiclo?.id
      ? supabase.from('gorjeta_itens').select('candidate_id, valor').eq('ciclo_id', gorjetaCiclo.id)
      : Promise.resolve({ data: [] as { candidate_id: string; valor: number }[] }),
  ])

  const appsList = apps ?? []
  /**
   * Desde quando cada pessoa está afastada, quando o afastamento alcança este
   * mês. Vira o comentário da linha: quem fecha a folha precisa ver no papel
   * por que a pessoa não tem dias — antes isso era digitado à mão e, no caso
   * de um contrato suspenso, ficava só na memória de quem lançou.
   */
  const afastadoDesde = new Map<string, string>()
  /** Dias de afastamento DENTRO do mês — a coluna própria na folha. */
  const afastamentoDiasPorCand = new Map<string, number>()
  for (const a of afastamentos ?? []) {
    const inicio = String(a.absence_date)
    const dias = Math.max(1, Number(a.days) || 1)
    const terminaEm = a.em_aberto === true
      ? '9999-12-31'
      : (() => { const d = new Date(inicio + 'T00:00:00'); d.setDate(d.getDate() + dias - 1); return d.toISOString().slice(0, 10) })()
    if (terminaEm < competencia) continue   // acabou antes do mês
    const cand = a.candidate_id as string
    const atual = afastadoDesde.get(cand)
    if (!atual || inicio < atual) afastadoDesde.set(cand, inicio)

    // Interseção do afastamento com a competência, em dias.
    const de = inicio > competencia ? inicio : competencia
    const ate = terminaEm < fim ? terminaEm : fim
    if (de <= ate) {
      const qtd = Math.round(
        (new Date(ate + 'T00:00:00').getTime() - new Date(de + 'T00:00:00').getTime()) / 86400000,
      ) + 1
      afastamentoDiasPorCand.set(cand, (afastamentoDiasPorCand.get(cand) ?? 0) + qtd)
    }
  }

  const candIds = appsList.map(a => a.candidate_id as string).filter(Boolean)
  const { data: cands } = candIds.length
    ? await supabase.from('candidates').select('id, full_name, cpf, deleted_at').in('id', candIds)
    : { data: [] as { id: string; full_name: string; cpf: string | null; deleted_at: string | null }[] }

  const candPorId = new Map((cands ?? []).map(c => [c.id as string, c]))

  // Aumentos de salário: a ficha guarda o valor da admissão, então sem isto a
  // folha calcularia insalubridade e cargo de confiança sobre salário vencido.
  const { data: aumentos } = candIds.length
    ? await supabase.from('salary_raises')
        .select('candidate_id, raise_date, new_value').in('candidate_id', candIds)
    : { data: [] as { candidate_id: string; raise_date: string; new_value: number }[] }
  const aumentosPorCand = agruparAumentos(aumentos)

  const empresaPorId = new Map(
    (empresas ?? []).map(e => [e.id as string, (e.apelido as string) || (e.razao_social as string) || '—']),
  )
  const diasPorCand = new Map((vtItens ?? []).map(i => [i.candidate_id as string, Number(i.dias) || 0]))
  const gorjetaPorCand = new Map((gorjetaItens ?? []).map(i => [i.candidate_id as string, Number(i.valor) || 0]))
  const comentarioPorCand = new Map((comentarios ?? []).map(c => [c.candidate_id as string, c.comentario as string]))

  const faltasPorCand = new Map<string, number>()
  for (const f of faltas ?? []) {
    const id = f.candidate_id as string
    faltasPorCand.set(id, (faltasPorCand.get(id) ?? 0) + (Number(f.days) || 1))
  }

  const feriasPorCand = new Map<string, { inicio: string; fim: string }[]>()
  for (const f of feriasMes ?? []) {
    const k = f.candidate_id as string
    const lista = feriasPorCand.get(k) ?? []
    lista.push({ inicio: String(f.start_date), fim: String(f.end_date) })
    feriasPorCand.set(k, lista)
  }

  const linhas: LinhaFechamento[] = appsList
    .map(a => {
      const c = candPorId.get(a.candidate_id as string)
      if (!c || c.deleted_at) return null

      // A ficha do MÊS, não a de hoje: quem foi transferido de empresa tem
      // ficha nova (empresa nova, admissão nova) e sumiria dos meses anteriores.
      const af = fichaDaCompetencia(a, fim)
      if (foraDaCompetencia(a, fim)) return null

      // Desligado: entra no mês em que saiu (e nos anteriores, se o mês for
      // fechado depois da saída). Antes ficava de fora de tudo, e as faltas de
      // quem saiu no meio do mês nunca chegavam à folha (out/2026: 5 dias de
      // duas pessoas). O dia da saída é o fim do aviso prévio quando houve
      // aviso (ver `diaDoDesligamento`). Sem data nenhuma não dá para saber o
      // mês: fora.
      let desligadoEm: string | null = null
      if (a.status === 'desligado') {
        const saida = diaDoDesligamento(a)
        if (!saida || saida < competencia) return null
        desligadoEm = saida
      }

      // Estagiário fica de fora da folha inteira — inclusive do que é aprovado.
      if (ehEstagiario(String(af?.function_title ?? ''))) return null

      // Sem data de admissão a pessoa ainda está em contratação: não há mês
      // trabalhado para fechar. E quem foi admitido DEPOIS do mês também não
      // entra no período.
      const admissao = String(af?.admission_date ?? '').trim()
      if (!/^\d{4}-\d{2}-\d{2}$/.test(admissao)) return null
      if (admissao > fim) return null

      const id = a.candidate_id as string
      const empresaId = String(af?.selected_company_id ?? '')
      // O salário daquele mês: aumento posterior não reescreve o passado.
      const salario = salarioVigente(String(af?.salary ?? '').trim() || null, aumentosPorCand.get(id), fim)
      const confianca = simNao(af?.cargo_confianca)
      const lanc = { ...(lancPorCand.get(id) ?? lancamentosZerados()) }

      // Cargo de confiança é regra fixa do cargo — 40% do salário da ficha, sem
      // nada para digitar (a tela de lançamento só mostra a conta). Enquanto
      // ninguém abrisse o lançamento do mês, o fechamento somava zero e a folha
      // saía sem o adicional, mesmo com a ficha dizendo "Sim". A conta vale
      // aqui também; lançamento aprovado continua mandando.
      if (confianca === true && lanc.confianca_valor === 0) {
        lanc.confianca_valor = percentualDoSalario(salario, LANCAMENTOS['cargo-confianca'].percentualSalario ?? 0)
      }

      return {
        candidate_id: id,
        nome: c.full_name,
        cpf: String(c.cpf ?? '').replace(/\D/g, '') || null,
        cargo: String(af?.function_title ?? '').trim() || null,
        empresa_id: empresaId || null,
        empresa: empresaPorId.get(empresaId) ?? null,
        // Desligar troca o status e o vínculo de antes não fica guardado. Para
        // quem já saiu, vale o mesmo sinal que o resto da folha usa: salário
        // abaixo de R$ 100 na ficha é valor/hora, o padrão do intermitente.
        // Ficha sem salário: decide o contrato intermitente anexado.
        vinculo: (desligadoEm
          ? (paraNumero(salario) > 0
              ? paraNumero(salario) < 100
              : !!(a.company_docs as Record<string, { files?: unknown[] }> | null)?.contrato_intermitente?.files?.length)
          : vinculoDaCompetencia(a, fim) === 'aprovado') ? ('intermitente' as const) : ('contratado' as const),
        dias_trabalhados: diasPorCand.get(id) ?? 0,
        dias_ferias: diasDeFeriasNoPeriodo(feriasPorCand.get(id) ?? [], competencia, fim),
        faltas: faltasPorCand.get(id) ?? 0,
        vale_transporte: simNao(af?.transport_benefit),
        mensalidade_sindical: simNao(af?.union_dues),
        gorjeta: gorjetaPorCand.get(id) ?? 0,
        cargo_confianca: confianca,
        insalubridade_20: simNao(af?.insalubridade_20),
        quebra_caixa_15: simNao(af?.quebra_caixa_15),
        salario,
        afastado_desde: afastadoDesde.get(id) ?? null,
        afastamento_dias: afastamentoDiasPorCand.get(id) ?? 0,
        desligado_em: desligadoEm,
        // Comentário digitado manda; sem ele, a folha já sai dizendo desde
        // quando a pessoa está afastada e quando saiu.
        comentario: comentarioPorCand.get(id)
          ?? [
            afastadoDesde.has(id) ? `Afastado desde ${dataBr(afastadoDesde.get(id)!)}` : '',
            desligadoEm ? `Desligado em ${dataBr(desligadoEm)}` : '',
          ].filter(Boolean).join(' · '),
        ...lanc,
      }
    })
    .filter(Boolean) as LinhaFechamento[]

  linhas.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))

  const empresasOpcoes: EmpresaOpcao[] = Array.from(
    new Map(linhas.filter(l => l.empresa_id).map(l => [l.empresa_id as string, l.empresa ?? '—'])).entries(),
  ).map(([id, nome]) => ({ id, nome })).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))

  return {
    linhas,
    empresas: empresasOpcoes,
    temFechamentoVt: !!vtCiclo?.id,
    temFechamentoGorjeta: !!gorjetaCiclo?.id,
  }
}
