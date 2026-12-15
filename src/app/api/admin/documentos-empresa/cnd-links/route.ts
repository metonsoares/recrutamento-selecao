import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServiceClient, createSupabaseServerClient } from '@/lib/supabase-server'
import { requireMasterApi } from '@/lib/auth-guard'
import { CNDS_PADRAO } from '@/lib/cnd-padrao'

export const dynamic = 'force-dynamic'

/**
 * PUT /api/admin/documentos-empresa/cnd-links   { links: { [chave]: url } }
 *
 * O master troca o site de emissão de uma CND padrão. Link igual ao padrão do
 * código (ou vazio) apaga a troca e volta ao padrão.
 */
export async function PUT(req: NextRequest) {
  try {
    const denied = await requireMasterApi()
    if (denied) return denied

    const body = await req.json().catch(() => ({}))
    const links = (body?.links ?? {}) as Record<string, unknown>

    const server = await createSupabaseServerClient()
    const { data: { user } } = await server.auth.getUser()
    const supabase = await createSupabaseServiceClient()

    for (const c of CNDS_PADRAO) {
      if (!(c.chave in links)) continue
      const url = String(links[c.chave] ?? '').trim()
      if (!url || url === c.urlPadrao) {
        const { error } = await supabase.from('cnd_links').delete().eq('chave', c.chave)
        if (error) throw error
        continue
      }
      if (!/^https:\/\/[^\s]+$/i.test(url) || url.length > 500) {
        return NextResponse.json({ error: `Link inválido para ${c.nome}: use um endereço https://.` }, { status: 400 })
      }
      const { error } = await supabase.from('cnd_links').upsert({
        chave: c.chave, url, atualizado_por: user?.email ?? null, atualizado_em: new Date().toISOString(),
      })
      if (error) throw error
    }

    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('[documentos-empresa cnd-links PUT]', e)
    return NextResponse.json({ error: 'Não foi possível salvar os links.' }, { status: 500 })
  }
}
