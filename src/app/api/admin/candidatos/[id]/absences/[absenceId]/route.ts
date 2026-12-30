import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { requirePermissionApi } from '@/lib/auth-guard'
import { avisoFolhaFechada, folhaFechadaPara } from '@/lib/folha-fechada'

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; absenceId: string }> },
) {
  try {
    const denied = await requirePermissionApi('ficha.ferias')
    if (denied) return denied
    const { absenceId } = await params
    const supabase = await createSupabaseServiceClient()

    // Falta de mês com folha já aprovada: remover da ficha não tira o desconto
    // da folha fechada. Avisa antes; `?confirmar_mes_fechado=1` segue.
    if (req.nextUrl.searchParams.get('confirmar_mes_fechado') !== '1') {
      const { data: falta, error: erroFalta } = await supabase.from('absences')
        .select('candidate_id, absence_date').eq('id', absenceId).maybeSingle()
      if (erroFalta) return NextResponse.json({ error: erroFalta.message }, { status: 500 })
      const fechada = falta
        ? await folhaFechadaPara(supabase, String(falta.candidate_id), String(falta.absence_date))
        : null
      if (fechada) {
        const aviso = avisoFolhaFechada(fechada, 'remover')
        return NextResponse.json({ error: aviso, aviso, mes_fechado: true }, { status: 409 })
      }
    }

    const { error } = await supabase.from('absences').delete().eq('id', absenceId)
    if (error) return NextResponse.json({ error: error.message }, { status: 400 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[absences DELETE]', err)
    return NextResponse.json({ error: 'Erro interno.' }, { status: 500 })
  }
}
