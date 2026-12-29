import { requireAnyRole } from '@/lib/auth-guard'
import { PERFIS_TEMPLATES, rhVeTemplate } from '@/lib/templates-acesso'
import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { TemplatesManager, ContractTemplate } from './templates-manager'

export const dynamic = 'force-dynamic'

export default async function TemplatesContratoPage() {
  const role = await requireAnyRole(PERFIS_TEMPLATES)
  const ehMaster = role === 'master'
  const supabase = await createSupabaseServiceClient()
  const [{ data: templates }, { data: companies }] = await Promise.all([
    supabase.from('contract_templates').select('*').order('created_at', { ascending: false }),
    supabase.from('companies').select('apelido, razao_social'),
  ])
  const companyOptions = (companies || [])
    .map(c => c.apelido || c.razao_social)
    .filter((v): v is string => !!v)
    .sort((a, b) => a.localeCompare(b, 'pt-BR'))

  // O Gestor RH vê os modelos em PDF e os que o próprio RH adicionou; os
  // contratos em Word, com variáveis, continuam sendo só do Master.
  const todos = (templates || []) as ContractTemplate[]
  const visiveis = ehMaster ? todos : todos.filter(rhVeTemplate)

  return <TemplatesManager initialTemplates={visiveis} companyOptions={companyOptions} ehMaster={ehMaster} />
}
