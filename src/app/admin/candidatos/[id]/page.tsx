import { createSupabaseServerClient, createSupabaseServiceClient } from '@/lib/supabase-server'
import { listarCargos } from '@/lib/cargos'
import { notFound } from 'next/navigation'
import Link from 'next/link'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { STATUS_LABELS, STATUS_COLORS, CandidateStatus, BackgroundCheckResult, AuxiliosCheckResult, Mind7CheckResult } from '@/types'
import { formatDate, formatDateTime, formatName, dataPura } from '@/lib/helpers'
import { salarioVigente } from '@/lib/salario-vigente'
import { CandidateActions } from './candidate-actions'
import { CandidateNotesEditor } from './notes-editor'
import { PhotoViewer, PhotoPlaceholder } from './photo-viewer'
import { DeleteCandidateSection } from './delete-candidate-section'
import { DesligarFuncionarioButton, CartaDesligamento } from './desligar-funcionario'
import { EditVagaButton } from './edit-vaga-button'
import { CandidateTabNav } from './candidate-tab-nav'
import { InviteInterviewButton } from './invite-interview-button'
import { NotifyRecruiterButton } from './notify-recruiter-button'
import { FichaAdmissaoForm, AdmissionFormData, CandidateAddress, CompanyOption } from './ficha-admissao/ficha-admissao-form'
import { contatosDeEmergencia } from '@/lib/contatos-emergencia'
import { DocumentosTab } from './documentos-tab'
import { marcaDoContrato } from '@/lib/contrato-vigente'
import { AdvertenciasTab } from './advertencias-tab'
import { DadosBancariosTab, BankData } from './dados-bancarios-tab'
import { ResumoColaborador } from './resumo-colaborador'
import { countFichaPending, countCompanyPending } from '@/lib/doc-pendency'
import { FeriasTab } from './ferias-tab'
import { mapaDeAprovacoes } from '@/lib/faltas-aprovadas'
import { AtestadosTab } from './atestados-tab'
import { DadosContratoTab, ContractData } from './dados-contrato-tab'
import { EmployeeFilesTab, EmployeeFile } from './employee-files-tab'
import { BackButton } from './back-button'
import { EditContact } from './edit-contact'
import { EditBirthDate } from './edit-birthdate'
import { AsosTab, AsoData } from './asos-tab'
import { RegistrosTab, RecordItem } from './registros-tab'
import { requirePermission } from '@/lib/auth-guard'
import { emAvisoPrevio, diasRestantes, dataBr } from '@/lib/aviso-previo'
import { getEffectiveRole } from '@/lib/portal-perfil'
import { getGrantedPerms } from '@/lib/permissions-server'
import type { AnexoNota } from '@/lib/notas-anexos'
import { StatusSelect } from './status-select'
import { PesquisasClimaTab, ClimateAssignment, SurveyOption } from './pesquisas-clima-tab'
import { ContratosTab, ContractItem } from './contratos-tab'
import { SalaryRaisesPanel, SalaryRaise } from './salary-raises-panel'
import { RoleChangesPanel, RoleChange } from './role-changes-panel'
import { TransferCompanySection, ArchivedFicha } from './ficha-transfer'
import { AdmitirNovamente, ContratoEncerrado, type ContextoNovaAdmissao } from './nova-admissao'
import {
  arquivosDoContratoAnterior, contratosEncerrados, eventosDeContratosEncerrados, quemPediu, type FichaArquivada,
} from '@/lib/contrato-anterior'
import { FileDown, Globe, AlertTriangle, RefreshCw, Clock } from 'lucide-react'

// ─── Helpers ──────────────────────────────────────────────────────────────────

const HIDE_FIELD_TYPES = new Set([
  'date', 'celular', 'email', 'job_select', 'address', 'file_upload', 'cpf', 'cep',
])
const HIDE_QUESTION_PATTERNS = [
  'nome completo', 'endereço', 'bairro', 'cidade', 'telefone',
  'celular', 'e-mail', 'email', 'vaga de interesse', 'anexe',
]

function parseAnswer(text: string | null): string {
  if (!text) return '—'
  try {
    const p = JSON.parse(text)
    if (typeof p === 'string') return p
    if (Array.isArray(p)) return p.join(', ')
    if (typeof p === 'object' && p !== null) {
      const addr = p as Record<string, string>
      const parts = [addr.street, addr.number, addr.complement, addr.neighborhood, addr.city, addr.state].filter(Boolean)
      return parts.join(', ') || JSON.stringify(p)
    }
    return String(p)
  } catch { return text }
}

function fmtBRL(num: number): string {
  return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

function calculateAge(dateStr: string): number | null {
  try {
    const birth = new Date(dateStr)
    if (isNaN(birth.getTime())) return null
    const today = new Date()
    let age = today.getFullYear() - birth.getFullYear()
    if (
      today.getMonth() < birth.getMonth() ||
      (today.getMonth() === birth.getMonth() && today.getDate() < birth.getDate())
    ) age--
    return age
  } catch { return null }
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-2 text-sm">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className="font-medium text-right">{value || '—'}</span>
    </div>
  )
}

/** Linha que exibe valor antigo taxado em vermelho + novo valor em verde quando há alteração */
function ChangedRow({
  label,
  value,
  changes,
}: {
  label: string
  value: React.ReactNode
  changes: Record<string, { old: string; new: string }> | null
}) {
  const diff = changes?.[label] as { old: string; new: string } | undefined
  if (!diff) return <Row label={label} value={value} />
  return (
    <div className="flex justify-between gap-2 text-sm items-start">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className="text-right flex flex-col gap-0.5 items-end">
        <span className="line-through text-red-500 text-xs leading-tight">{diff.old}</span>
        <span className="font-semibold text-green-700 leading-tight">{diff.new}</span>
      </span>
    </div>
  )
}

