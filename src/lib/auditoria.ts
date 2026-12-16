import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { contemBusca, semAcento } from '@/lib/helpers'
import { rotuloDaAcao, type EventoAuditoria } from '@/lib/auditoria-rotulos'

/**
 * Leitura da Auditoria. As contas e a busca são feitas no banco (migration
 * 045) porque o PostgREST corta qualquer lista em 1000 linhas.
 *
 * USO SÓ NO SERVIDOR. Quem chama confere antes se é master.
 */

export interface ResumoAuditoria {
  total: number
  hoje: number
  desde: string | null
  usuarios: { email: string; total: number; ultimo: string }[]
}

export interface LinhaAuditoria extends EventoAuditoria {
  id: string
  user_email: string | null
  ip: string | null
  created_at: string
  /** Candidato envolvido, quando o caminho aponta para um. */
  nome: string | null
}

export interface BuscaAuditoria {
  total: number
  linhas: LinhaAuditoria[]
}

export async function resumoAuditoria(): Promise<ResumoAuditoria> {
  const supabase = await createSupabaseServiceClient()
  const { data, error } = await supabase.rpc('auditoria_resumo')
  if (error) throw new Error(error.message)
  return data as ResumoAuditoria
}

export async function buscarAuditoria(usuario: string | null, termo: string): Promise<BuscaAuditoria> {
  const supabase = await createSupabaseServiceClient()
  const t = semAcento(termo)

  // O rótulo ("Desligou o colaborador") não está gravado no banco: acha aqui
  // quais tipos de evento têm o termo no rótulo e manda a lista deles.
  let formas: string[] = []
  if (t) {
    const { data, error } = await supabase.rpc('auditoria_formas')
    if (error) throw new Error(error.message)
    formas = ((data ?? []) as (EventoAuditoria & { forma: string })[])
      .filter(f => contemBusca(rotuloDaAcao(f), t))
      .map(f => f.forma)
  }

  const { data, error } = await supabase.rpc('auditoria_buscar', {
    p_email: usuario, p_termo: t || null, p_formas: formas, p_limite: 500,
  })
  if (error) throw new Error(error.message)
  return data as BuscaAuditoria
}
