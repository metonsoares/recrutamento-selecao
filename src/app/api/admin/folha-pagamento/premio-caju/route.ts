import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServiceClient, createSupabaseServerClient } from '@/lib/supabase-server'
import { requireMasterApi } from '@/lib/auth-guard'

interface ItemEntrada {
  candidate_id: string
  nome: string
  cargo?: string | null
  empresa_id?: string | null
  empresa_nome?: string | null
  valor: number
}

/**
 * POST — aprova (ou reaprova) o fechamento do Prêmio Caju de uma competência.
 * Grava um snapshot dos premiados: se o cadastro do colaborador mudar depois,
 * o histórico do mês continua fiel ao que foi aprovado. Somente Master.
 */
export async function POST(req: NextRequest) {
  try {
    const denied = await requireMasterApi()
    if (denied) return denied

    const body = await req.json().catch(() => ({}))
    const competencia = String(body.competencia ?? '')       // yyyy-mm-01
    if (!/^\d{4}-\d{2}-01$/.test(competencia)) {
      return NextResponse.json({ error: 'Competência inválida.' }, { status: 400 })
    }
    const itens = Array.isArray(body.itens) ? (body.itens as ItemEntrada[]) : []
    if (itens.length === 0) {
      return NextResponse.json({ error: 'Nenhum colaborador para aprovar.' }, { status: 400 })
    }

    const valorPadrao = Number(body.valor_padrao)
    const supabase = await createSupabaseServiceClient()

    const auth = await createSupabaseServerClient()
    const { data: { user } } = await auth.auth.getUser()

    const total = itens.reduce((s, i) => s + (Number(i.valor) || 0), 0)

    // Ciclo da competência (reaprovar sobrescreve o fechamento anterior).
    const { data: ciclo, error: erroCiclo } = await supabase
      .from('premio_caju_ciclos')
      .upsert({
        competencia,
        valor_padrao: Number.isFinite(valorPadrao) ? valorPadrao : 0,
        total: Math.round(total * 100) / 100,
        aprovado_por: user?.email ?? null,
        aprovado_em: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }, { onConflict: 'competencia' })
      .select()
      .single()
    if (erroCiclo) return NextResponse.json({ error: erroCiclo.message }, { status: 400 })

    // Reaprovação: se veio com filtro de empresa, substitui SÓ aquela empresa —
    // sem o filtro, substitui o mês inteiro. Antes apagava tudo e aprovar uma
    // segunda empresa zerava a primeira.
    const escopoEmpresa = body.escopo_empresa ? String(body.escopo_empresa) : null
    if (escopoEmpresa) {
      await supabase.from('premio_caju_itens')
        .delete().eq('ciclo_id', ciclo.id).eq('empresa_id', escopoEmpresa)
    } else {
      await supabase.from('premio_caju_itens').delete().eq('ciclo_id', ciclo.id)
    }

    // Quem o master marcou "sem direito" neste mês nunca entra no fechamento,
    // mesmo que a tela (aberta antes da marcação) ainda o mande.
    const { data: semDireito } = await supabase
      .from('premio_caju_sem_direito').select('candidate_id').eq('competencia', competencia)
    const foraDoMes = new Set((semDireito ?? []).map(s => s.candidate_id as string))

    const linhas = itens
      .filter(i => i.candidate_id && Number(i.valor) > 0 && !foraDoMes.has(i.candidate_id))
      .map(i => ({
        ciclo_id: ciclo.id as string,
        candidate_id: i.candidate_id,
        nome: i.nome,
        cargo: i.cargo ?? null,
        empresa_id: i.empresa_id || null,
        empresa_nome: i.empresa_nome ?? null,
        valor: Math.round((Number(i.valor) || 0) * 100) / 100,
      }))

    if (linhas.length > 0) {
      const { error } = await supabase.from('premio_caju_itens').insert(linhas)
      if (error) return NextResponse.json({ error: error.message }, { status: 400 })
    }

    // Total do ciclo = mês inteiro (pode ter sido aprovado empresa por empresa).
    const { data: todos } = await supabase
      .from('premio_caju_itens').select('valor').eq('ciclo_id', ciclo.id)
    const totalMes = (todos ?? []).reduce((s, i) => s + Number(i.valor), 0)
    await supabase.from('premio_caju_ciclos')
      .update({ total: Math.round(totalMes * 100) / 100 })
      .eq('id', ciclo.id)

    const totalAprovado = linhas.reduce((s, l) => s + l.valor, 0)
    return NextResponse.json({ ok: true, aprovados: linhas.length, total: totalAprovado, total_mes: totalMes })
  } catch (err) {
    console.error('[premio-caju POST]', err)
    return NextResponse.json({ error: 'Erro interno.' }, { status: 500 })
  }
}

