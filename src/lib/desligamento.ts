/**
 * O último dia de trabalho de quem foi desligado ('AAAA-MM-DD'), ou null.
 *
 * Não é um campo só, e ler o campo errado tira a pessoa do mês em que saiu:
 *
 *  - Aviso prévio trabalhado: `termination_data.date` é o INÍCIO do aviso; o
 *    último dia está em `termination_data.aviso_fim`. Um aviso de 24/11 a
 *    23/12 é saída em dezembro, não em novembro.
 *  - Desligamento sem aviso: `termination_data.date` é o próprio dia.
 *  - Desligado pelo seletor de status: não há `termination_data`; sobra
 *    `terminated_at`, que é a hora do clique (o melhor que se tem).
 *
 * O que o RH digitou vale mais do que o carimbo do sistema: `terminated_at`
 * pode ser posterior ao fim do aviso quando o desligamento é concluído à mão.
 */
export function diaDoDesligamento(app: { termination_data?: unknown; terminated_at?: unknown }): string | null {
  const dados = (app.termination_data ?? {}) as { date?: unknown; aviso_fim?: unknown }
  const ehDia = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)

  if (ehDia(dados.aviso_fim)) return dados.aviso_fim
  if (ehDia(dados.date)) return dados.date

  const carimbo = typeof app.terminated_at === 'string' ? new Date(app.terminated_at) : null
  if (!carimbo || Number.isNaN(carimbo.getTime())) return null
  // 'en-CA' escreve AAAA-MM-DD; o dia é o de Brasília, não o UTC.
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(carimbo)
}
