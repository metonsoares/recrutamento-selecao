import { requirePermission } from '@/lib/auth-guard'
import { countFichaPending, countCompanyPending } from '@/lib/doc-pendency'
import { assinarUrlsDeArquivos } from '@/lib/arquivo-assinado-servidor'
import { createSupabaseServiceClient } from '@/lib/supabase-server'
import Link from 'next/link'
import { UserCheck, ArrowLeft, Users } from 'lucide-react'
import { ContratadosTable } from './contratados-table'
import { emAvisoPrevio } from '@/lib/aviso-previo'
import { getGrantedPerms } from '@/lib/permissions-server'
import { CAMPOS_RELATORIO } from '@/lib/relatorio-contratados'

export const dynamic = 'force-dynamic'

export default async function ContratadosPage() {
  const role = await requirePermission('colaboradores.ver')
  // O selo de aviso prévio é só para quem cuida de desligamento.
  const podeVerAviso = role === 'master' || role === 'gestor_rh'
  // Autorização é o requirePermission acima; o client de serviço libera a
  // remoção da policy ALL/authenticated/true das tabelas lidas aqui.
  const supabase = await createSupabaseServiceClient()

  // Busca candidatos com latest_application
  const { data: candidates } = await supabase
    .from('candidates')
    .select(`
      id, full_name, phone, email, city, created_at,
      applications!latest_application_id (
        id, status, created_at, final_score, culture_score, admission_form, company_docs,
        aviso_previo_ate,
        jobs ( title )
      )
    `)
    .is('deleted_at', null)
    .order('created_at', { ascending: false })

  type AppRow = {
    id: string
    status: string
    created_at: string
    final_score: number | null
    culture_score: number | null
    aviso_previo_ate: string | null
    admission_form: {
      selected_company_id?: string; function_title?: string
      docs?: Record<string, unknown>; children_count?: string; alimony?: boolean | null
    } | null
    company_docs: Record<string, { not_applicable?: boolean; files?: unknown[] }> | null
    jobs: { title: string } | { title: string }[] | null
  }

  type CandidateRow = {
    id: string
    full_name: string
    phone: string | null
    email: string | null
    city: string | null
    created_at: string
    applications: AppRow | AppRow[] | null
  }

  const rows = (candidates || []) as CandidateRow[]

  function getApp(c: CandidateRow): AppRow | null {
    if (!c.applications) return null
    return Array.isArray(c.applications) ? c.applications[0] : c.applications
  }

  function getJobTitle(app: AppRow | null): string {
    if (!app?.jobs) return '—'
    const j = Array.isArray(app.jobs) ? app.jobs[0] : app.jobs
    return j?.title || '—'
  }

  // Filtra contratados
  const contratados = rows.filter(c => getApp(c)?.status === 'contratado')

  // Mapa de empresas (id → apelido / razão social)
  const service = await createSupabaseServiceClient()
  const { data: companiesData } = await service
    .from('companies')
    .select('id, apelido, razao_social')
  const companyMap: Record<string, string> = {}
  for (const co of companiesData || []) {
    companyMap[co.id] = co.apelido || co.razao_social || 'Empresa'
  }

  // Busca fotos (file_upload) das candidaturas dos contratados
  const appIds = contratados.map(c => getApp(c)?.id).filter(Boolean) as string[]
  const photoMap: Record<string, string> = {}

  if (appIds.length > 0) {
    const { data: fileQuestions } = await supabase
      .from('form_questions')
      .select('id')
      .eq('field_type', 'file_upload')

    const fileQuestionIds = (fileQuestions ?? []).map(q => q.id)

    if (fileQuestionIds.length > 0) {
      const { data: photoAnswers } = await supabase
        .from('form_answers')
        .select('application_id, answer_text')
        .in('application_id', appIds)
        .in('question_id', fileQuestionIds)

      for (const pa of photoAnswers || []) {
        if (!photoMap[pa.application_id] && pa.answer_text) {
          const url = pa.answer_text.replace(/^"|"$/g, '')
          if (url.startsWith('http')) photoMap[pa.application_id] = url
        }
      }
      // O bucket das fotos não é público: o `next/image` só consegue buscar a
      // imagem por URL assinada (o otimizador vai ao Storage sem os cookies).
      const assinadas = await assinarUrlsDeArquivos(Object.values(photoMap))
      for (const [appId, url] of Object.entries(photoMap)) {
        if (assinadas[url]) photoMap[appId] = assinadas[url]
      }
    }
  }

  /**
   * "Ok" só quando não falta NADA: ficha de admissão e documentos da empresa.
   * Olhando só os documentos da empresa, quem tinha 6 pendências na ficha
   * aparecia como em dia — e a lista contradizia a própria ficha.
   */
  function getPendencia(app: AppRow | null): 'ok' | 'pendente' {
    if (!app) return 'pendente'
    const pendentes = countFichaPending(app.admission_form ?? null) + countCompanyPending(app.company_docs)
    return pendentes === 0 ? 'ok' : 'pendente'
  }

  // Monta rows serializáveis para o Client Component
  const tableRows = contratados.map(c => {
    const app = getApp(c)
    const companyId = app?.admission_form?.selected_company_id
    return {
      id: c.id,
      full_name: c.full_name,
      phone: c.phone,
      email: c.email,
      city: c.city,
      created_at: c.created_at,
      appId: app?.id ?? null,
      appStatus: app?.status ?? null,
      finalScore: app?.final_score ?? null,
      jobTitle: app?.admission_form?.function_title || getJobTitle(app),
      companyName: companyId ? (companyMap[companyId] ?? null) : null,
      photoUrl: app ? (photoMap[app.id] ?? null) : null,
      pendencia: getPendencia(app),
      // Null quando não há aviso, quando ele já venceu, ou para quem não pode ver.
      avisoAte: podeVerAviso && emAvisoPrevio({ status: app?.status, aviso_previo_ate: app?.aviso_previo_ate })
        ? app?.aviso_previo_ate ?? null
        : null,
    }
  })

  // Lista de empresas presentes nos contratados (para o filtro)
  const companyOptions = Array.from(
    new Set(tableRows.map(r => r.companyName).filter(Boolean) as string[])
  ).sort((a, b) => a.localeCompare(b, 'pt-BR'))

  // Relatório (botão Exportar): empresas com id, e só os campos que este
  // perfil pode ver — CPF, salário, banco… seguem a permissão da aba da ficha.
  const idsComContratado = new Set(
    contratados.map(c => getApp(c)?.admission_form?.selected_company_id).filter(Boolean) as string[],
  )
  const empresasRelatorio = [...idsComContratado]
    .map(id => ({ id, nome: companyMap[id] ?? 'Empresa' }))
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
  const perms = await getGrantedPerms(role)
  const camposPermitidos = CAMPOS_RELATORIO.filter(c => !c.perm || perms.has(c.perm)).map(c => c.key)

  return (
    <div className="p-4 sm:p-6 max-w-5xl mx-auto space-y-6">

      {/* Cabeçalho */}
      <div className="flex items-center gap-3">
        <Link
          href="/admin/candidatos"
          className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
        </Link>
        <div className="flex items-center gap-2">
          <UserCheck className="w-6 h-6 text-emerald-600" />
          <div>
            <h1 className="text-xl font-bold text-gray-900">Contratados</h1>
            <p className="text-sm text-muted-foreground">
              {contratados.length} candidato{contratados.length !== 1 ? 's' : ''} contratado{contratados.length !== 1 ? 's' : ''}
            </p>
          </div>
        </div>
      </div>

      {/* Estado vazio */}
      {contratados.length === 0 && (
        <div className="flex flex-col items-center justify-center py-20 text-center gap-4">
          <div className="w-16 h-16 rounded-full bg-gray-100 flex items-center justify-center">
            <Users className="w-8 h-8 text-gray-300" />
          </div>
          <div>
            <p className="font-medium text-gray-600">Nenhum contratado ainda</p>
            <p className="text-sm text-muted-foreground mt-1">
              Candidatos com status &ldquo;Contratado&rdquo; aparecem aqui.
            </p>
          </div>
          <Link
            href="/admin/candidatos"
            className="text-sm text-primary underline underline-offset-2"
          >
            Ver todos os candidatos
          </Link>
        </div>
      )}

      {/* Tabela */}
      {contratados.length > 0 && (
        <ContratadosTable
          rows={tableRows}
          companyOptions={companyOptions}
          empresasRelatorio={empresasRelatorio}
          camposPermitidos={camposPermitidos}
        />
      )}
    </div>
  )
}
