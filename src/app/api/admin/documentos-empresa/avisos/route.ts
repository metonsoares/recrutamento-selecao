import { NextResponse } from 'next/server'
import { requireMasterApi } from '@/lib/auth-guard'
import { documentosAVencer, destinatariosRh, montarEmail } from '@/lib/aviso-docs-empresa'

export const dynamic = 'force-dynamic'

/**
 * GET /api/admin/documentos-empresa/avisos (só master)
 *
 * Prévia do aviso de vencimento: para quem vai e o que o cron mandaria agora.
 * NÃO envia nada — serve para conferir a configuração.
 */
export async function GET() {
  const denied = await requireMasterApi()
  if (denied) return denied
  try {
    const [{ emails, erro }, docs] = await Promise.all([destinatariosRh(), documentosAVencer()])
    return NextResponse.json({
      destinatarios: emails,
      erro,
      documentos: docs.map(d => ({ ...d, assunto: montarEmail(d).assunto })),
    })
  } catch (e) {
    console.error('[documentos-empresa avisos GET]', e)
    return NextResponse.json({ error: 'Erro ao montar a prévia.' }, { status: 500 })
  }
}
