import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { COOKIE_VER_COMO, COOKIE_VER_COMO_PENDENTE, hashSegredo } from '@/lib/ver-como'

export const dynamic = 'force-dynamic'

/**
 * Encerra o "ver como o colaborador": marca a visualização como encerrada e
 * apaga o cookie (é a única gravação que o proxy deixa passar enquanto ele
 * existe). Sem autenticação de propósito: só desliga — nunca liga nada.
 */
export async function POST(req: NextRequest) {
  const segredo = req.cookies.get(COOKIE_VER_COMO)?.value
  if (segredo && segredo.length <= 200) {
    const supabase = await createSupabaseServiceClient()
    await supabase.from('ver_como_visualizacoes')
      .update({ encerrada_em: new Date().toISOString() })
      .eq('token_hash', hashSegredo(segredo))
      .is('encerrada_em', null)
  }
  const res = NextResponse.redirect(new URL('/admin', req.url), 303)
  for (const nome of [COOKIE_VER_COMO, COOKIE_VER_COMO_PENDENTE]) {
    // __Host-: a remoção também precisa de Secure e Path=/.
    res.cookies.set(nome, '', { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 0 })
  }
  return res
}
