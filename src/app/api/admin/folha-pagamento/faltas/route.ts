import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServiceClient, createSupabaseServerClient } from '@/lib/supabase-server'
import { requireAnyRoleApi } from '@/lib/auth-guard'

/**
 * POST — aprova (ou reaprova) as faltas do mês, depois de conferidas contra o
 * RHiD (pedido do dono em 08/12/2026).
 *
 * Fica no par genérico folha_ciclos/folha_itens com tipo 'faltas':
 *   quantidade  = dias de falta lançados no app
 *   quantidade2 = dias de falta segundo o RHiD
 *   observacao  = datas e, se houver, o que não bateu
 * O fechamento da folha ignora esse tipo (as faltas continuam vindo de
 * `absences`); a aprovação é o registro de que o mês foi conferido.
 * Reaprovar substitui o mês inteiro.
 */

interface ItemEntrada {
  candidate_id: string
  nome: string
  cargo?: string | null
  empresa_id?: string | null
  empresa_nome?: string | null
  dias?: unknown
  rhid?: unknown
  /** Cargo de confiança: o número foi informado à mão — guarda mesmo se for zero. */
  manual?: boolean
  observacao?: string | null
}

function inteiro(v: unknown): number {
  const n = Math.trunc(Number(v))
  return Number.isFinite(n) && n > 0 ? n : 0
}

export async function POST(req: NextRequest) {
  try {
    const denied = await requireAnyRoleApi(['master', 'gestor_rh'])
    if (denied) return denied

    const body = await req.json().catch(() => ({}))
    const competencia = String(body.competencia ?? '')
    if (!/^\d{4}-\d{2}-01$/.test(competencia)) {
      return NextResponse.json({ error: 'Competência inválida.' }, { status: 400 })
    }

    const itens = (Array.isArray(body.itens) ? body.itens : []) as ItemEntrada[]
    const linhasBase = itens
      .filter(i => i && typeof i.candidate_id === 'string' && i.candidate_id)
      // Cargo de confiança com número manual fica mesmo com zero (o mês reabre preenchido).
      .filter(i => i.manual === true || inteiro(i.dias) > 0 || inteiro(i.rhid) > 0)
      .map(i => ({
        candidate_id: i.candidate_id,
        nome: String(i.nome ?? '').trim() || '—',
        cargo: i.cargo ?? null,
        empresa_id: i.empresa_id || null,
        empresa_nome: i.empresa_nome ?? null,
        quantidade: inteiro(i.dias),
        quantidade2: inteiro(i.rhid),
        observacao: String(i.observacao ?? '').trim().slice(0, 500) || null,
      }))

    // A aprovação decide o que conta nas férias (lib/faltas-aprovadas): vale a
    // hora em que a tela LEU as faltas, não a do clique. Assim a falta lançada
    // por outra pessoa enquanto a tela estava aberta não entra aprovada sem
    // ter sido vista; ela fica aguardando a próxima aprovação.
    const agora = Date.now()
    const lido = Date.parse(String(body.lido_em ?? ''))
    if (!Number.isNaN(lido) && lido < agora - 12 * 60 * 60 * 1000) {
      return NextResponse.json(
        { error: 'Esta tela está aberta há muito tempo. Recarregue a página e aprove de novo.' },
        { status: 409 },
      )
    }
    const aprovadoEm = new Date(Number.isNaN(lido) ? agora : Math.min(lido, agora)).toISOString()

    const supabase = await createSupabaseServiceClient()
    const auth = await createSupabaseServerClient()
    const { data: { user } } = await auth.auth.getUser()

    const totalApp = linhasBase.reduce((s, l) => s + l.quantidade, 0)
    const totalRhid = linhasBase.reduce((s, l) => s + l.quantidade2, 0)

    const { data: ciclo, error: erroCiclo } = await supabase
      .from('folha_ciclos')
      .upsert({
        tipo: 'faltas',
        competencia,
        total_valor: 0,
        total_qtd: totalApp,
        total_qtd2: totalRhid,
        aprovado_por: user?.email ?? null,
        aprovado_em: aprovadoEm,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'tipo,competencia' })
      .select('id')
      .single()
    if (erroCiclo) return NextResponse.json({ error: erroCiclo.message }, { status: 400 })

    // Reaprovar substitui o mês inteiro.
    await supabase.from('folha_itens').delete().eq('ciclo_id', ciclo.id)

    if (linhasBase.length > 0) {
      const { error } = await supabase.from('folha_itens')
        .insert(linhasBase.map(l => ({ ...l, ciclo_id: ciclo.id as string })))
      if (error) return NextResponse.json({ error: error.message }, { status: 400 })
    }

    return NextResponse.json({ ok: true, colaboradores: linhasBase.length, dias: totalApp, dias_rhid: totalRhid })
  } catch (err) {
    console.error('[faltas POST]', err)
    return NextResponse.json({ error: 'Erro interno.' }, { status: 500 })
  }
}
