import { NextRequest, NextResponse } from 'next/server'
import { autorizarMcp, registrarEspelho } from '@/lib/mcp-rh/auth'
import { ErroEspelho, idsDoPedido, prepararEspelho } from '@/lib/mcp-rh/espelho'

// PDF original de um espelho de ponto aprovado, para o servidor MCP do Portal
// (Edge Function bdt-mcp). Mesma autenticação de /api/mcp/rh: o token OAuth,
// conferido de novo no Portal a cada chamada.
//
// Body: { funcionario_id, documento_id, conteudo?: boolean }
//   conteudo ausente/false → só os metadados (JSON);
//   conteudo true          → os bytes (application/pdf), sem base64.
// A autorização inteira é refeita nos dois casos. Nada sai com conteúdo sem a
// entrega gravada na auditoria do Portal — inclusive para quem chama direto.
// O motivo da recusa fica só lá: `auditado` diz ao bdt-mcp que já foi gravado.

export const maxDuration = 60
export const dynamic = 'force-dynamic'

const SEM_CACHE = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }

export async function POST(req: NextRequest) {
  const authorization = req.headers.get('authorization')
  const ctx = await autorizarMcp(authorization)
  if (!ctx) return NextResponse.json({ error: 'nao_autorizado' }, { status: 401, headers: SEM_CACHE })

  const corpo = await req.json().catch(() => null)
  const args = corpo && typeof corpo === 'object' && !Array.isArray(corpo) ? corpo as Record<string, unknown> : {}

  const entrega = args.conteudo === true
  const ids = idsDoPedido(args)

  try {
    if (!ids) throw new ErroEspelho('acesso_negado', 'ids inválidos')
    const { dados, bytes, evidencia } = await prepararEspelho(ids, ctx, authorization)
    if (!entrega) return NextResponse.json({ dados, evidencia }, { headers: SEM_CACHE })

    const registro = await registrarEspelho(authorization, {
      ...ids, entrega, status: 'ok', evidencia, sha256: dados.sha256, bytes: dados.tamanho_bytes,
    })
    if (registro === 'limite') return recusar(new ErroEspelho('limite', 'limite'), true)
    if (registro === 'negado') throw new ErroEspelho('acesso_negado', 'aprovação retirada durante o download')
    if (registro !== 'ok') throw new ErroEspelho('falha_transitoria', 'auditoria indisponível')
    return new Response(bytes, {
      headers: {
        ...SEM_CACHE,
        'Content-Type': dados.mime,
        'Content-Disposition': `attachment; filename="${dados.nome_arquivo}"`,
        'Content-Length': String(dados.tamanho_bytes),
        'X-Espelho-Sha256': dados.sha256,
      },
    })
  } catch (e) {
    const erro = e instanceof ErroEspelho ? e : new ErroEspelho('falha_transitoria', 'falha interna')
    if (!(e instanceof ErroEspelho)) console.error('[mcp-rh espelho]', e instanceof Error ? e.name : 'erro')
    const registro = ids && await registrarEspelho(authorization, {
      ...ids, entrega, status: erro.codigo === 'acesso_negado' ? 'negado' : 'erro', motivo: erro.motivo,
    })
    return recusar(erro, registro === 'ok' || registro === 'limite')
  }
}

function recusar(erro: ErroEspelho, auditado: boolean) {
  return NextResponse.json(
    { error: erro.codigo, mensagem: erro.message, auditado },
    { status: erro.status, headers: SEM_CACHE },
  )
}
