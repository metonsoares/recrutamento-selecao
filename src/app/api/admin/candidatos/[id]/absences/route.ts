import { NextRequest, NextResponse } from 'next/server'
import { conferirData } from '@/lib/helpers'
import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { requirePermissionApi } from '@/lib/auth-guard'
import { avisoFolhaFechada, folhaFechadaPara } from '@/lib/folha-fechada'

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const denied = await requirePermissionApi('ficha.ferias')
    if (denied) return denied
    const { id } = await params
    const supabase = await createSupabaseServiceClient()
    const { data, error } = await supabase
      .from('absences')
      .select('*')
      .eq('candidate_id', id)
      .order('absence_date', { ascending: false })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ absences: data })
  } catch (err) {
    console.error('[absences GET]', err)
    return NextResponse.json({ error: 'Erro interno.' }, { status: 500 })
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const denied = await requirePermissionApi('ficha.ferias')
    if (denied) return denied
    const { id } = await params
    const { absence_date, days, kind, comment, em_aberto, confirmar_mes_fechado } = await req.json()
    if (!absence_date) return NextResponse.json({ error: 'Data é obrigatória.' }, { status: 400 })
    const problemaData = conferirData(absence_date, 'A data da falta')
    if (problemaData) return NextResponse.json({ error: problemaData }, { status: 400 })
    const supabase = await createSupabaseServiceClient()

    // Mês com folha já aprovada: a falta não entra na folha fechada. A rota
    // avisa e só grava quando a tela devolve a confirmação de quem lança.
    if (confirmar_mes_fechado !== true) {
      const fechada = await folhaFechadaPara(supabase, id, String(absence_date))
      if (fechada) {
        const aviso = avisoFolhaFechada(fechada, 'lancar')
        return NextResponse.json({ error: aviso, aviso, mes_fechado: true }, { status: 409 })
      }
    }

    const { data, error } = await supabase
      .from('absences')
      .insert({
        candidate_id: id,
        absence_date,
        // Afastamento em aberto não tem contagem: a duração sai da data de
        // início até hoje, por isso `days` fica zerado em vez de um palpite.
        days: em_aberto === true ? 0 : Math.max(1, Number(days) || 1),
        kind: kind === 'afastamento' ? 'afastamento' : 'injustificada',
        em_aberto: kind === 'afastamento' && em_aberto === true,
        comment: comment || null,
      })
      .select()
      .single()
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })
    return NextResponse.json({ absence: data })
  } catch (err) {
    console.error('[absences POST]', err)
    return NextResponse.json({ error: 'Erro interno.' }, { status: 500 })
  }
}
