import { requireAnyRole } from '@/lib/auth-guard'
import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { mesPadraoFolha } from '@/lib/competencia'
import { fichaDaCompetencia, foraDaCompetencia, vinculoDaCompetencia } from '@/lib/ficha-competencia'
import { somarDias } from '@/lib/aviso-previo'
import { contratosEncerrados } from '@/lib/contrato-anterior'
import { diaDoDesligamento } from '@/lib/desligamento'
import { contarFaltas, datasDaFalta } from '@/lib/faltas-aprovadas'
import { FaltasClient, LinhaFalta, EmpresaOpcao } from './faltas-client'

export const dynamic = 'force-dynamic'

/** A hora em que a página leu as faltas: é a que a aprovação grava. */
function agoraIso(): string {
  return new Date().toISOString()
}

/** Último dia do mês (yyyy-mm-dd). */
function fimDoMes(competencia: string): string {
  const [ano, mes] = competencia.split('-').map(Number)
  const ultimo = new Date(ano, mes, 0).getDate()
  return `${ano}-${String(mes).padStart(2, '0')}-${String(ultimo).padStart(2, '0')}`
}

export default async function FaltasPage({
  searchParams,
}: {
  searchParams: Promise<{ competencia?: string }>
}) {
  await requireAnyRole(['master', 'gestor_rh'])
  const sp = await searchParams

  const competencia = /^\d{4}-\d{2}-01$/.test(sp.competencia ?? '')
    ? (sp.competencia as string)
    : mesPadraoFolha()
  const fim = fimDoMes(competencia)

  const supabase = await createSupabaseServiceClient()
  // Antes das consultas: o que for lançado depois daqui não foi visto nesta tela.
  const lidoEm = agoraIso()

  // Consultas simples e cruzamento em memória (embeds !inner do PostgREST já
  // falharam silenciosamente neste projeto).
  const [{ data: apps }, { data: empresas }, { data: faltas }, { data: afastamentos }, { data: ferias }, { data: ciclo }] = await Promise.all([
    supabase.from('applications')
      // Desligado também entra: a falta dele continua existindo no mês em que
      // ainda trabalhava, e sumir da tela ao desligar escondia o lançamento de
      // meses fechados. Abaixo ele só fica na lista se tiver falta no mês.
      .select('candidate_id, admission_form, admission_form_history, status, termination_data, terminated_at')
      .in('status', ['contratado', 'em_contrato', 'aprovado', 'desligado'])
      .eq('is_latest', true),
    supabase.from('companies').select('id, apelido, razao_social'),
    supabase.from('absences')
      .select('id, candidate_id, absence_date, days, kind, comment, em_aberto, created_at')
      .gte('absence_date', competencia).lte('absence_date', fim)
      .order('absence_date'),
    // Afastamento que começou antes e ainda alcança o mês, e férias: nesses
    // dias o RHiD pode marcar falta sem que seja divergência.
    supabase.from('absences').select('candidate_id, absence_date, days, em_aberto')
      .eq('kind', 'afastamento').lt('absence_date', competencia),
    supabase.from('vacations').select('candidate_id, start_date, end_date')
      .lte('start_date', fim).gte('end_date', competencia),
    // Aprovação das faltas do mês (conferidas contra o RHiD).
    supabase.from('folha_ciclos').select('id, aprovado_por, aprovado_em, total_qtd, total_qtd2')
      .eq('tipo', 'faltas').eq('competencia', competencia).maybeSingle(),
  ])

  /** Datas de um intervalo, recortadas ao mês. */
  const diasEntre = (ini: string, ult: string): string[] => {
    const out: string[] = []
    let d = ini < competencia ? competencia : ini
    const ate = ult > fim ? fim : ult
    for (let i = 0; d <= ate && i < 31; i++, d = somarDias(d, 1)) out.push(d)
    return out
  }
  // Dias de falta injustificada (o que o RHiD deve mostrar) e dias em que a
  // pessoa estava fora com motivo (o RHiD pode marcar falta sem divergir).
  const injustificadas = new Map<string, Set<string>>()
  const cobertos = new Map<string, Set<string>>()
  const marcar = (mapa: Map<string, Set<string>>, id: string, datas: string[]) => {
    const set = mapa.get(id) ?? new Set<string>()
    datas.forEach(d => set.add(d))
    mapa.set(id, set)
  }
  for (const f of faltas ?? []) {
    const ini = f.absence_date as string
    const afastamento = (f.kind as string) === 'afastamento'
    const ult = afastamento && f.em_aberto ? fim : somarDias(ini, Math.max(1, Number(f.days) || 1) - 1)
    marcar(afastamento ? cobertos : injustificadas, f.candidate_id as string, diasEntre(ini, ult))
  }
  for (const a of afastamentos ?? []) {
    const ini = a.absence_date as string
    const ult = a.em_aberto ? fim : somarDias(ini, Math.max(1, Number(a.days) || 1) - 1)
    if (ult >= competencia) marcar(cobertos, a.candidate_id as string, diasEntre(ini, ult))
  }
  for (const v of ferias ?? []) {
    marcar(cobertos, v.candidate_id as string, diasEntre(v.start_date as string, v.end_date as string))
  }

  const appsList = apps ?? []
  const candIds = appsList.map(a => a.candidate_id as string).filter(Boolean)

  const { data: cands } = candIds.length
    ? await supabase.from('candidates').select('id, full_name, cpf, deleted_at').in('id', candIds)
    : { data: [] as { id: string; full_name: string; cpf: string | null; deleted_at: string | null }[] }

  const candPorId = new Map((cands ?? []).map(c => [c.id as string, c]))
  const empresaPorId = new Map(
    (empresas ?? []).map(e => [e.id as string, (e.apelido as string) || (e.razao_social as string) || '—']),
  )

  // Faltas do mês agrupadas por colaborador.
  const porCandidato = new Map<string, { dias: number; registros: number; datas: string[]; kinds: Set<string> }>()
  for (const f of faltas ?? []) {
    const id = f.candidate_id as string
    const atual = porCandidato.get(id) ?? { dias: 0, registros: 0, datas: [], kinds: new Set<string>() }
    atual.dias += Number(f.days) || 1
    atual.registros += 1
    // Cada dia da falta, não só o primeiro do registro (afastamento mostra o início).
    atual.datas.push(...((f.kind as string) === 'afastamento'
      ? [f.absence_date as string]
      : datasDaFalta(f.absence_date as string, Number(f.days) || 1)))
    atual.kinds.add((f.kind as string) || 'injustificada')
    porCandidato.set(id, atual)
  }

  const linhas: LinhaFalta[] = appsList
    .map(a => {
      const c = candPorId.get(a.candidate_id as string)
      if (!c || c.deleted_at) return null
      // A ficha do MÊS, não a de hoje: quem foi transferido de empresa tem
      // ficha nova (empresa nova, admissão nova) e sumiria dos meses anteriores.
      const af = fichaDaCompetencia(a, fim)
      const empresaId = String(af?.selected_company_id ?? '')
      const id = a.candidate_id as string
      const reg = porCandidato.get(id)
      if (!reg && foraDaCompetencia(a, fim)) return null

      // Quem já foi desligado só aparece no mês em que tem falta lançada (ou
      // se o desligamento é posterior à competência): a lista é de quem está
      // na folha do mês, não um arquivo de ex-colaboradores.
      // Depois da saída o RHiD pode acusar falta: não é divergência.
      let posSaida: string[] = []
      if (a.status === 'desligado') {
        // Último dia trabalhado: no aviso prévio é o fim do aviso, não o início.
        const saida = diaDoDesligamento(a) ?? ''
        const aindaNoMes = saida !== '' && saida >= competencia
        if (!reg && !aindaNoMes) return null
        if (aindaNoMes && saida < fim) posSaida = diasEntre(somarDias(saida, 1), fim)
      }
      // Entre a saída de uma empresa e a admissão na outra também não se trabalha.
      for (const h of contratosEncerrados(a.admission_form_history)) {
        if (!h.transferida_em) continue
        posSaida.push(...diasEntre(somarDias(h.desligada_em!, 1), somarDias(h.transferida_em, -1)))
      }

      return {
        candidate_id: id,
        nome: c.full_name,
        cpf: String(c.cpf ?? '').replace(/\D/g, '') || null,
        cargo: String(af?.function_title ?? '').trim() || null,
        empresa_id: empresaId || null,
        empresa: empresaPorId.get(empresaId) ?? null,
        vinculo: vinculoDaCompetencia(a, fim) === 'aprovado' ? ('intermitente' as const) : ('contratado' as const),
        desligado: a.status === 'desligado',
        dias: reg?.dias ?? 0,
        registros: reg?.registros ?? 0,
        datas: reg ? Array.from(new Set(reg.datas)).sort() : [],
        tipos: reg ? Array.from(reg.kinds) : [],
        datasInjustificadas: Array.from(injustificadas.get(id) ?? []).sort(),
        datasCobertas: Array.from(new Set([...(cobertos.get(id) ?? []), ...posSaida])).sort(),
        // Cargo de confiança não bate ponto: falta informada à mão, sem RHiD.
        confianca: af?.cargo_confianca === true || af?.cargo_confianca === 'true',
      }
    })
    .filter(Boolean) as LinhaFalta[]

  linhas.sort((a, b) => b.dias - a.dias || a.nome.localeCompare(b.nome, 'pt-BR'))

  const empresasOpcoes: EmpresaOpcao[] = Array.from(
    new Map(linhas.filter(l => l.empresa_id).map(l => [l.empresa_id as string, l.empresa ?? '—'])).entries(),
  ).map(([id, nome]) => ({ id, nome })).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))

  // Números informados à mão (cargo de confiança) na aprovação do mês.
  const manualAprovado: Record<string, number> = {}
  if (ciclo?.id) {
    const confiancaIds = new Set(linhas.filter(l => l.confianca).map(l => l.candidate_id))
    const { data: itensAprovados } = await supabase.from('folha_itens')
      .select('candidate_id, quantidade2').eq('ciclo_id', ciclo.id)
    for (const i of itensAprovados ?? []) {
      if (confiancaIds.has(i.candidate_id as string)) manualAprovado[i.candidate_id as string] = Number(i.quantidade2) || 0
    }
  }

  // Falta lançada depois da aprovação do mês: ainda não conta nas férias nem
  // no relatório. A tela avisa para reaprovar.
  // Mesma conta da ficha (por pessoa, sem repetir data): o número daqui tem
  // de bater com o "aguardando aprovação" de lá.
  let aposAprovacao = 0
  if (ciclo?.aprovado_em) {
    const aprovacoes = { [competencia.slice(0, 7)]: ciclo.aprovado_em as string }
    const porPessoa = new Map<string, { id: string; inicio: string; dias: number; criadoEm: string }[]>()
    for (const f of faltas ?? []) {
      if ((f.kind as string) === 'afastamento') continue
      const lista = porPessoa.get(f.candidate_id as string) ?? []
      lista.push({ id: f.id as string, inicio: f.absence_date as string, dias: Number(f.days) || 1, criadoEm: f.created_at as string })
      porPessoa.set(f.candidate_id as string, lista)
    }
    for (const lista of porPessoa.values()) aposAprovacao += contarFaltas(lista, aprovacoes).pendentes
  }

  return (
    <FaltasClient key={competencia} manualAprovado={manualAprovado} competencia={competencia} linhas={linhas} empresas={empresasOpcoes}
      aposAprovacao={aposAprovacao} lidoEm={lidoEm}
      aprovacao={ciclo ? {
        aprovado_por: (ciclo.aprovado_por as string) ?? null,
        aprovado_em: ciclo.aprovado_em as string,
        dias: Number(ciclo.total_qtd) || 0,
        dias_rhid: Number(ciclo.total_qtd2) || 0,
      } : null} />
  )
}
