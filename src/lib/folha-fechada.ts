import type { createSupabaseServiceClient } from '@/lib/supabase-server'
import { fimDoMes, rotuloMes } from '@/lib/competencia'
import { fichaDaCompetencia } from '@/lib/ficha-competencia'

/**
 * A folha do mês de uma falta já foi aprovada?
 *
 * O fechamento aprovado é um retrato: guarda as faltas do dia da aprovação e
 * não recalcula. A ficha, porém, continua aceitando lançar e remover falta de
 * qualquer mês — foi assim que novembro/2026 fechou com 0 faltas para quem
 * depois ganhou 22 dias na ficha, e outubro ficou com 2 faltas que a ficha já
 * não tem. Quem lança precisa saber disso NA HORA, não numa conferência.
 *
 * Aqui só se responde a pergunta; quem chama decide o que fazer (as rotas de
 * falta devolvem 409 e a tela pergunta se segue mesmo assim).
 */

export interface FolhaFechada {
  /** 'AAAA-MM-01' */
  competencia: string
  empresa: string | null
  aprovado_em: string | null
}

type Banco = Awaited<ReturnType<typeof createSupabaseServiceClient>>

/**
 * Folha aprovada que alcança a pessoa naquele mês, ou null.
 *
 * Vale a folha em que a pessoa consta; se ela não consta em nenhuma (saiu
 * antes, entrou depois), vale a da empresa em que estava no mês. Empresa cuja
 * folha do mês ainda não foi aprovada não gera aviso: a falta entra quando
 * aprovarem.
 */
export async function folhaFechadaPara(
  supabase: Banco, candidateId: string, dataDaFalta: string,
): Promise<FolhaFechada | null> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dataDaFalta)) return null
  const competencia = `${dataDaFalta.slice(0, 7)}-01`

  // Erro de leitura não pode virar "folha aberta": a rota devolve 500 e nada
  // é gravado sem a conferência.
  const { data: ciclos, error: erroCiclos } = await supabase.from('fechamento_ciclos')
    .select('id, empresa_id, empresa_nome, aprovado_em').eq('competencia', competencia)
  if (erroCiclos) throw new Error(erroCiclos.message)
  if (!ciclos || ciclos.length === 0) return null

  const comoResposta = (c: (typeof ciclos)[number]): FolhaFechada => ({
    competencia,
    empresa: (c.empresa_nome as string | null) ?? null,
    aprovado_em: (c.aprovado_em as string | null) ?? null,
  })

  const { data: item, error: erroItem } = await supabase.from('fechamento_itens')
    .select('ciclo_id').eq('candidate_id', candidateId)
    .in('ciclo_id', ciclos.map(c => c.id as string)).limit(1).maybeSingle()
  if (erroItem) throw new Error(erroItem.message)
  if (item) {
    const ciclo = ciclos.find(c => c.id === item.ciclo_id)
    if (ciclo) return comoResposta(ciclo)
  }

  const { data: app, error: erroApp } = await supabase.from('applications')
    .select('admission_form, admission_form_history')
    .eq('candidate_id', candidateId).eq('is_latest', true).maybeSingle()
  if (erroApp) throw new Error(erroApp.message)
  const empresaId = String(fichaDaCompetencia(app ?? {}, fimDoMes(competencia))?.selected_company_id ?? '')
  const daEmpresa = empresaId ? ciclos.find(c => String(c.empresa_id ?? '') === empresaId) : undefined
  return daEmpresa ? comoResposta(daEmpresa) : null
}

/** dd/mm/aaaa no fuso de Brasília (a aprovação é gravada em UTC). */
function diaDaAprovacao(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo' }).format(d)
}

/** O texto que a tela mostra antes de deixar seguir. */
export function avisoFolhaFechada(f: FolhaFechada, acao: 'lancar' | 'remover'): string {
  const empresa = f.empresa ? ` (${f.empresa})` : ''
  const quando = diaDaAprovacao(f.aprovado_em)
  const cabeca = `A folha de ${rotuloMes(f.competencia)}${empresa} já foi aprovada${quando ? ` em ${quando}` : ''}.`
  return acao === 'lancar'
    ? `${cabeca} A falta fica registrada na ficha, mas não entra na folha fechada.`
    : `${cabeca} Remover a falta da ficha não altera a folha fechada.`
}
