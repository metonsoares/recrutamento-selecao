import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServiceClient, createSupabaseServerClient } from '@/lib/supabase-server'
import { requireMasterApi } from '@/lib/auth-guard'

/**
 * Prêmio Caju — "sem direito no mês", decisão do master com motivo escrito.
 * Vale só para a competência marcada: a pessoa sai de quem vai receber e fica
 * de fora do fechamento ao aprovar. Somente Master.
 */

function lerEntrada(body: Record<string, unknown>) {
  const competencia = String(body.competencia ?? '')
  const candidateId = String(body.candidate_id ?? '')
  const valido = /^\d{4}-\d{2}-01$/.test(competencia) && /^[0-9a-f-]{36}$/i.test(candidateId)
  return { competencia, candidateId, valido }
}

/** POST — marca (ou troca o motivo de) uma pessoa sem direito no mês. */
export async function POST(req: NextRequest) {
  try {
    const denied = await requireMasterApi()
    if (denied) return denied

    const body = await req.json().catch(() => ({}))
    const { competencia, candidateId, valido } = lerEntrada(body)
    if (!valido) {
      return NextResponse.json({ error: 'Informe o colaborador e a competência.' }, { status: 400 })
    }
    const motivo = String(body.motivo ?? '').trim()
    if (motivo.length < 3) {
      return NextResponse.json({ error: 'Escreva o motivo.' }, { status: 400 })
    }
    if (motivo.length > 500) {
      return NextResponse.json({ error: 'Motivo muito longo (até 500 caracteres).' }, { status: 400 })
    }

    const auth = await createSupabaseServerClient()
    const { data: { user } } = await auth.auth.getUser()

    const supabase = await createSupabaseServiceClient()
    const { error } = await supabase
      .from('premio_caju_sem_direito')
      .upsert({
        competencia,
        candidate_id: candidateId,
        motivo,
        marcado_por: user?.email ?? null,
        marcado_em: new Date().toISOString(),
      }, { onConflict: 'competencia,candidate_id' })
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })

    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[premio-caju sem-direito POST]', err)
    return NextResponse.json({ error: 'Erro interno.' }, { status: 500 })
  }
}

/** DELETE — desfaz a marcação: a pessoa volta às regras automáticas do mês. */
export async function DELETE(req: NextRequest) {
  try {
    const denied = await requireMasterApi()
    if (denied) return denied

    const body = await req.json().catch(() => ({}))
    const { competencia, candidateId, valido } = lerEntrada(body)
    if (!valido) {
      return NextResponse.json({ error: 'Informe o colaborador e a competência.' }, { status: 400 })
    }

    const supabase = await createSupabaseServiceClient()
    const { error } = await supabase
      .from('premio_caju_sem_direito')
      .delete()
      .eq('competencia', competencia)
      .eq('candidate_id', candidateId)
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })

    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[premio-caju sem-direito DELETE]', err)
    return NextResponse.json({ error: 'Erro interno.' }, { status: 500 })
  }
}
