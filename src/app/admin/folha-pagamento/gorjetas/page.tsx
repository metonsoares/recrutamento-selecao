import { requireMaster } from '@/lib/auth-guard'
import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { fichaDaCompetencia, foraDaCompetencia, vinculoDaCompetencia } from '@/lib/ficha-competencia'
import { fimDoMes, mesPadraoFolha } from '@/lib/competencia'
import { GorjetasClient, LinhaGorjeta, EmpresaOpcao, PagamentoGorjeta } from './gorjetas-client'

export const dynamic = 'force-dynamic'

export default async function GorjetasPage({
  searchParams,
}: {
  searchParams: Promise<{ competencia?: string }>
}) {
  await requireMaster()
  const sp = await searchParams

  const competencia = /^\d{4}-\d{2}-01$/.test(sp.competencia ?? '')
    ? (sp.competencia as string)
    : mesPadraoFolha()

  // Último dia da competência: é ele que diz qual ficha valia no mês.
  const fim = fimDoMes(competencia)

  const supabase = await createSupabaseServiceClient()

  const [{ data: apps }, { data: empresas }, { data: ciclo }] = await Promise.all([
    // Só CONTRATADO recebe gorjeta: quem está "em contrato" (experiência) e o
    // intermitente ficam de fora — regra do dono, e é o que a prática já diz
    // (nenhum lançamento de gorjeta existente é de outro vínculo).
    supabase.from('applications')
      .select('candidate_id, admission_form, admission_form_history, status')
      .in('status', ['contratado', 'aprovado'])
      .eq('is_latest', true),
    supabase.from('companies').select('id, apelido, razao_social').order('apelido'),
    supabase.from('gorjeta_ciclos').select('*').eq('competencia', competencia).maybeSingle(),
  ])

  // Vínculo do MÊS: quem mudou de contratado para intermitente (ou o contrário).
  const appsList = (apps ?? []).filter(a => vinculoDaCompetencia(a, fim) === 'contratado')
  const candIds = appsList.map(a => a.candidate_id as string).filter(Boolean)

  const { data: cands } = candIds.length
    ? await supabase.from('candidates').select('id, full_name, cpf, deleted_at').in('id', candIds)
    : { data: [] as { id: string; full_name: string; cpf: string | null; deleted_at: string | null }[] }

  // Peso por colaborador (vem da função, não muda a cada mês) e os DIAS
  // TRABALHADOS do mês, reaproveitados do registro do Vale transporte para o
  // dono não precisar digitar a mesma informação duas vezes.
  const [{ data: pesosData }, { data: cicloVt }] = await Promise.all([
    supabase.from('gorjeta_pesos').select('candidate_id, peso'),
    supabase.from('vt_ciclos').select('id').eq('competencia', competencia).maybeSingle(),
  ])
  const { data: diasVt } = cicloVt?.id
    ? await supabase.from('vt_itens').select('candidate_id, dias').eq('ciclo_id', cicloVt.id)
    : { data: [] as { candidate_id: string; dias: number }[] }

  const pesos: Record<string, number> = {}
  for (const p of pesosData ?? []) pesos[p.candidate_id as string] = Number(p.peso)
  const diasTrabalhados: Record<string, number> = {}
  for (const d of diasVt ?? []) diasTrabalhados[d.candidate_id as string] = Number(d.dias)

  // Histórico: consultas simples e cruzamento em memória (embeds !inner do
  // PostgREST já falharam silenciosamente neste projeto).
  const [{ data: todosCiclos }, { data: todosItens }] = await Promise.all([
    supabase.from('gorjeta_ciclos').select('id, competencia'),
    supabase.from('gorjeta_itens').select('ciclo_id, candidate_id, valor, peso, dias, fator'),
  ])
  const competenciaPorCiclo = new Map((todosCiclos ?? []).map(c => [c.id as string, c.competencia as string]))

  const historico: PagamentoGorjeta[] = (todosItens ?? [])
    .map(h => {
      const comp = competenciaPorCiclo.get(h.ciclo_id as string)
      if (!comp) return null
      return { candidate_id: h.candidate_id as string, competencia: comp, valor: Number(h.valor) }
    })
    .filter(Boolean) as PagamentoGorjeta[]

  const candPorId = new Map((cands ?? []).map(c => [c.id as string, c]))
  const empresaPorId = new Map(
    (empresas ?? []).map(e => [e.id as string, (e.apelido as string) || (e.razao_social as string) || '—']),
  )

  // Só entra quem tem "Gorjeta = Sim" na ficha do funcionário.
  const linhas: LinhaGorjeta[] = appsList
    .map(a => {
      const c = candPorId.get(a.candidate_id as string)
      if (!c || c.deleted_at) return null
      // A ficha do MÊS, não a de hoje: quem foi transferido de empresa tem
      // ficha nova (empresa nova, admissão nova) e sumiria dos meses anteriores.
      const af = fichaDaCompetencia(a, fim)
      if (foraDaCompetencia(a, fim)) return null
      const bruto = af?.gorjeta
      if (!(bruto === true || bruto === 'true')) return null

      const empresaId = String(af?.selected_company_id ?? '')
      return {
        candidate_id: a.candidate_id as string,
        nome: c.full_name,
        cpf: String(c.cpf ?? '').replace(/\D/g, '') || null,
        cargo: String(af?.function_title ?? '').trim() || null,
        empresa_id: empresaId || null,
        empresa: empresaPorId.get(empresaId) ?? null,
        vinculo: vinculoDaCompetencia(a, fim) === 'aprovado' ? ('intermitente' as const) : ('contratado' as const),
      }
    })
    .filter(Boolean) as LinhaGorjeta[]

  linhas.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))

  /**
   * Quem ainda não tem peso salvo entra com o peso MAIS USADO no próprio
   * cargo, não com 1. O peso vem da função e o dono não muda a cada mês: em
   * 01/12/2026 o Anderson (auxiliar de cozinha, recém-contratado) entrou com
   * 1 enquanto os 7 auxiliares de cozinha estavam com 0,7 — e levou mais
   * gorjeta que colegas com mais dias. Sem ninguém do cargo com peso salvo,
   * continua 1. É só sugestão: nada é gravado até alguém editar o peso.
   */
  const contagemPorCargo = new Map<string, Map<number, number>>()
  for (const l of linhas) {
    const peso = pesos[l.candidate_id]
    const cargo = (l.cargo ?? '').trim().toLowerCase()
    if (peso === undefined || !cargo) continue
    const porPeso = contagemPorCargo.get(cargo) ?? new Map<number, number>()
    porPeso.set(peso, (porPeso.get(peso) ?? 0) + 1)
    contagemPorCargo.set(cargo, porPeso)
  }
  for (const l of linhas) {
    if (pesos[l.candidate_id] !== undefined) continue
    const porPeso = contagemPorCargo.get((l.cargo ?? '').trim().toLowerCase())
    if (!porPeso) continue
    const [maisUsado] = [...porPeso.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]
    pesos[l.candidate_id] = maisUsado
  }

  const empresasOpcoes: EmpresaOpcao[] = Array.from(
    new Map(linhas.filter(l => l.empresa_id).map(l => [l.empresa_id as string, l.empresa ?? '—'])).entries(),
  ).map(([id, nome]) => ({ id, nome })).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))

  return (
    <GorjetasClient
      competencia={competencia}
      linhas={linhas}
      empresas={empresasOpcoes}
      historico={historico}
      pesos={pesos}
      diasTrabalhados={diasTrabalhados}
      cicloAprovado={ciclo ? {
        total: Number(ciclo.total),
        aprovado_por: (ciclo.aprovado_por as string) ?? null,
        total_apurado: Number(ciclo.total_apurado ?? 0),
        retencao_pct: Number(ciclo.retencao_pct ?? 0),
        descontos: Number(ciclo.descontos ?? 0),
        // O valor de cada um como foi aprovado: é ele que a tela mostra ao
        // reabrir o mês, em vez de recalcular e arriscar outro número.
        valores: Object.fromEntries(
          (todosItens ?? [])
            .filter(i => i.ciclo_id === ciclo.id)
            .map(i => [i.candidate_id as string, Number(i.valor)]),
        ),
        // Peso, dias e fator com que cada valor foi aprovado: a exportação do
        // mês fechado sai com eles, para a conta bater com o valor da linha.
        fatores: Object.fromEntries(
          (todosItens ?? [])
            .filter(i => i.ciclo_id === ciclo.id)
            .map(i => [i.candidate_id as string, {
              peso: Number(i.peso), dias: Number(i.dias), fator: Number(i.fator),
            }]),
        ),
      } : null}
    />
  )
}
