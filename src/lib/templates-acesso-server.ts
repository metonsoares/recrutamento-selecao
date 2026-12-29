import { NextResponse } from 'next/server'
import { getEffectiveRole } from '@/lib/portal-perfil'
import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { rhGerenciaTemplate } from '@/lib/templates-acesso'

/**
 * Guard das rotas que ALTERAM um modelo (editar, mapear variáveis, remover).
 * Devolve a resposta de erro ou `null` quando pode seguir.
 *
 * A tela esconde os botões pelo mesmo critério, mas é aqui que a regra vale:
 * sem isto, o Gestor RH alteraria um contrato do Master chamando a rota direto.
 */
export async function exigirGestaoDoTemplate(id: string): Promise<NextResponse | null> {
  const { user, role } = await getEffectiveRole()
  if (!user) return NextResponse.json({ error: 'Não autorizado.' }, { status: 401 })
  if (role === 'master') return null
  if (role !== 'gestor_rh') {
    return NextResponse.json({ error: 'Sem permissão para esta ação.' }, { status: 403 })
  }
  const supabase = await createSupabaseServiceClient()
  const { data: tpl } = await supabase
    .from('contract_templates').select('file_type, created_by_role').eq('id', id).maybeSingle()
  if (!tpl) return NextResponse.json({ error: 'Template não encontrado.' }, { status: 404 })
  if (!rhGerenciaTemplate(tpl)) {
    return NextResponse.json({ error: 'Este modelo só pode ser alterado pelo administrador master.' }, { status: 403 })
  }
  return null
}
