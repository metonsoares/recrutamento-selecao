import { redirect } from 'next/navigation'
import { getEffectiveRole } from '@/lib/portal-perfil'
import { buscarAuditoria, resumoAuditoria } from '@/lib/auditoria'
import { AuditoriaManager } from './auditoria-manager'

export const dynamic = 'force-dynamic'

export default async function AuditoriaPage() {
  // Perfil AO VIVO do Portal (metadata pode estar desatualizado).
  const { user, role } = await getEffectiveRole()
  if (!user) redirect('/login')
  if (role !== 'master') redirect('/admin')

  const [resumo, inicial] = await Promise.all([resumoAuditoria(), buscarAuditoria(null, '')])

  return <AuditoriaManager resumo={resumo} inicial={inicial} />
}