/**
 * PATCH — altera o valor do prêmio de UM colaborador num mês já aprovado
 * e recalcula o total do fechamento. Somente Master.
 */
export async function PATCH(req: NextRequest) {
  try {
    const denied = await requireMasterApi()
    if (denied) return denied

    const body = await req.json().catch(() => ({}))
    const candidateId = String(body.candidate_id ?? '')
    const competencia = String(body.competencia ?? '')
    const valor = Number(body.valor)
    if (!candidateId || !/^\d{4}-\d{2}-01$/.test(competencia)) {
      return NextResponse.json({ error: 'Informe o colaborador e a competência.' }, { status: 400 })
    }
    if (!Number.isFinite(valor) || valor <= 0) {
      return NextResponse.json({ error: 'Valor inválido.' }, { status: 400 })
    }

    const supabase = await createSupabaseServiceClient()

    const { data: ciclo } = await supabase
      .from('premio_caju_ciclos').select('id').eq('competencia', competencia).maybeSingle()
    if (!ciclo) return NextResponse.json({ error: 'Fechamento não encontrado.' }, { status: 404 })

    const { error } = await supabase
      .from('premio_caju_itens')
      .update({ valor: Math.round(valor * 100) / 100 })
      .eq('ciclo_id', ciclo.id).eq('candidate_id', candidateId)
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })

    const { data: restantes } = await supabase
      .from('premio_caju_itens').select('valor').eq('ciclo_id', ciclo.id)
    const totalMes = (restantes ?? []).reduce((s, i) => s + Number(i.valor), 0)
    await supabase.from('premio_caju_ciclos')
      .update({ total: Math.round(totalMes * 100) / 100, updated_at: new Date().toISOString() })
      .eq('id', ciclo.id)

    return NextResponse.json({ ok: true, total_mes: totalMes })
  } catch (err) {
    console.error('[premio-caju PATCH]', err)
    return NextResponse.json({ error: 'Erro interno.' }, { status: 500 })
  }
}

/**
 * DELETE — remove o prêmio de UM colaborador numa competência.
 * Recalcula o total do mês; se o mês ficar sem ninguém, o ciclo é apagado
 * (o mês volta a aparecer como não aprovado). Somente Master.
 */
export async function DELETE(req: NextRequest) {
  try {
    const denied = await requireMasterApi()
    if (denied) return denied

    const body = await req.json().catch(() => ({}))
    const candidateId = String(body.candidate_id ?? '')
    const competencia = String(body.competencia ?? '')
    if (!candidateId || !/^\d{4}-\d{2}-01$/.test(competencia)) {
      return NextResponse.json({ error: 'Informe o colaborador e a competência.' }, { status: 400 })
    }

    const supabase = await createSupabaseServiceClient()

    const { data: ciclo } = await supabase
      .from('premio_caju_ciclos').select('id').eq('competencia', competencia).maybeSingle()
    if (!ciclo) return NextResponse.json({ error: 'Fechamento não encontrado.' }, { status: 404 })

    const { error } = await supabase
      .from('premio_caju_itens').delete()
      .eq('ciclo_id', ciclo.id).eq('candidate_id', candidateId)
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })

    const { data: restantes } = await supabase
      .from('premio_caju_itens').select('valor').eq('ciclo_id', ciclo.id)

    if (!restantes || restantes.length === 0) {
      await supabase.from('premio_caju_ciclos').delete().eq('id', ciclo.id)
      return NextResponse.json({ ok: true, ciclo_removido: true })
    }

    const totalMes = restantes.reduce((s, i) => s + Number(i.valor), 0)
    await supabase.from('premio_caju_ciclos')
      .update({ total: Math.round(totalMes * 100) / 100, updated_at: new Date().toISOString() })
      .eq('id', ciclo.id)

    return NextResponse.json({ ok: true, total_mes: totalMes })
  } catch (err) {
    console.error('[premio-caju DELETE]', err)
    return NextResponse.json({ error: 'Erro interno.' }, { status: 500 })
  }
}
