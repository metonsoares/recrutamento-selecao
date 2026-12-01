/**
 * Traz para a lista de "Itens de avaria" do Recrutamento o que está cadastrado
 * no app Avarias do Portal e ainda não existe aqui.
 *
 * Pedido do dono em 01/12/2026. Só ACRESCENTA: item que já existe (mesmo nome,
 * ignorando acento, caixa e espaço) não é tocado — nem o valor —, porque o
 * preço daqui pode ter sido ajustado de propósito pelo RH.
 *
 * Roda no servidor, ao abrir Avarias e Itens de avaria. Se o Portal não
 * responder, não faz nada: a tela abre com a lista que já existe.
 */
import { createSupabaseServiceClient } from './supabase-server'
import { portalBridge } from './portal-bridge'

/** "Taça de Água " e "taca de agua" são o mesmo item. */
function chave(nome: string): string {
  return nome.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
}

export async function sincronizarItensDoAppAvarias(): Promise<number> {
  const resp = await portalBridge<{ itens?: { nome: string; valor: number }[] }>('avarias_itens')
  const doApp = Array.isArray(resp?.itens) ? resp.itens : []
  if (doApp.length === 0) return 0

  const supabase = await createSupabaseServiceClient()
  const { data: existentes } = await supabase.from('avaria_itens').select('nome')
  const conhecidos = new Set((existentes ?? []).map(i => chave(String(i.nome))))

  const novos = doApp
    .map(i => ({ nome: String(i.nome ?? '').replace(/\s+/g, ' ').trim().slice(0, 120), valor: Number(i.valor) }))
    .filter(i => i.nome.length >= 2 && Number.isFinite(i.valor) && i.valor > 0 && !conhecidos.has(chave(i.nome)))

  if (novos.length === 0) return 0
  const { error } = await supabase.from('avaria_itens').insert(novos)
  if (error) {
    console.error('[sincronizar itens de avaria]', error.message)
    return 0
  }
  return novos.length
}
