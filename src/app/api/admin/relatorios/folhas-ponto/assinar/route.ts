import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { requirePermissionApi } from '@/lib/auth-guard'

export const dynamic = 'force-dynamic'

/**
 * POST /api/admin/relatorios/folhas-ponto/assinar   { ids: string[] }
 *
 * Links de vida curta para as folhas de ponto marcadas no Relatório, numa
 * chamada só. O ZIP é montado no NAVEGADOR (ver `zip-folhas-ponto.ts`): os
 * arquivos vêm do Storage direto para a máquina de quem baixou, sem passar
 * pela função — a Vercel corta resposta de função em ~4,5 MB.
 *
 * Recebe ids de `employee_files`, nunca caminhos: o caminho é lido aqui e só
 * de linhas do tipo folha de ponto, então a rota não serve para assinar
 * qualquer outro arquivo do bucket.
 */

const BUCKET = 'admission-docs'
const VALIDADE_SEGUNDOS = 60 * 30
const MAX_IDS = 3000
/** `.in()` vira querystring; 150 uuids cabem folgados na URL. */
const LOTE = 150
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(req: NextRequest) {
  try {
    // Mesma permissão da tela de Relatórios, de onde o botão sai.
    const denied = await requirePermissionApi('relatorios.ver')
    if (denied) return denied

    const body = await req.json().catch(() => ({}))
    const ids = Array.isArray(body.ids)
      ? [...new Set((body.ids as unknown[]).map(String).filter(i => UUID.test(i)))]
      : []
    if (ids.length === 0) return NextResponse.json({ error: 'Nenhuma folha de ponto informada.' }, { status: 400 })
    if (ids.length > MAX_IDS) return NextResponse.json({ error: 'Folhas demais de uma vez.' }, { status: 400 })

    const supabase = await createSupabaseServiceClient()

    const linhas: { id: string; file_path: string }[] = []
    for (let i = 0; i < ids.length; i += LOTE) {
      const { data, error } = await supabase.from('employee_files')
        .select('id, file_path')
        .eq('kind', 'folha_ponto')
        .in('id', ids.slice(i, i + LOTE))
      if (error) throw error
      for (const l of data ?? []) {
        const path = String(l.file_path ?? '').trim()
        if (path && !path.includes('..') && !path.startsWith('/')) linhas.push({ id: l.id as string, file_path: path })
      }
    }

    const urlPorPath = new Map<string, string>()
    const paths = [...new Set(linhas.map(l => l.file_path))]
    for (let i = 0; i < paths.length; i += LOTE) {
      const { data } = await supabase.storage.from(BUCKET).createSignedUrls(paths.slice(i, i + LOTE), VALIDADE_SEGUNDOS)
      for (const item of data ?? []) {
        if (item.signedUrl && item.path) urlPorPath.set(item.path, item.signedUrl)
      }
    }

    // Arquivo apagado do Storage não volta assinado: a tela avisa que faltou.
    const urls = linhas
      .map(l => ({ id: l.id, url: urlPorPath.get(l.file_path) }))
      .filter((l): l is { id: string; url: string } => !!l.url)

    return NextResponse.json({ urls })
  } catch (e) {
    console.error('[relatorios folhas-ponto assinar]', e)
    return NextResponse.json({ error: 'Não foi possível preparar as folhas de ponto.' }, { status: 500 })
  }
}
