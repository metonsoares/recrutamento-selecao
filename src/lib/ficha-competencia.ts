/**
 * Qual ficha de admissão valia num mês.
 *
 * Transferir de empresa arquiva a ficha antiga em `admission_form_history` e
 * a ficha ATIVA passa a ser a da empresa nova, com a data de admissão nova.
 * Quem olhar só a ficha ativa, portanto, vê o colaborador na empresa de hoje
 * e "ainda não admitido" nos meses anteriores — foi assim que agosto perdeu
 * duas pessoas que trabalharam agosto inteiro na ACRM.
 *
 * A folha de um mês tem que enxergar o mês: a ficha que vale é a que estava
 * em vigor quando aquele mês fechou.
 */

export interface FichaComHistorico {
  admission_form?: unknown
  admission_form_history?: unknown
}

type Ficha = Record<string, unknown>

/**
 * A ficha vigente no ÚLTIMO dia da competência (`fim` = 'AAAA-MM-DD').
 *
 * Ficha arquivada DEPOIS do fim do mês ainda era a ficha daquele mês. Entre
 * várias, vale a primeira arquivada — a que fechou o mês. Transferência no
 * meio do mês fica com a empresa em que o mês terminou: é uma escolha, e a
 * alternativa (dividir a folha do mesmo colaborador em duas empresas) seria
 * pior de conferir.
 */
export function fichaDaCompetencia(app: FichaComHistorico, fim: string): Ficha | null {
  const ativa = (app.admission_form as Ficha | null) ?? null
  const historico = Array.isArray(app.admission_form_history)
    ? (app.admission_form_history as Ficha[])
    : []

  const anteriores = historico
    .filter(h => {
      const carimbo = typeof h?.arquivada_em === 'string' ? h.arquivada_em.slice(0, 10) : ''
      return carimbo > fim
    })
    .sort((a, b) => String(a.arquivada_em).localeCompare(String(b.arquivada_em)))

  return anteriores[0] ?? ativa
}

/**
 * Vínculo (`status`) que valia no mês. Quem era contratado e voltou como
 * intermitente não pode sumir da gorjeta e do Caju dos meses em que era
 * contratado — nem o contrário.
 */
export function vinculoDaCompetencia(app: FichaComHistorico & { status?: unknown }, fim: string): string {
  const historico = Array.isArray(app.admission_form_history) ? (app.admission_form_history as Ficha[]) : []
  const encerrado = historico
    .filter(h => !!h?.vinculo_no_contrato && String(h.arquivada_em ?? '').slice(0, 10) > fim)
    .sort((a, b) => String(a.arquivada_em).localeCompare(String(b.arquivada_em)))[0]
  return String(encerrado?.vinculo_no_contrato ?? app.status ?? '')
}

/**
 * A pessoa estava entre um contrato e outro durante o mês INTEIRO.
 *
 * Só acontece com quem foi desligado e admitido de novo: nos meses do
 * intervalo, `fichaDaCompetencia` devolve a ficha do contrato já encerrado
 * (é a que ainda não tinha sido substituída), e sem esta pergunta a folha
 * cobraria um mês em que ninguém trabalhou. No mês da saída a pessoa continua
 * aparecendo, na empresa de onde saiu.
 */
export function foraDaCompetencia(app: FichaComHistorico, fim: string): boolean {
  const saida = fichaDaCompetencia(app, fim)?.desligada_em
  return typeof saida === 'string' && saida !== '' && saida < `${fim.slice(0, 7)}-01`
}