function ScoreRow({ label, value, color }: { label: string; value: number | null | undefined; color: string }) {
  if (value == null) return <Row label={label} value={null} />
  return (
    <div className="flex justify-between gap-2 items-center text-sm">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <div className="flex items-center gap-2">
        <div className="w-20 h-1.5 rounded-full bg-gray-200 overflow-hidden">
          <div className={`h-full rounded-full ${color}`} style={{ width: `${value}%` }} />
        </div>
        <span className="font-bold text-right w-10 text-right">{Math.round(value)}%</span>
      </div>
    </div>
  )
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default async function CandidatePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string>>
}) {
  await requirePermission('candidatos.ver')
  const { id } = await params
  const sp = await searchParams
  const activeTab: 'curriculo' | 'ficha' | 'contrato' | 'documentos' | 'advertencias' | 'bancarios' | 'ferias' | 'atestados' | 'contracheques' | 'folhas-ponto' | 'asos' | 'clima' | 'contratos' | 'recibos' | 'registros' =
    sp.tab === 'ficha' ? 'ficha'
    : sp.tab === 'contrato' ? 'contrato'
    : sp.tab === 'documentos' ? 'documentos'
    : sp.tab === 'advertencias' ? 'advertencias'
    : sp.tab === 'bancarios' ? 'bancarios'
    : sp.tab === 'ferias' ? 'ferias'
    : sp.tab === 'atestados' ? 'atestados'
    : sp.tab === 'contracheques' ? 'contracheques'
    : sp.tab === 'folhas-ponto' ? 'folhas-ponto'
    : sp.tab === 'asos' ? 'asos'
    : sp.tab === 'clima' ? 'clima'
    : sp.tab === 'contratos' ? 'contratos'
    : sp.tab === 'recibos' ? 'recibos'
    : sp.tab === 'registros' ? 'registros'
    : 'curriculo'

  // Autorização = requirePermission('candidatos.ver') acima. Service client para
  // que a policy ALL/authenticated/true de candidates/applications/admin_notes/
  // jobs/form_answers/culture_answers possa ser removida na migration.
  const supabase = await createSupabaseServiceClient()

  // Perfil AO VIVO do Portal (o metadata pode estar desatualizado — ex.: o Portal
  // grava o perfil geral 'operador' mesmo para quem é Master/super_admin).
  const { role: realRole } = await getEffectiveRole()
  const isMaster = realRole === 'master'
  const podeEditarNascimento = realRole === 'master' || realRole === 'gestor_rh'
  // Desligar colaborador: só master e Gestor RH (a rota de status aplica a mesma regra).
  const podeDesligar = realRole === 'master' || realRole === 'gestor_rh'

  // Queries que dependem só do id — em paralelo (evita waterfall de round-trips)
  const [granted, { data: candidate }, { data: applications }, { data: notes }, { data: allJobs }] = await Promise.all([
    isMaster ? Promise.resolve(null) : getGrantedPerms(realRole),
    supabase.from('candidates').select('*').eq('id', id).single(),
    supabase.from('applications').select('*, jobs(title)').eq('candidate_id', id).order('created_at', { ascending: false }),
    supabase.from('admin_notes').select('*').eq('candidate_id', id).order('created_at', { ascending: false }),
    supabase.from('jobs').select('id, title').eq('is_active', true).order('title'),
  ])
  if (!candidate) notFound()
  // Permissão de alterar status (Master tem tudo; demais conforme a matriz — ex.: RH)
  const canChangeStatus = isMaster || !!(granted && granted.has('candidatos.status'))

  const latestApp = applications?.[0]

  // Respostas do formulário + teste cultural (dependem da candidatura) em paralelo
  const [{ data: formAnswers }, { data: cultureAnswers }] = latestApp ? await Promise.all([
    supabase.from('form_answers').select('*, form_questions(question_text, field_type, category)').eq('application_id', latestApp.id),
    supabase.from('culture_answers').select('*, culture_questions(question_text, culture_value, options)').eq('application_id', latestApp.id),
  ]) : [{ data: [] }, { data: [] }]

  // ── Dados extras (todos via service, independentes do id) em UM Promise.all ──
  const service = await createSupabaseServiceClient()
  const [
    { data: brand },
    { data: companiesData },
    { data: warningsData },
    { data: vacationsData },
    { data: certificatesData },
    { data: absencesData },
    { data: ciclosFaltasData, error: erroCiclosFaltas },
    { data: empFilesData },
    { data: recordsData },
    { data: climateAssignData },
    { data: climateRespData },
    { data: allSurveysData },
    { data: contractsData },
    { data: docReqRows },
    { data: salaryRaisesData },
    { data: roleChangesData },
    cargos,
  ] = await Promise.all([
    service.from('ai_settings').select('company_name').limit(1).single(),
    service.from('companies').select('id, apelido, razao_social, cnpj').order('created_at', { ascending: false }),
    service.from('warnings').select('*').eq('candidate_id', id).order('occurred_at', { ascending: false }),
    service.from('vacations').select('*').eq('candidate_id', id).order('start_date', { ascending: false }),
    service.from('medical_certificates').select('*').eq('candidate_id', id).order('certificate_date', { ascending: false }),
    service.from('absences').select('*').eq('candidate_id', id).order('absence_date', { ascending: false }),
    // Meses com faltas aprovadas em Folha → Faltas registradas: só essas contam nas férias.
    service.from('folha_ciclos').select('competencia, aprovado_em').eq('tipo', 'faltas'),
    service.from('employee_files').select('*').eq('candidate_id', id).order('created_at', { ascending: false }),
    service.from('records').select('*').eq('candidate_id', id).order('record_date', { ascending: false }),
    service.from('climate_assignments').select('id, survey_id, created_at, whatsapp_sent_at, climate_surveys(title, token)').eq('candidate_id', id),
    service.from('climate_responses').select('id, survey_id, created_at, total_score, max_score').eq('candidate_id', id).order('created_at', { ascending: false }),
    service.from('climate_surveys').select('id, title, token').order('created_at', { ascending: false }),
    service.from('freelancer_contracts').select('*').eq('candidate_id', id).order('contract_date', { ascending: false }),
    service.from('doc_requests').select('doc_key, last_requested_at').eq('candidate_id', id),
    service.from('salary_raises').select('*').eq('candidate_id', id).order('raise_date', { ascending: false }).order('created_at', { ascending: false }),
    service.from('role_changes').select('*').eq('candidate_id', id).order('change_date', { ascending: false }).order('created_at', { ascending: false }),
    listarCargos(service),
  ])

  const fichaCompanies = (companiesData || []) as CompanyOption[]
  const admissionForm = (latestApp?.admission_form as AdmissionFormData | null) ?? null
  const salaryRaises = (salaryRaisesData || []) as SalaryRaise[]
  const roleChanges = (roleChangesData || []) as RoleChange[]
  // Fichas arquivadas por "Transferir de empresa" ou por nova admissão (mais antiga primeiro)
  const admissionFormHistory = (Array.isArray(latestApp?.admission_form_history)
    ? latestApp!.admission_form_history
    : []) as (AdmissionFormData & Pick<FichaArquivada, 'arquivada_em' | 'transferida_em' | 'desligada_em' | 'desligamento' | 'contrato_anterior'>)[]
  const encerrados = contratosEncerrados(latestApp?.admission_form_history)
  const nomeEmpresa = (companyId?: string | null) => {
    const c = fichaCompanies.find(x => x.id === companyId)
    return c?.apelido || c?.razao_social || null
  }
  // Empresa contratante definida em "Dados para contrato" — puxada como padrão na Ficha de Admissão
  const contractCompanyId = ((latestApp?.contract_data as ContractData | null)?.company_id) || ''
  const companyDocs = (latestApp?.company_docs as Record<string, unknown> | null) ?? null
  const bankData = (latestApp?.bank_data as BankData | null) ?? null

  const contracheques = (empFilesData || []).filter(f => f.kind === 'contracheque') as EmployeeFile[]
  const folhasPonto = (empFilesData || []).filter(f => f.kind === 'folha_ponto') as EmployeeFile[]
  const recibos = (empFilesData || []).filter(f => f.kind === 'recibo') as EmployeeFile[]

  const respBySurvey: Record<string, { id: string; created_at: string; total_score: number | null; max_score: number | null }> = {}
  for (const r of climateRespData || []) {
    if (!respBySurvey[r.survey_id as string]) {
      respBySurvey[r.survey_id as string] = {
        id: r.id as string, created_at: r.created_at as string,
        total_score: (r.total_score as number | null) ?? null, max_score: (r.max_score as number | null) ?? null,
      }
    }
  }
  const climateAssignments: ClimateAssignment[] = (climateAssignData || []).map(a => {
    const s = a.climate_surveys as { title?: string; token?: string } | null
    return {
      id: a.id as string,
      survey_id: a.survey_id as string,
      title: s?.title || 'Pesquisa',
      token: s?.token || '',
      created_at: a.created_at as string,
      whatsapp_sent_at: (a.whatsapp_sent_at as string | null) ?? null,
      response: respBySurvey[a.survey_id as string] ?? null,
    }
  })
  const climateSurveyOptions: SurveyOption[] = (allSurveysData || []).map(s => ({ id: s.id as string, title: s.title as string, token: s.token as string }))

  const appUrl = process.env.NEXT_PUBLIC_APP_URL || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '')
  const docRequestDates: Record<string, string> = {}
  for (const r of docReqRows || []) {
    const key = r.doc_key as string
    const at = r.last_requested_at as string | null
    if (!key || !at) continue
    if (!docRequestDates[key] || at > docRequestDates[key]) docRequestDates[key] = at
  }

  // ── Linha cronológica do colaborador ──────────────────────────────────────
  const admForm = (latestApp?.admission_form as AdmissionFormData | null) ?? null
  const timeline: { date: string; label: string; type: string }[] = [
    { date: candidate.created_at as string, label: 'Cadastro no sistema', type: 'cadastro' },
  ]
  timeline.push(...eventosDeContratosEncerrados(
    latestApp?.admission_form_history, admissionForm?.selected_company_id, nomeEmpresa,
  ))
  const novasAdmissoes = new Set(encerrados.map(h => h.transferida_em))
  if (admForm?.admission_date && !novasAdmissoes.has(admForm.admission_date)) timeline.push({ date: admForm.admission_date, label: 'Admissão / contratação', type: 'admissao' })
  for (const v of vacationsData || []) timeline.push({ date: v.start_date, label: `Férias (${v.days} dia${v.days !== 1 ? 's' : ''})`, type: 'ferias' })
  for (const a of absencesData || []) timeline.push({ date: a.absence_date, label: a.kind === 'afastamento' ? `Afastamento (${a.days} dia${a.days !== 1 ? 's' : ''})` : 'Falta', type: 'falta' })
  for (const w of warningsData || []) timeline.push({ date: w.occurred_at, label: `Advertência${w.reason ? ': ' + String(w.reason).slice(0, 50) : ''}`, type: 'advertencia' })
  for (const c of certificatesData || []) timeline.push({ date: c.certificate_date, label: `Atestado${c.comment ? ': ' + String(c.comment).slice(0, 50) : ''}`, type: 'atestado' })
  for (const r of salaryRaises) {
    const rotulo = novasAdmissoes.has(r.raise_date) ? 'Salário na nova admissão' : 'Aumento de salário'
    timeline.push({ date: r.raise_date, label: `${rotulo}: ${fmtBRL(Number(r.new_value))}`, type: 'aumento' })
  }
  for (const c of roleChanges) {
    timeline.push({
      date: c.change_date,
      label: c.previous_title
        ? `Mudança de função: ${c.previous_title} → ${c.new_title}`
        : `Mudança de função: ${c.new_title}`,
      type: 'funcao',
    })
  }
  // Transferências de empresa: cada ficha arquivada é uma troca de empresa, e a
  // empresa de destino é a da ficha seguinte (a última aponta para a ativa).
  admissionFormHistory.forEach((h, i) => {
    if (h.desligada_em) return // contrato encerrado já entrou acima
    const quando = h.transferida_em
      || (h.arquivada_em ? String(h.arquivada_em).slice(0, 10) : '')
    if (!quando) return
    const de = nomeEmpresa(h.selected_company_id)
    const para = nomeEmpresa(
      admissionFormHistory[i + 1]?.selected_company_id ?? admissionForm?.selected_company_id,
    )
    timeline.push({
      date: quando,
      // Há fichas arquivadas em que a empresa acabou não mudando: escrever
      // "X → X" ali só confunde quem lê a linha do tempo.
      label: de && para && de !== para ? `Transferência de empresa: ${de} → ${para}`
        : (para || de) ? `Transferência de empresa (${para || de})`
        : 'Transferência de empresa',
      type: 'transferencia',
    })
  })

  if (latestApp?.terminated_at) {
    const td = latestApp.termination_data as { requester?: string } | null
    const who = td?.requester === 'funcionario' ? ' (a pedido do funcionário)' : td?.requester === 'empresa' ? ' (pela empresa)' : ''
    timeline.push({ date: String(latestApp.terminated_at).slice(0, 10), label: `Desligamento${who}`, type: 'desligamento' })
  }
  timeline.sort((a, b) => a.date.localeCompare(b.date))

  const currentStatus = (latestApp?.status || 'novo') as CandidateStatus
  const isContratado = currentStatus === 'contratado'
  const isDesligado = currentStatus === 'desligado'
  /**
   * Cumprindo aviso prévio: continua contratada, com acesso, até o último dia.
   * O selo é só para quem cuida de desligamento (master e Gestor RH) — para o
   * resto do time a pessoa segue um colaborador comum, que é o que ela é.
   */
  const avisoAte = (latestApp?.aviso_previo_ate as string | null) ?? null
  const emAviso = podeDesligar && emAvisoPrevio({ status: currentStatus, aviso_previo_ate: avisoAte })
  // Freelancer bloqueado: status "reprovado" marcado via "Bloquear Freelancer".
  // Mantém as mesmas abas de freelancer (Resumo, Dados Bancários, Contratos, Recibos, Pesquisas de clima).
  const isBlockedFreelancer = currentStatus === 'reprovado'
    && (latestApp as { freelancer_blocked?: boolean } | null | undefined)?.freelancer_blocked === true
  // Painel Resumo (faixa de colaborador) + aba renomeada para "Resumo"
  const showResumoPanel = ['contratado', 'freelancer', 'aprovado', 'em_contrato', 'desligado'].includes(currentStatus) || isBlockedFreelancer
  // Dados Bancários
  const showBankTab = ['contratado', 'freelancer', 'aprovado', 'em_contrato', 'desligado'].includes(currentStatus) || isBlockedFreelancer
  // Ficha Admissão (inclui em_contrato)
  // 'aprovado_processo' (rótulo "Aprovado") entra: a ficha começa a ser
  // preenchida antes da contratação, junto com Dados para contrato e Documentos,
  // que essa fase já libera.
  const showFicha = ['contratado', 'aprovado', 'aprovado_processo', 'em_contrato', 'desligado'].includes(currentStatus)
  // Dados para contrato: pré-contratação + colaboradores (contratado, intermitente, freelancer, desligado)
  const showContract = ['em_contrato', 'aprovado_processo', 'contratado', 'aprovado', 'freelancer', 'desligado'].includes(currentStatus) || isBlockedFreelancer
  // Documentos
  // Freelancer também tem documento da empresa (contrato de prestação, cessão
  // de imagem, entrega de uniforme) — só não tem os da CLT, que a própria aba
  // esconde para ele.
  const ehFreelancer = currentStatus === 'freelancer' || isBlockedFreelancer
  const showDocumentos = ehFreelancer
    || ['contratado', 'aprovado', 'aprovado_processo', 'aprovado_barraca', 'aprovado_carrinho', 'em_contrato', 'desligado'].includes(currentStatus)
  // Férias: contratado e desligado
  const showVacationTab = ['contratado', 'desligado'].includes(currentStatus)
  // Advertências + Atestados: contratado e desligado
  const showRecords = ['contratado', 'desligado'].includes(currentStatus)
  // Contracheques + Folhas de ponto: contratado, intermitente, desligado
  const showPayroll = ['contratado', 'aprovado', 'desligado'].includes(currentStatus)
  // ASOs: contratado, intermitente, desligado
  const showAso = ['contratado', 'aprovado', 'desligado'].includes(currentStatus)
  // Registros: apenas contratado
  const showRegistros = isContratado
  // Pesquisas de clima: colaboradores (contratado, freelancer, em contrato, intermitente, desligado)
  const showClima = ['contratado', 'freelancer', 'aprovado', 'em_contrato', 'desligado'].includes(currentStatus) || isBlockedFreelancer
  // Contratos: freelancer e intermitente (aprovado) · Recibos: apenas freelancer
  const showContratos = ['freelancer', 'aprovado', 'contratado'].includes(currentStatus) || isBlockedFreelancer
  const showRecibos = currentStatus === 'freelancer' || isBlockedFreelancer
  // Painel completo para contratado e desligado; enxuto para os demais
  const minimalResumo = showResumoPanel && !isContratado && !isDesligado

  // Job title: join → job_id direto → form_answer job_select (pode ser UUID → lookup)
  let jobTitle: string | null = (latestApp?.jobs as { title?: string } | null)?.title ?? null

  if (!jobTitle && latestApp?.job_id) {
    const { data: jobRow } = await supabase
      .from('jobs').select('title').eq('id', latestApp.job_id).single()
    jobTitle = jobRow?.title ?? null
  }

  if (!jobTitle) {
    const jobSelectAnswer = (formAnswers || []).find(
      a => (a.form_questions as { field_type?: string } | null)?.field_type === 'job_select'
    )?.answer_text
    if (jobSelectAnswer) {
      const parsed = parseAnswer(jobSelectAnswer)
      if (parsed && parsed !== '—') {
        // Se for UUID, busca o título no banco
        const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
        if (uuidRe.test(parsed.trim())) {
          const { data: jobRow } = await supabase
            .from('jobs').select('title').eq('id', parsed.trim()).single()
          jobTitle = jobRow?.title ?? null
        } else {
          jobTitle = parsed
        }
      }
    }
  }

  // ── Extract key fields from form_answers ─────────────────────────────────
  const allFa = formAnswers || []

  // Endereço a partir de form_answers (field_type 'address' ou 'cep')
  let parsedAddress: CandidateAddress | null = null
  const addrAnswer = allFa.find(a => {
    const ft = (a.form_questions as { field_type?: string } | null)?.field_type
    return (ft === 'address' || ft === 'cep') && a.answer_text && a.answer_text.trim().startsWith('[')
  })?.answer_text
    ?? allFa.find(a => {
      const ft = (a.form_questions as { field_type?: string } | null)?.field_type
      return ft === 'address' || ft === 'cep'
    })?.answer_text
  if (addrAnswer) {
    let raw: unknown = addrAnswer
    try { raw = JSON.parse(addrAnswer as string) } catch { /* string simples (não-JSON) */ }

    if (Array.isArray(raw)) {
      // [street, number, neighborhood, city, cep]
      parsedAddress = {
        street: raw[0] || '', number: raw[1] || '', complement: '',
        neighborhood: raw[2] || '', city: raw[3] || '', cep: raw[4] || '',
      }
    } else if (raw && typeof raw === 'object') {
      const r = raw as Record<string, string>
      parsedAddress = {
        street: r.street || r.logradouro || '',
        number: r.number || r.numero || '',
        complement: r.complement || r.complemento || '',
        neighborhood: r.neighborhood || r.bairro || '',
        city: r.city || r.cidade || '',
        cep: r.cep || r.zipCode || '',
      }
    } else if (typeof raw === 'string' && raw.trim()) {
      // String formatada: "Rua X - 59 - Bairro - Cidade - 00000-000"
      const parts = raw.split(/\s+-\s+|,\s*/).map(p => p.trim()).filter(Boolean)
      const cepMatch = raw.match(/\d{5}-?\d{3}/)
      parsedAddress = {
        street: parts[0] || '', number: parts[1] || '', complement: '',
        neighborhood: parts[2] || '', city: parts[3] || '',
        cep: cepMatch ? cepMatch[0] : (parts[4] || ''),
      }
    }
  }

  const photoUrl = parseAnswer(
    allFa.find(a => (a.form_questions as { field_type?: string } | null)?.field_type === 'file_upload')?.answer_text ?? null
  )
  const cpf = parseAnswer(
    allFa.find(a => (a.form_questions as { field_type?: string } | null)?.field_type === 'cpf')?.answer_text ?? null
  )
  const birthDateRaw = parseAnswer(
    allFa.find(a => (a.form_questions as { field_type?: string } | null)?.field_type === 'date')?.answer_text ?? null
  )
  const addressRaw = parseAnswer(
    allFa.find(a => (a.form_questions as { field_type?: string } | null)?.field_type === 'address')?.answer_text ?? null
  )

  const birthDate = birthDateRaw !== '—' ? birthDateRaw : null
  const age = birthDate ? calculateAge(birthDate) : null

  // ── Filter form answers shown in the experience section ───────────────────
  const filteredAnswers = allFa.filter(a => {
    const q = a.form_questions as { question_text?: string; field_type?: string } | null
    if (!q) return false
    if (HIDE_FIELD_TYPES.has(q.field_type ?? '')) return false
    const qLower = (q.question_text ?? '').toLowerCase()
    if (HIDE_QUESTION_PATTERNS.some(p => qLower.includes(p))) return false
    return true
  })

  // ── Score colors ──────────────────────────────────────────────────────────
  function scoreColor(v: number | null | undefined) {
    if (v == null) return 'bg-gray-300'
    if (v >= 70) return 'bg-emerald-500'
    if (v >= 50) return 'bg-amber-400'
    return 'bg-red-400'
  }

  // Dados do candidato usados pela Ficha (ativa e arquivadas)
  const fichaCandidate = {
    id: candidate.id,
    full_name: candidate.full_name,
    phone: (candidate.phone as string | null) ?? null,
    email: (candidate.email as string | null) ?? null,
    cpf: (candidate.cpf as string | null) ?? null,
    city: (candidate.city as string | null) ?? null,
    neighborhood: (candidate.neighborhood as string | null) ?? null,
    address: parsedAddress,
  }

  // Muda quando há nova admissão: vai junto em cada gravação e, como `key`,
  // remonta as abas para nenhuma ficar com os dados do contrato anterior.
  const marcaContrato = marcaDoContrato(latestApp?.admission_form_history)
  // Dia do desligamento registrado (em São Paulo; o banco guarda em UTC).
  const diaDaSaida = latestApp?.terminated_at
    ? new Date(String(latestApp.terminated_at)).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
    : null
  const contextoAdmissao: ContextoNovaAdmissao = {
    companies: fichaCompanies,
    cargos,
    empresaAtualId: admissionForm?.selected_company_id || contractCompanyId,
    funcaoAtual: admissionForm?.function_title ?? '',
    salarioAtual: (() => {
      const digitos = (salarioVigente(admissionForm?.salary || null, salaryRaises, dataPura(new Date())) ?? '').replace(/\D/g, '')
      return digitos ? fmtBRL(Number(digitos) / 100) : ''
    })(),
  }

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-5xl mx-auto" data-contrato-vigente={marcaContrato}>

      {/* ── Back button — volta para a página anterior (lista de onde veio) ── */}
      <BackButton status={currentStatus} />

      {/* ── Header ── */}
      <div className="flex items-start gap-4 flex-wrap">
        {/* Photo 3x4 — clickable popup */}
        {photoUrl !== '—'
          ? <PhotoViewer src={photoUrl} name={candidate.full_name} />
          : <PhotoPlaceholder />
        }

        <div className="flex-1 min-w-0">
          <h1 className="text-2xl font-bold leading-tight">{formatName(candidate.full_name)}</h1>
          <div className="flex items-center gap-2 mt-1 flex-wrap">
            <Badge className={`text-xs ${STATUS_COLORS[currentStatus]}`}>
              {STATUS_LABELS[currentStatus]}
            </Badge>
            {emAviso && avisoAte && (
              <Badge className="text-xs bg-amber-100 text-amber-900 border border-amber-300 hover:bg-amber-100">
                <Clock className="w-3 h-3 mr-1" />
                Cumprindo aviso até {dataBr(avisoAte)}
                {diasRestantes(avisoAte) >= 0 && ` · faltam ${diasRestantes(avisoAte) + 1} dia${diasRestantes(avisoAte) + 1 !== 1 ? 's' : ''}`}
              </Badge>
            )}
            {applications && applications.length > 1 && (
              <Badge variant="outline" className="text-xs">{applications.length} candidaturas</Badge>
            )}
            {candidate.previously_registered && (
              <Badge className="text-xs bg-amber-100 text-amber-800 border border-amber-200 hover:bg-amber-100">
                <RefreshCw className="w-3 h-3 mr-1" />Já cadastrado anteriormente
              </Badge>
            )}
          </div>
        </div>

        {/* Ações canto superior direito (só Currículo e Ficha) */}
        {(activeTab === 'curriculo' || activeTab === 'ficha') && (
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto sm:shrink-0">
            {activeTab === 'curriculo' && ['novo', 'apto_para_entrevista'].includes(currentStatus) && (
              <InviteInterviewButton candidateId={id} />
            )}
            {activeTab === 'curriculo' && !showResumoPanel && (
              <NotifyRecruiterButton candidateId={id} />
            )}
            <Link
              href={activeTab === 'ficha'
                ? `/admin/candidatos/${id}/print-ficha`
                : `/admin/candidatos/${id}/print`}
              target="_blank"
              className="inline-flex items-center gap-1.5 text-sm font-medium border border-gray-300 rounded-lg px-3 py-1.5 hover:bg-gray-50 transition-colors"
            >
              <FileDown className="w-4 h-4" />
              Exportar PDF
            </Link>
          </div>
        )}
      </div>

      {/* ── Toolbar de ações (Currículo) — largura total ── */}
      {isMaster && activeTab === 'curriculo' && <CandidateActions
        candidateId={id}
        applicationId={latestApp?.id}
        currentStatus={currentStatus}
        cultureTestDone={(cultureAnswers?.length || 0) > 0}
        cultureScore={latestApp?.culture_score}
        cultureAnswersSummary={(cultureAnswers || []).map(a => {
          const q = a.culture_questions as { question_text?: string; options?: string[] } | null
          const opts: string[] = (q?.options as string[]) || []
          const letter = (a.selected_option as string || '').toUpperCase()
          const idx = ['A', 'B', 'C', 'D'].indexOf(letter)
          const fullText = idx >= 0 && opts[idx] ? opts[idx] : letter
          return {
            question: q?.question_text || '',
            answer: fullText,
            score: a.score || 0,
          }
        })}
        initialBackgroundCheck={(candidate.background_check_result as BackgroundCheckResult | null) ?? null}
        initialBackgroundCheckAt={candidate.background_check_at ?? null}
        initialAuxiliosCheck={(candidate.auxilios_check_result as AuxiliosCheckResult | null) ?? null}
        initialAuxiliosCheckAt={candidate.auxilios_check_at ?? null}
        initialMind7Check={(candidate.mind7_check_result as Mind7CheckResult | null) ?? null}
        initialMind7CheckAt={candidate.mind7_check_at ?? null}
        candidateCpf={(candidate.cpf as string | null) ?? null}
        hasExistingAnalysis={!!latestApp?.ai_summary}
      />}
      {!isMaster && canChangeStatus && activeTab === 'curriculo' && (
        <StatusSelect applicationId={latestApp?.id} currentStatus={currentStatus} podeDesligar={podeDesligar} />
      )}

      {/* ── Tabs: Currículo | Ficha Admissão ── */}
      <CandidateTabNav candidateId={id} showResumo={showResumoPanel} showBankTab={showBankTab} showVacationTab={showVacationTab} showFicha={showFicha} showContract={showContract} showDocumentos={showDocumentos} showRecords={showRecords} showPayroll={showPayroll} showAso={showAso} showClima={showClima} showContratos={showContratos} showRecibos={showRecibos} showRegistros={showRegistros} />

      {/* ── Aba: Ficha Admissão ── */}
      {activeTab === 'ficha' && showFicha && (
        <>
          {/* Aumentos de salário — botão + popup + histórico */}
          <SalaryRaisesPanel candidateId={id} initialRaises={salaryRaises} />

          {/* Mudança de função — troca a função da ficha guardando a linha do tempo */}
          <RoleChangesPanel
            candidateId={id}
            initialChanges={roleChanges}
            funcaoAtual={admissionForm?.function_title ?? null}
            cargos={cargos}
          />

          {/* Transferir de empresa — arquiva a ficha atual e mantém a ativa editável */}
          <TransferCompanySection candidateId={id} hasFicha={!!admissionForm} />

          {/* Fichas anteriores (arquivadas em transferências) — logo após a transferência
              e ANTES da ficha ativa, recolhíveis e somente leitura, para ficarem visíveis */}
          {admissionFormHistory.length > 0 && (
            <div className="space-y-2">
              <p className="max-w-3xl text-[11px] font-bold uppercase tracking-wide text-gray-400 px-1">
                {encerrados.length > 0 ? 'Contratos e fichas anteriores' : 'Dados anteriores (antes da transferência)'}
              </p>
              {[...admissionFormHistory].reverse().map((h, i) => {
                const comp = fichaCompanies.find(c => c.id === h.selected_company_id)
                const compLabel = comp?.razao_social || comp?.apelido || 'Empresa não informada'
                // O form é componente de tela: não precisa receber os anexos do
                // contrato inteiro, que já vão resolvidos em ContratoEncerrado.
                const { contrato_anterior: _anexos, desligamento, ...fichaAntiga } = h
                void _anexos
                return (
                  <ArchivedFicha
                    key={`${h.arquivada_em ?? 'ficha'}-${i}`}
                    title={h.desligada_em ? `Contrato encerrado — ${comp?.apelido || compLabel}` : `Ficha anterior — ${compLabel}`}
                    subtitle={h.desligada_em
                      ? `${h.admission_date ? `${dataBr(h.admission_date)} a ` : 'Até '}${dataBr(h.desligada_em)}`
                      : h.arquivada_em ? `Arquivada em ${formatDateTime(h.arquivada_em)}` : undefined}
                    candidateId={id}
                    arquivadaEm={h.desligada_em ? undefined : h.arquivada_em}
                  >
                    {h.desligada_em && h.arquivada_em && (
                      <ContratoEncerrado
                        candidateId={id}
                        arquivadaEm={h.arquivada_em}
                        podeAnexar={podeDesligar}
                        arquivos={arquivosDoContratoAnterior(h as unknown as FichaArquivada)}
                        resumo={[
                          ['Desligamento', `${dataBr(h.desligada_em)}${quemPediu(desligamento?.requester) ? `, ${quemPediu(desligamento?.requester)}` : ''}`],
                          ...(desligamento?.aviso_previo ? [['Aviso prévio', 'Trabalhado'] as [string, string]] : []),
                          ['Admissão nesse contrato', h.admission_date ? dataBr(h.admission_date) : 'Não informada'],
                          ['Função', h.function_title || 'Não informada'],
                        ]}
                      />
                    )}
                    <FichaAdmissaoForm
                      candidate={fichaCandidate}
                      jobTitle={jobTitle}
                      companyName={brand?.company_name ?? null}
                      initialData={fichaAntiga}
                      companies={fichaCompanies}
                      cargos={cargos}
                      readOnly
                    />
                  </ArchivedFicha>
                )
              })}
            </div>
          )}

          {/* Ficha ativa (editável) */}
          <FichaAdmissaoForm
            key={marcaContrato}
            candidate={fichaCandidate}
            jobTitle={jobTitle}
            companyName={brand?.company_name ?? null}
            initialData={admissionForm}
            funcaoTravada={roleChanges.length > 0}
            companies={fichaCompanies}
            cargos={cargos}
            contractCompanyId={contractCompanyId}
            docRequestDates={docRequestDates}
          />
        </>
      )}

      {/* ── Aba: Dados para contrato ── */}
      {activeTab === 'contrato' && showContract && (
        <DadosContratoTab
          key={marcaContrato}
          candidateId={id}
          fullName={formatName(candidate.full_name)}
          cpf={cpf !== '—' ? cpf : ((candidate.cpf as string | null) ?? null)}
          address={parsedAddress}
          jobTitle={jobTitle}
          initialData={(latestApp?.contract_data as ContractData | null) ?? null}
          companies={fichaCompanies}
        />
      )}

      {/* ── Aba: Documentos ── */}
      {activeTab === 'documentos' && showDocumentos && (
        <DocumentosTab
          key={marcaContrato}
          candidateId={id}
          initialDocs={companyDocs}
          showDesligamento={isDesligado}
          intermitente={currentStatus === 'aprovado'}
          freelancer={ehFreelancer}
          terminationLetter={(latestApp?.termination_data as { letter?: { url: string; name: string; path: string } } | null)?.letter ?? null}
        />
      )}

      {/* ── Aba: Advertências ── */}
      {activeTab === 'advertencias' && showRecords && (
        <AdvertenciasTab candidateId={id} initialWarnings={warningsData || []} />
      )}

      {/* ── Aba: Atestados ── */}
      {activeTab === 'atestados' && showRecords && (
        <AtestadosTab candidateId={id} initialCertificates={certificatesData || []} />
      )}

      {/* ── Aba: Contracheques ── */}
      {activeTab === 'contracheques' && showPayroll && (
        <EmployeeFilesTab candidateId={id} kind="contracheque" title="Contracheques"
          referenceLabel="Competência (mês/ano)" insertLabel="Inserir arquivo" initialFiles={contracheques} />
      )}

      {/* ── Aba: Folhas de ponto ── */}
      {activeTab === 'folhas-ponto' && showPayroll && (
        <EmployeeFilesTab candidateId={id} kind="folha_ponto" title="Folhas de ponto"
          referenceLabel="Competência (mês/ano)" insertLabel="Inserir arquivo" initialFiles={folhasPonto} />
      )}

      {/* ── Aba: Contratos (freelancer) ── */}
      {activeTab === 'contratos' && showContratos && (
        <ContratosTab candidateId={id} initialContracts={(contractsData || []) as ContractItem[]} />
      )}

      {/* ── Aba: Recibos (freelancer) ── */}
      {activeTab === 'recibos' && showRecibos && (
        <EmployeeFilesTab candidateId={id} kind="recibo" title="Recibos"
          referenceLabel="Referência (evento / data)" insertLabel="Inserir recibo" initialFiles={recibos} />
      )}

      {/* ── Aba: Pesquisas de clima ── */}
      {activeTab === 'clima' && showClima && (
        <PesquisasClimaTab
          candidateId={id}
          isMaster={isMaster}
          appUrl={appUrl}
          surveys={climateSurveyOptions}
          initialAssignments={climateAssignments}
        />
      )}

      {/* ── Aba: Registros ── */}
      {activeTab === 'registros' && showRegistros && (
        <RegistrosTab candidateId={id} initialRecords={(recordsData || []) as RecordItem[]} />
      )}

      {/* ── Aba: ASOs ── */}
      {activeTab === 'asos' && showAso && (
        <AsosTab
          key={marcaContrato}
          candidateId={id}
          initialData={(latestApp?.aso_data as AsoData | null) ?? null}
          admissionalFile={(() => {
            const d = (admForm?.docs as Record<string, { files?: { url: string; name: string; path: string }[] }> | undefined)?.atestado_admissional
            return d?.files?.[0] ?? null
          })()}
        />
      )}

      {/* ── Aba: Dados Bancários ── */}
      {activeTab === 'bancarios' && showBankTab && (
        <DadosBancariosTab candidateId={id} initialData={bankData} />
      )}

      {/* ── Aba: Férias ── */}
      {activeTab === 'ferias' && showVacationTab && (
        <FeriasTab
          candidateId={id}
          admissionDate={admissionForm?.admission_date || null}
          contratoDesde={encerrados[encerrados.length - 1]?.transferida_em ?? null}
          initialVacations={vacationsData || []}
          initialAbsences={absencesData || []}
          aprovacoesFaltas={mapaDeAprovacoes(ciclosFaltasData)}
          aprovacoesIndisponiveis={!!erroCiclosFaltas}
        />
      )}

      {/* ── Aba: Resumo/Currículo ── */}
      {activeTab === 'curriculo' && <>

      {/* Painel do colaborador (contratado / intermitente / freelancer / em contrato) */}
      {showResumoPanel && (
        <div className="mb-5">
          <ResumoColaborador
            fullName={formatName(candidate.full_name)}
            jobTitle={(['contratado', 'aprovado'].includes(currentStatus) && admissionForm?.function_title) ? admissionForm.function_title : jobTitle}
            companyName={fichaCompanies.find(c => c.id === admissionForm?.selected_company_id)?.apelido
              ?? fichaCompanies.find(c => c.id === admissionForm?.selected_company_id)?.razao_social
              ?? null}
            statusLabel={STATUS_LABELS[currentStatus]}
            cpf={cpf !== '—' ? cpf : ((candidate.cpf as string | null) ?? null)}
            phone={candidate.phone as string | null}
            email={candidate.email as string | null}
            city={candidate.city as string | null}
            age={age}
            admissionDate={admissionForm?.admission_date || null}
            emergencyContacts={contatosDeEmergencia(admissionForm)}
            vacations={vacationsData || []}
            salary={salarioVigente(admissionForm?.salary || null, salaryRaises, dataPura(new Date()))}
            registeredAt={candidate.created_at}
            warningsCount={(warningsData || []).length}
            minimal={minimalResumo}
            candidateId={id}
            fichaPending={showFicha ? countFichaPending(admissionForm) : 0}
            companyDocsPending={showDocumentos ? countCompanyPending(companyDocs, { freelancer: ehFreelancer }) : 0}
            timeline={timeline}
            isMaster={isMaster}
            salaryRaises={salaryRaises}
          />
        </div>
      )}

      {/* ── Cards de resumo ── */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">

        {/* Dados Pessoais */}
        {(() => {
          const changes = candidate.data_changes as Record<string, { old: string; new: string }> | null
          const hasChanges = changes && Object.keys(changes).length > 0
          return (
            <Card className={hasChanges ? 'border-orange-300 ring-1 ring-orange-200' : ''}>
              <CardHeader className="pb-2 flex flex-row items-center gap-2">
                <CardTitle className="text-sm flex-1">Dados Pessoais</CardTitle>
                {hasChanges && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-orange-600 bg-orange-50 border border-orange-200 rounded-full px-2 py-0.5">
                    <RefreshCw className="w-3 h-3" />
                    Atualizado
                    {candidate.data_updated_at ? ` em ${formatDate(candidate.data_updated_at)}` : ''}
                  </span>
                )}
              </CardHeader>
              <CardContent className="space-y-2">
                <ChangedRow label="Nome" value={formatName(candidate.full_name)} changes={changes} />
                {/* Master e Gestor RH corrigem a data; os demais só leem. */}
                {podeEditarNascimento ? (
                  <EditBirthDate candidateId={id} initialDate={birthDate} />
                ) : birthDate && (
                  <Row
                    label="Nascimento"
                    value={`${formatDate(birthDate)}${age != null ? ` (${age} anos)` : ''}`}
                  />
                )}
                {!isMaster && cpf !== '—' && <Row label="CPF" value={cpf} />}
                {isMaster ? (
                  <EditContact candidateId={id} initialName={candidate.full_name as string | null} initialPhone={candidate.phone as string | null} initialEmail={candidate.email as string | null} initialCpf={cpf !== '—' ? cpf : ((candidate.cpf as string | null) ?? null)} initialAddress={parsedAddress} />
                ) : (
                  <>
                    <ChangedRow label="Telefone" value={candidate.phone} changes={changes} />
                    <ChangedRow label="E-mail" value={candidate.email} changes={changes} />
                  </>
                )}
                {addressRaw !== '—' && <Row label="Endereço" value={addressRaw} />}
                {candidate.neighborhood && <Row label="Bairro" value={candidate.neighborhood} />}
                <ChangedRow label="Cidade" value={candidate.city} changes={changes} />
                <Row label="Cadastro" value={formatDate(candidate.created_at)} />
              </CardContent>
            </Card>
          )
        })()}

        {/* Candidatura Atual */}
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Candidatura Atual</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {latestApp ? (
              <>
                {isMaster ? (
                  <EditVagaButton
                    applicationId={latestApp.id}
                    currentJobId={latestApp.job_id ?? null}
                    currentJobTitle={jobTitle}
                    jobs={allJobs || []}
                  />
                ) : (
                  <Row label="Vaga" value={jobTitle} />
                )}
                <Row label="Data" value={formatDate(latestApp.created_at)} />
                <div className="pt-1 space-y-1.5">
                  <ScoreRow label="Compatib. Cultural" value={latestApp.culture_score} color={scoreColor(latestApp.culture_score)} />
                  <ScoreRow label="Experiência" value={latestApp.experience_score} color={scoreColor(latestApp.experience_score)} />
                  <ScoreRow label="Disponibilidade" value={latestApp.availability_score} color={scoreColor(latestApp.availability_score)} />
                  <div className="border-t pt-1.5">
                    <ScoreRow label="Nota Final" value={latestApp.final_score} color={scoreColor(latestApp.final_score)} />
                  </div>
                </div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">Sem candidatura</p>
            )}
          </CardContent>
        </Card>

        {/* Parecer da IA */}
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Parecer da IA</CardTitle></CardHeader>
          <CardContent className="text-sm space-y-2">
            {latestApp?.ai_summary ? (
              <>
                <p className="text-muted-foreground text-xs leading-relaxed">{latestApp.ai_summary}</p>
                {latestApp.ai_recommendation && (
                  <p className="font-medium text-xs border-t pt-2">{latestApp.ai_recommendation}</p>
                )}
                {latestApp.ai_status_suggestion && (
                  <p className="text-xs text-muted-foreground">
                    Sugestão: {STATUS_LABELS[latestApp.ai_status_suggestion as CandidateStatus] || latestApp.ai_status_suggestion}
                  </p>
                )}
              </>
            ) : (
              <p className="text-muted-foreground text-sm">Análise não realizada — use o botão &quot;Analisar IA&quot; acima.</p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* ── Alerta: Processos Judiciais ── */}
      {(() => {
        const judicial = latestApp?.ai_judicial_alert as { encontrado?: boolean; itens?: Array<{ fonte?: string; url?: string; descricao?: string }> } | null
        if (!judicial?.encontrado || !judicial.itens?.length) return null
        return (
          <div className="rounded-xl border-2 border-red-400 bg-red-50 p-4 space-y-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
              <span className="font-bold text-red-700 text-sm">⚠️ Processos Judiciais Encontrados</span>
            </div>
            <ul className="space-y-2 mt-1">
              {judicial.itens.map((item, i) => (
                <li key={i} className="text-sm flex flex-col gap-0.5">
                  <span className="text-red-800 font-medium">{item.descricao || 'Processo encontrado'}</span>
                  {item.fonte && <span className="text-xs text-red-500 uppercase tracking-wide">{item.fonte}</span>}
                  {item.url && (
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-red-600 underline hover:text-red-800 flex items-center gap-1 w-fit"
                    >
                      <Globe className="w-3 h-3" />
                      {item.url.length > 70 ? item.url.slice(0, 70) + '…' : item.url}
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )
      })()}
      {/* ── Pontos fortes / atenção ── */}
      {((latestApp?.ai_strengths as string[])?.length > 0 || (latestApp?.ai_risks as string[])?.length > 0) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {(latestApp?.ai_strengths as string[])?.length > 0 && (
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm text-emerald-700">Pontos Fortes</CardTitle></CardHeader>
              <CardContent>
                <ul className="space-y-1">
                  {(latestApp!.ai_strengths as string[]).map((p, i) => (
                    <li key={i} className="text-sm flex gap-2"><span className="text-emerald-500 shrink-0">✓</span>{p}</li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
          {(latestApp?.ai_risks as string[])?.length > 0 && (
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm text-amber-700">Pontos de Atenção</CardTitle></CardHeader>
              <CardContent>
                <ul className="space-y-1">
                  {(latestApp!.ai_risks as string[]).map((p, i) => (
                    <li key={i} className="text-sm flex gap-2"><span className="text-amber-500 shrink-0">!</span>{p}</li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* ── Formulário de Experiência (sem dados pessoais) ── */}
      {filteredAnswers.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Formulário de Experiência</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {filteredAnswers.map(a => (
              <div key={a.id} className="text-sm border-b pb-2 last:border-0">
                <p className="text-muted-foreground text-xs">{(a.form_questions as { question_text?: string } | null)?.question_text}</p>
                <p className="mt-0.5 font-medium whitespace-pre-wrap">{parseAnswer(a.answer_text)}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* ── Teste Cultural ── */}
      {cultureAnswers && cultureAnswers.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Teste Cultural</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {cultureAnswers.map(a => {
              const qc = a.culture_questions as { question_text?: string; culture_value?: string; options?: string[] } | null
              const opts: string[] = (qc?.options as string[]) || []
              const letter = (a.selected_option as string || '').toUpperCase()
              const idx = ['A', 'B', 'C', 'D'].indexOf(letter)
              const fullAnswer = idx >= 0 && opts[idx] ? opts[idx] : letter
              return (
              <div key={a.id} className="text-sm border-b pb-2 last:border-0 flex justify-between items-start gap-4">
                <div className="flex-1 min-w-0">
                  <p className="text-muted-foreground text-xs">{qc?.question_text}</p>
                  <p className="mt-0.5 font-medium leading-snug">{fullAnswer || '—'}</p>
                  <p className="text-xs text-muted-foreground">{qc?.culture_value}</p>
                </div>
                <span className={`text-sm font-bold shrink-0 ${(a.score || 0) >= 8 ? 'text-emerald-600' : (a.score || 0) >= 5 ? 'text-amber-600' : 'text-red-600'}`}>
                  {a.score ?? 0}/10
                </span>
              </div>
              )
            })}
          </CardContent>
        </Card>
      )}

      {/* ── Histórico ── */}
      {applications && applications.length > 1 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Histórico de Candidaturas</CardTitle></CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <thead><tr className="text-muted-foreground text-xs border-b">
                <th className="text-left pb-2">Data</th>
                <th className="text-left pb-2">Vaga</th>
                <th className="text-left pb-2">Status</th>
                <th className="text-left pb-2">Nota</th>
              </tr></thead>
              <tbody>
                {applications.map(a => (
                  <tr key={a.id} className="border-b last:border-0">
                    <td className="py-2">{formatDate(a.created_at)}</td>
                    <td className="py-2">{(a.jobs as { title?: string } | null)?.title || '—'}</td>
                    <td className="py-2">
                      <Badge className={`text-xs ${STATUS_COLORS[a.status as CandidateStatus]}`}>
                        {STATUS_LABELS[a.status as CandidateStatus] || a.status}
                      </Badge>
                    </td>
                    <td className="py-2">{a.final_score != null ? `${(a.final_score as number).toFixed(0)}%` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {/* ── Observações Internas ── */}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Observações Internas</CardTitle></CardHeader>
        <CardContent>
          <CandidateNotesEditor
            candidateId={id}
            applicationId={latestApp?.id}
            initialNotes={(notes || []).map(n => ({
              id: n.id as string,
              note: n.note as string,
              created_at: n.created_at as string,
              attachments: (n.attachments as AnexoNota[] | null) ?? [],
            }))}
          />
        </CardContent>
      </Card>

      {/* ── IP de Registro + Hora de Cadastro ── */}
      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        {candidate.ip_address && (
          <div className="flex items-center gap-1.5 border rounded-lg px-3 py-2 bg-gray-50">
            <Globe className="w-3.5 h-3.5 shrink-0" />
            <span>IP de cadastro: <code className="font-mono">{candidate.ip_address}</code></span>
          </div>
        )}
        <div className="flex items-center gap-1.5 border rounded-lg px-3 py-2 bg-gray-50">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          <span>Cadastrado em: <strong className="text-gray-700 font-medium">{formatDateTime(candidate.created_at)}</strong></span>
        </div>
      </div>

      {/* Em aviso prévio: o registro já existe, o que falta é o prazo correr.
          O painel mostra as datas e serve de porta para a carta, que costuma
          chegar depois. O botão de desligar continua logo abaixo — é por ele
          que se antecipa a saída, se a pessoa sair antes do fim do aviso. */}
      {emAviso && avisoAte && (
        <div className="mt-6 border-t pt-5 max-w-3xl">
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 sm:p-5 flex items-start gap-2.5">
            <Clock className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-sm font-bold text-gray-900">Cumprindo aviso prévio</p>
              <p className="text-[12.5px] text-gray-700 mt-0.5">
                De <strong>{dataBr((latestApp?.aviso_previo_inicio as string | null) ?? avisoAte)}</strong>{' '}
                a <strong>{dataBr(avisoAte)}</strong> (último dia trabalhado).
                No dia seguinte a ficha vai sozinha para os desligados e o acesso aos
                sistemas é encerrado.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* ── Desligar funcionário (rodapé) ── */}
      {podeDesligar && ['contratado', 'aprovado'].includes(currentStatus) && (
        <DesligarFuncionarioButton candidateId={id} applicationId={latestApp?.id} admissao={contextoAdmissao} />
      )}

      {/* Já desligado: voltar para outra empresa do grupo. */}
      {podeDesligar && currentStatus === 'desligado' && (
        <AdmitirNovamente candidateId={id} ctx={contextoAdmissao} saida={diaDaSaida} />
      )}

      {/* Desligado, ou em aviso: a carta pode chegar depois do registro. */}
      {podeDesligar && (currentStatus === 'desligado' || emAviso) && (
        <CartaDesligamento
          candidateId={id}
          applicationId={latestApp?.id}
          terminationData={(latestApp?.termination_data as { requester?: string; date?: string; letter?: { url: string; name: string; path: string } | null } | null) ?? null}
        />
      )}

      {/* ── Zona de perigo — somente Master ── */}
      {isMaster && <DeleteCandidateSection candidateId={id} candidateName={formatName(candidate.full_name)} />}

      </> /* fim aba Currículo */}

    </div>
  )
}
