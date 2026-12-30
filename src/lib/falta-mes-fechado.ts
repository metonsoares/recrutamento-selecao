import { confirmarExclusao } from '@/components/confirmar-exclusao'

/**
 * Lado da tela do aviso de folha já aprovada (ver `folha-fechada.ts`).
 *
 * As rotas de falta respondem 409 com `mes_fechado: true` quando o mês da
 * falta já tem folha aprovada. Quem chama repete o pedido com a confirmação
 * só depois de a pessoa ler o aviso e escolher seguir.
 */

export interface RespostaFalta {
  ok: boolean
  /** A pessoa leu o aviso e desistiu: nada foi gravado e não é erro. */
  cancelado?: boolean
  json: Record<string, unknown>
}

/** Pergunta padrão: mostra o aviso da rota e pede a decisão. */
export function perguntarFolhaFechada(aviso: string, acao: 'lancar' | 'remover'): Promise<boolean> {
  return confirmarExclusao(
    `${aviso} ${acao === 'lancar' ? 'Lançar mesmo assim?' : 'Remover mesmo assim?'}`,
    {
      titulo: 'Folha já aprovada',
      confirmar: acao === 'lancar' ? 'Lançar mesmo assim' : 'Remover mesmo assim',
      destrutivo: false,
    },
  )
}

/**
 * Faz a chamada; se a rota avisar que a folha do mês está fechada, pergunta e
 * só então repete com `confirmado = true`.
 */
export async function comAvisoDeFolhaFechada(
  chamar: (confirmado: boolean) => Promise<Response>,
  perguntar: (aviso: string) => Promise<boolean>,
): Promise<RespostaFalta> {
  let res = await chamar(false)
  let json = await res.json().catch(() => ({})) as Record<string, unknown>
  if (res.status === 409 && json.mes_fechado === true) {
    const seguir = await perguntar(String(json.aviso ?? json.error ?? ''))
    if (!seguir) return { ok: false, cancelado: true, json }
    res = await chamar(true)
    json = await res.json().catch(() => ({})) as Record<string, unknown>
  }
  return { ok: res.ok, json }
}
