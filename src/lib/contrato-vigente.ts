/**
 * Trava contra aba antiga.
 *
 * Ficha, Documentos, Dados para contrato e ASOs gravam a coluna inteira. Se
 * alguém estiver com a ficha aberta enquanto outra pessoa encerra o contrato e
 * admite em outra empresa, o próximo "Salvar" (ou o salvamento automático da
 * aba Documentos) traria a empresa e os documentos antigos de volta.
 *
 * A página carrega a marca do contrato que leu; cada gravação devolve essa
 * marca, e o servidor recusa quando o contrato já é outro. Quem nunca foi
 * admitido de novo tem marca vazia e nada muda.
 */

const CABECALHO = 'x-contrato-vigente'

export const ERRO_CONTRATO_TROCOU =
  'Esta pessoa foi admitida em outra empresa depois que você abriu esta página. Recarregue antes de salvar.'

/** Carimbo do último contrato encerrado; vazio quando não há nenhum. */
export function marcaDoContrato(historico: unknown): string {
  const lista = Array.isArray(historico) ? historico as { arquivada_em?: string; desligada_em?: string }[] : []
  return lista.filter(h => !!h?.desligada_em).at(-1)?.arquivada_em ?? ''
}

/** No navegador: a marca que a página do candidato carregou. */
export function cabecalhoDoContrato(): Record<string, string> {
  const el = document.querySelector<HTMLElement>('[data-contrato-vigente]')
  return { [CABECALHO]: el?.dataset.contratoVigente ?? '' }
}

/** No servidor: a tela que está gravando é de um contrato que já acabou? */
export function contratoTrocou(req: { headers: Headers }, historico: unknown): boolean {
  return (req.headers.get(CABECALHO) ?? '') !== marcaDoContrato(historico)
}
