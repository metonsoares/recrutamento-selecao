import { NextRequest, NextResponse } from 'next/server'
import { requireMasterApi } from '@/lib/auth-guard'
import { buscarAuditoria } from '@/lib/auditoria'

export const dynamic = 'force-dynamic'

/**
 * POST /api/admin/auditoria   { usuario: string | null, termo: string }
 *
 * Busca no histórico inteiro da Auditoria (só master). É POST para o termo,
 * que costuma ser nome de pessoa, não ir parar na URL; o proxy não registra
 * `/api/admin/audit*`, então buscar não cria evento.
 */
export async function POST(req: NextRequest) {
  const denied = await requireMasterApi()
  if (denied) return denied
  try {
    const b = await req.json().catch(() => ({})) as { usuario?: unknown; termo?: unknown }
    const usuario = typeof b.usuario === 'string' && b.usuario ? b.usuario.slice(0, 200) : null
    const termo = typeof b.termo === 'string' ? b.termo.slice(0, 100) : ''
    return NextResponse.json(await buscarAuditoria(usuario, termo))
  } catch (e) {
    console.error('[auditoria POST]', e)
    return NextResponse.json({ error: 'Erro ao buscar na auditoria.' }, { status: 500 })
  }
}
