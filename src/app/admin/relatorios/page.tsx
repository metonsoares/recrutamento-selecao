import { requirePermission } from '@/lib/auth-guard'
import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { agruparAumentos, salarioVigente } from '@/lib/salario-vigente'
import { dataPura } from '@/lib/helpers'
import { nascimentosPorApp } from '@/lib/nascimento'
import { mapaDeAprovacoes } from '@/lib/faltas-aprovadas'
import {
  RelatoriosRh, ColaboradorRelatorio, EmpresaOpcao, FeriasRegistro, AdvertenciaRegistro,
  FolhaPontoRegistro, FaltaRegistro, AtestadoRegistro,
} from './relatorios-rh'

export default async function RelatoriosPage() {
  await requirePermission('relatorios.ver')
  // ── Relatórios de RH (salários, experiência, aniversariantes) ──────────────
  // Consultas simples e cruzamento em memória — embeds !inner do PostgREST já
  // falharam silenciosamente neste projeto.
  const service = await createSupabaseServiceClient()

  const [{ data: appsRh }, { data: empresasRh }] = await Promise.all([
    service.from('applications')
      .select('id, candidate_id, admission_form, status')
      .in('status', ['contratado', 'em_contrato', 'aprovado'])
      .eq('is_latest', true),
    service.from('companies').select('id, apelido, razao_social'),
  ])

  const appsRhList = appsRh ?? []
  const rhCandIds = appsRhList.map(a => a.candidate_id as string).filter(Boolean)
  const rhAppIds = appsRhList.map(a => a.id as string)

  const { data: rhCands } = rhCandIds.length
    ? await service.from('candidates').select('id, full_name, cpf, deleted_at').in('id', rhCandIds)
    : { data: [] as { id: string; full_name: string; cpf: string | null; deleted_at: string | null }[] }

  // Nascimento: mesma leitura do quadro do mês no Dashboard.
  const nascimentoPorApp = await nascimentosPorApp(service, rhAppIds)

  const rhCandPorId = new Map((rhCands ?? []).map(c => [c.id as string, c]))

  // O relatório mostra quanto a pessoa ganha HOJE: a ficha tem o salário da
  // admissão e os aumentos vivem em salary_raises.
  const { data: aumentosRh } = rhCandIds.length
    ? await service.from('salary_raises')
        .select('candidate_id, raise_date, new_value').in('candidate_id', rhCandIds)
    : { data: [] as { candidate_id: string; raise_date: string; new_value: number }[] }
  const aumentosPorCand = agruparAumentos(aumentosRh)
  const hoje = dataPura(new Date())
  const rhEmpresaPorId = new Map(
    (empresasRh ?? []).map(e => [e.id as string, (e.apelido as string) || (e.razao_social as string) || '—']),
  )

  const colaboradores: ColaboradorRelatorio[] = appsRhList
    .map(a => {
      const c = rhCandPorId.get(a.candidate_id as string)
      if (!c || c.deleted_at) return null
      const af = a.admission_form as Record<string, unknown> | null
      const empresaId = String(af?.selected_company_id ?? '')
      return {
        candidate_id: a.candidate_id as string,
        nome: c.full_name,
        cargo: String(af?.function_title ?? '').trim() || null,
        empresa_id: empresaId || null,
        empresa: rhEmpresaPorId.get(empresaId) ?? null,
        salario: salarioVigente(
          String(af?.salary ?? '').trim() || null,
          aumentosPorCand.get(a.candidate_id as string),
          hoje,
        ),
        admissao: String(af?.admission_date ?? '').trim() || null,
        contrato_experiencia: String(af?.trial_contract ?? '').trim() || null,
        nascimento: nascimentoPorApp.get(a.id as string) ?? null,
        vinculo: a.status === 'aprovado' ? ('intermitente' as const) : ('contratado' as const),
      }
    })
    .filter(Boolean) as ColaboradorRelatorio[]

  colaboradores.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))

  // Férias já gozadas ('historico') e agendadas ('solicitacao') dos ativos.
  // Consulta simples + cruzamento em memória: embeds !inner do PostgREST já
  // falharam silenciosamente neste projeto.
  const idsColab = colaboradores.map(c => c.candidate_id)
  const { data: feriasData } = idsColab.length
    ? await service.from('vacations')
        .select('candidate_id, start_date, end_date, kind')
        .in('candidate_id', idsColab)
        .order('start_date')
    : { data: [] as { candidate_id: string; start_date: string; end_date: string; kind: string }[] }

  const ferias: FeriasRegistro[] = (feriasData ?? []).map(f => ({
    candidate_id: f.candidate_id as string,
    inicio: f.start_date as string,
    fim: f.end_date as string,
    tipo: (f.kind as string) === 'solicitacao' ? 'solicitacao' : 'historico',
  }))

  // Advertências dos ativos, da mais recente para a mais antiga.
  const { data: advData } = idsColab.length
    ? await service.from('warnings')
        .select('id, candidate_id, occurred_at, reason, file_url, file_path, file_name')
        .in('candidate_id', idsColab)
        .order('occurred_at', { ascending: false })
    : { data: [] as Record<string, unknown>[] }

  const advertencias: AdvertenciaRegistro[] = (advData ?? []).map(a => ({
    id: a.id as string,
    candidate_id: a.candidate_id as string,
    data: (a.occurred_at as string) ?? null,
    motivo: (a.reason as string) ?? '',
    file_url: (a.file_url as string) ?? null,
    file_path: (a.file_path as string) ?? null,
    file_name: (a.file_name as string) ?? null,
  }))

  // Desligados: só a aba Folhas de ponto mostra (pedido do dono, 14/12/2026 —
  // a folha de quem saiu também precisa ser baixada). As outras abas seguem
  // falando só de quem está na ativa.
  const { data: appsDesl } = await service.from('applications')
    .select('id, candidate_id, admission_form')
    .eq('status', 'desligado')
    .eq('is_latest', true)
  const idsDeslCand = [...new Set((appsDesl ?? []).map(a => a.candidate_id as string).filter(Boolean))]
    .filter(id => !rhCandPorId.has(id))
  const { data: candsDesl } = idsDeslCand.length
    ? await service.from('candidates').select('id, full_name, deleted_at').in('id', idsDeslCand)
    : { data: [] as { id: string; full_name: string; deleted_at: string | null }[] }
  const candDeslPorId = new Map((candsDesl ?? []).map(c => [c.id as string, c]))

  const desligados: ColaboradorRelatorio[] = (appsDesl ?? [])
    .map(a => {
      const c = candDeslPorId.get(a.candidate_id as string)
      if (!c || c.deleted_at) return null
      const af = a.admission_form as Record<string, unknown> | null
      const empresaId = String(af?.selected_company_id ?? '')
      return {
        candidate_id: a.candidate_id as string,
        nome: c.full_name as string,
        cargo: String(af?.function_title ?? '').trim() || null,
        empresa_id: empresaId || null,
        empresa: rhEmpresaPorId.get(empresaId) ?? null,
        salario: null,
        admissao: String(af?.admission_date ?? '').trim() || null,
        contrato_experiencia: null,
        nascimento: null,
        vinculo: 'contratado' as const,
        desligado: true,
      }
    })
    .filter(Boolean) as ColaboradorRelatorio[]

  // Folhas de ponto anexadas na ficha (aba "Folhas de ponto"). Só os dados
  // da linha: o arquivo é assinado no clique ou no ZIP, nunca no render.
  const idsPonto = [...idsColab, ...desligados.map(d => d.candidate_id)]
  const { data: pontoData } = idsPonto.length
    ? await service.from('employee_files')
        .select('id, candidate_id, reference, file_url, file_path, file_name, created_at')
        .eq('kind', 'folha_ponto')
        .in('candidate_id', idsPonto)
        .order('created_at', { ascending: false })
        .range(0, 4999)
    : { data: [] as Record<string, unknown>[] }

  const folhasPonto: FolhaPontoRegistro[] = (pontoData ?? []).map(f => ({
    id: f.id as string,
    candidate_id: f.candidate_id as string,
    referencia: ((f.reference as string) ?? '').trim() || null,
    file_url: (f.file_url as string) ?? null,
    file_path: (f.file_path as string) ?? null,
    file_name: (f.file_name as string) ?? null,
    criado_em: f.created_at as string,
  }))

  // Faltas e atestados (abas próprias). Entram também os desligados: o
  // relatório é por período, e o mês de quem saiu ficaria com total menor.
  const [{ data: faltasData }, { data: atestadosData }, { data: ciclosFaltas, error: erroCiclosFaltas }] = idsPonto.length
    ? await Promise.all([
        service.from('absences')
          .select('id, candidate_id, absence_date, days, kind, em_aberto, comment, created_at')
          .in('candidate_id', idsPonto)
          .order('absence_date', { ascending: false })
          .range(0, 9999),
        service.from('medical_certificates')
          .select('id, candidate_id, certificate_date, comment, file_url, file_path, file_name')
          .in('candidate_id', idsPonto)
          .order('certificate_date', { ascending: false })
          .range(0, 9999),
        // Meses com faltas aprovadas em Folha → Faltas registradas: só essas contam.
        service.from('folha_ciclos').select('competencia, aprovado_em').eq('tipo', 'faltas'),
      ])
    : [{ data: [] as Record<string, unknown>[] }, { data: [] as Record<string, unknown>[] }, { data: [] as Record<string, unknown>[], error: null }]

  const faltas: FaltaRegistro[] = (faltasData ?? []).map(f => ({
    id: f.id as string,
    candidate_id: f.candidate_id as string,
    data: (f.absence_date as string) ?? null,
    dias: Number(f.days) || 0,
    tipo: (f.kind as string) === 'afastamento' ? 'afastamento' : 'injustificada',
    em_aberto: f.em_aberto === true,
    observacao: ((f.comment as string) ?? '').trim(),
    criado_em: (f.created_at as string) ?? null,
  }))

  const atestados: AtestadoRegistro[] = (atestadosData ?? []).map(a => ({
    id: a.id as string,
    candidate_id: a.candidate_id as string,
    data: (a.certificate_date as string) ?? null,
    observacao: ((a.comment as string) ?? '').trim(),
    file_url: (a.file_url as string) ?? null,
    file_path: (a.file_path as string) ?? null,
    file_name: (a.file_name as string) ?? null,
  }))

  const empresasOpcoes: EmpresaOpcao[] = Array.from(
    new Map([...colaboradores, ...desligados].filter(c => c.empresa_id).map(c => [c.empresa_id as string, c.empresa ?? '—'])).entries(),
  ).map(([id, nome]) => ({ id, nome })).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))

  return (
    <div className="p-4 sm:p-6 space-y-6 max-w-full overflow-x-hidden">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold">Relatórios</h1>
        <p className="text-muted-foreground text-sm mt-1">Quadro de pessoal: salários, contratos, aniversários, férias, advertências, folhas de ponto, faltas e atestados</p>
      </div>

      {/* Relatórios de RH */}
      <RelatoriosRh colaboradores={colaboradores} empresas={empresasOpcoes} ferias={ferias} advertencias={advertencias} folhasPonto={folhasPonto} desligados={desligados} faltas={faltas} atestados={atestados} aprovacoesFaltas={mapaDeAprovacoes(ciclosFaltas)} aprovacoesIndisponiveis={!!erroCiclosFaltas} />
    </div>
  )
}
