/**
 * Jornada de um dia a partir da linha da apuração do RHiD (SOMENTE LEITURA).
 * Arquivo puro, sem acesso a rede, para poder ser testado sozinho:
 *   node --test scripts/escalas/rhid-jornada.test.mjs
 *
 * Campos usados, com o mesmo significado que a tela "Apuração de Ponto" dá:
 *   listAfdtManutencao[]._typeClassification  Z = ignorada, F = falta,
 *                                             J = período justificado,
 *                                             qualquer outra = marcação
 *   listAfdtManutencao[]._typeRegister        P = pré-assinalada (não é batida)
 *   listAfdtManutencao[].dateTimeStr          yyyyMMddHHmm real da marcação
 *   folga + idAfdChangeFolga                  folga lançada à mão naquele dia
 *   compensado + idAfdChangeCompensacao       compensação lançada à mão
 *     (o id sozinho não basta: ele também existe quando a marca foi retirada)
 *   arquivadoSemApuracao, periodoEmAberto     dia que o RHiD não apurou
 *
 * `folga` sozinha NÃO vale como justificativa: ela também vem ligada pelo
 * horário contratual do RHiD, que não é a escala publicada no app.
 */

type Json = Record<string, unknown>

export interface JornadaDia {
  data: string
  ok: boolean
  /** Minutos desde 0h de `data`; depois da meia-noite passa de 1440. */
  batidas: number[]
  justificado_dia: boolean
  sem_almoco: boolean
}

/**
 * Batida antes desta hora é a saída do turno da véspera: o RHiD a registra no
 * dia do calendário. Nenhum turno publicado começa de madrugada.
 */
export const FIM_DA_MADRUGADA_MIN = 4 * 60

function diaDe(v: unknown): string | null {
  const m = String(v ?? '').match(/^(\d{4})-?(\d{2})-?(\d{2})/)
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null
}

function minutosDesde(dia: string, dateTimeStr: unknown): number | null {
  const m = String(dateTimeStr ?? '').match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})/)
  if (!m) return null
  const min = (Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - new Date(`${dia}T00:00:00Z`).getTime()) / 6e4
  return min > -1440 && min < 2880 ? min : null
}

export function jornadaDoDia(linha: Json): JornadaDia | null {
  const data = diaDe(linha.dateTimeStr ?? linha.date)
  if (!data) return null
  const falha: JornadaDia = { data, ok: false, batidas: [], justificado_dia: false, sem_almoco: false }
  if (linha.error != null && linha.error !== '') return falha
  if (linha.arquivadoSemApuracao || linha.periodoEmAberto) return falha

  // Dia sem marcação vem com a lista vazia ou nula; outro formato é falha.
  const lista = linha.listAfdtManutencao ?? []
  if (!Array.isArray(lista)) return falha

  const batidas = new Set<number>()
  let falta = false
  let justificado = false
  let semAlmoco = false
  for (const m of lista as Json[]) {
    const tipo = m?._typeClassification
    if (tipo === 'Z') continue
    if (tipo === 'F') { falta = true; continue }
    if (tipo === 'J') {
      if (/almo/i.test(String(m.abreviationJustification ?? ''))) semAlmoco = true
      else justificado = true
      continue
    }
    // Intervalo pré-assinalado: ninguém bate, então não há o que comparar.
    if (m?._typeRegister === 'P') { semAlmoco = true; continue }
    const min = minutosDesde(data, m?.dateTimeStr)
    // Marcação ilegível não pode virar falta nem intervalo errado.
    if (min == null) return falha
    batidas.add(min)
  }

  // A saída da véspera, de madrugada, não anula a folga deste dia.
  const trabalhou = [...batidas].some(m => m >= FIM_DA_MADRUGADA_MIN)
  const lancado = (linha.folga === true && linha.idAfdChangeFolga != null)
    || (linha.compensado === true && linha.idAfdChangeCompensacao != null)
  return {
    data,
    ok: true,
    batidas: [...batidas].sort((a, b) => a - b),
    justificado_dia: (justificado && !falta) || (!trabalhou && lancado),
    sem_almoco: semAlmoco,
  }
}

/**
 * Mesma pessoa com mais de um cadastro no RHiD: junta (uma lista por cadastro).
 * Uma falha invalida o dia. Cadastro sem linha naquele dia só é aceito se outro
 * trouxe batida ou justificativa: sem isso, "sem batida" pode ser leitura incompleta.
 */
export function juntarJornadas(data: string, porCadastro: JornadaDia[][]): JornadaDia {
  const doDia = porCadastro.flatMap(c => c.filter(p => p.data === data))
  const completo = porCadastro.every(c => c.some(p => p.data === data))
  const batidas = [...new Set(doDia.flatMap(p => p.batidas))].sort((a, b) => a - b)
  const justificado = doDia.some(p => p.justificado_dia)
  return {
    data,
    ok: doDia.length > 0 && doDia.every(p => p.ok) && (completo || batidas.length > 0 || justificado),
    batidas,
    justificado_dia: justificado,
    sem_almoco: doDia.some(p => p.sem_almoco),
  }
}

/**
 * Devolve `dias` com cada saída depois da meia-noite no dia em que o turno
 * começou. `dias` precisa ter um dia A MAIS no fim, que só empresta a madrugada
 * e não volta no resultado. Número ímpar de batidas sem poder ler o dia seguinte
 * é falha: a saída pode estar lá.
 */
export function moverMadrugada(dias: JornadaDia[]): JornadaDia[] {
  return dias.slice(0, -1).map((d, i) => {
    const seguinte = dias[i + 1]
    const batidas = [...new Set([
      ...d.batidas.filter(m => m >= FIM_DA_MADRUGADA_MIN),
      ...seguinte.batidas.filter(m => m < FIM_DA_MADRUGADA_MIN).map(m => m + 1440),
    ])].sort((a, b) => a - b)
    return { ...d, ok: d.ok && (seguinte.ok || batidas.length % 2 === 0), batidas }
  })
}
