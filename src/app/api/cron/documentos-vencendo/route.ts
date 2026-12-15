import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { documentosAVencer, destinatariosRh, montarEmail } from '@/lib/aviso-docs-empresa'
import { enviarEmailPortal } from '@/lib/portal-email'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * GET /api/cron/documentos-vencendo — uma vez por dia (vercel.json, 08h de
 * Brasília). Um e-mail por documento da empresa a 7 dias de vencer, para
 * master e gestor de RH. Registra o envio por documento + validade para não
 * repetir; documento renovado volta a ser avisado na validade nova.
 *
 * Fora de `/api/admin` de propósito (o proxy não exige sessão aqui): quem
 * autoriza é o segredo do cron, e ele FALHA FECHADO.
 */
export async function GET(req: NextRequest) {
  const segredo = process.env.CRON_SECRET
  if (!segredo) {
    console.error('[cron documentos-vencendo] CRON_SECRET ausente — recusando por precaução')
    return NextResponse.json({ error: 'Cron não configurado.' }, { status: 503 })
  }
  if (req.headers.get('authorization') !== `Bearer ${segredo}`) {
    return NextResponse.json({ error: 'Não autorizado.' }, { status: 401 })
  }

  try {
    const docs = await documentosAVencer()
    if (docs.length === 0) return NextResponse.json({ ok: true, avisados: 0 })

    const { emails, erro } = await destinatariosRh()
    if (erro) {
      console.error('[cron documentos-vencendo]', erro)
      return NextResponse.json({ error: erro }, { status: 502 })
    }

    const supabase = await createSupabaseServiceClient()
    let avisados = 0
    const falhas: string[] = []
    for (const d of docs) {
      const m = montarEmail(d)
      const ok: string[] = []
      for (const para of emails) {
        const e = await enviarEmailPortal(para, m.assunto, m.html, m.texto)
        if (e) falhas.push(`${d.id}: ${e}`); else ok.push(para)
      }
      // Só marca como avisado se chegou a alguém: senão amanhã tenta de novo.
      if (ok.length > 0) {
        const { error } = await supabase.from('company_files_avisos')
          .upsert({ company_file_id: d.id, expires_at: d.vence, destinatarios: ok, enviado_em: new Date().toISOString() })
        if (error) console.error('[cron documentos-vencendo] registro', d.id, error.message)
        avisados++
      }
    }
    console.log(`[cron documentos-vencendo] ${avisados}/${docs.length} documento(s) avisado(s) para ${emails.length} pessoa(s)`
      + (falhas.length ? `; falhas: ${falhas.join(' | ')}` : ''))
    return NextResponse.json({ ok: true, avisados, falhas: falhas.length })
  } catch (e) {
    console.error('[cron documentos-vencendo]', e)
    return NextResponse.json({ error: 'Erro ao avisar documentos.' }, { status: 500 })
  }
}
