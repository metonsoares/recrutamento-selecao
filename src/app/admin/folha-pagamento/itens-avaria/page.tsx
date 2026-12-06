import { requireAnyRole } from '@/lib/auth-guard'
import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { LANCAMENTOS } from '@/lib/folha-lancamentos'
import { sincronizarItensDoAppAvarias } from '@/lib/sincronizar-itens-avaria'
import { ItensAvariaClient, ItemAvaria } from './itens-avaria-client'
import { temCookieVerComo } from '@/lib/ver-como'

export const dynamic = 'force-dynamic'

/**
 * Itens de avaria — a lista de preços usada na tela de Avarias.
 *
 * Mesmo guard da tela de Avarias: quem lança é quem cadastra, e isso sai da
 * configuração do lançamento, não de uma segunda lista de perfis.
 */
export default async function ItensAvariaPage() {
  await requireAnyRole(LANCAMENTOS['avarias'].perfis)
  // O que está cadastrado no app Avarias e falta aqui entra sozinho.
  // Em "ver como o colaborador" nada grava: só lê o que já está aqui.
  if (!(await temCookieVerComo())) await sincronizarItensDoAppAvarias()
  const supabase = await createSupabaseServiceClient()

  const { data } = await supabase
    .from('avaria_itens').select('id, nome, valor, ativo').order('nome')

  const itens: ItemAvaria[] = (data ?? []).map(i => ({
    id: i.id as string,
    nome: i.nome as string,
    valor: Number(i.valor) || 0,
    ativo: i.ativo !== false,
  }))

  return <ItensAvariaClient itens={itens} />
}
