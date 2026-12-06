import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServerClient, createSupabaseServiceClient } from '@/lib/supabase-server'
import { resolvePortalRole } from '@/lib/portal-perfil'
import { perfilToRole } from '@/lib/permissions'
import {
  COOKIE_VER_COMO, COOKIE_VER_COMO_PENDENTE, VER_COMO_MINUTOS, VER_COMO_PENDENTE_MINUTOS,
  hashSegredo, lerPasse, novoSegredoCookie,
} from '@/lib/ver-como'

export const dynamic = 'force-dynamic'


function pagina(mensagem: string, status: number): NextResponse {
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Ver como</title></head>
<body style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;background:#f6f6f4;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px">
<div style="max-width:420px;background:#fff;border-radius:16px;padding:24px;box-shadow:0 4px 16px rgba(0,0,0,.08);text-align:center">
<p style="margin:0 0 16px;color:#1F4332;font-size:15px;line-height:1.45">${mensagem}</p>
<a href="/admin" style="color:#1F4332;font-weight:600">Ir para o Recrutamento</a></div></body></html>`
  const res = new NextResponse(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  })
  apagar(res, COOKIE_VER_COMO_PENDENTE)
  return res
}

/** Apaga um cookie __Host- (o navegador só aceita a remoção com Secure e Path=/). */
function apagar(res: NextResponse, nome: string) {
  res.cookies.set(nome, '', { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 0 })
}

/**
 * Abre o "ver como o colaborador" a partir do passe assinado pelo Portal
 * (lib/ver-como.ts explica o desenho). `?t=<passe>` vem do olho do Portal;
 * `?pendente=1` é a volta depois do login, com o passe guardado num cookie.
 */
export async function GET(req: NextRequest) {
  const pendente = req.nextUrl.searchParams.get('pendente') === '1'
  const bruto = pendente
    ? req.cookies.get(COOKIE_VER_COMO_PENDENTE)?.value
    : req.nextUrl.searchParams.get('t')
  const passe = lerPasse(bruto)
  if (!passe) {
    return pagina('Este link de visualização não vale mais. Volte ao Portal e clique no olho de novo.', 400)
  }

  // Quem abre precisa estar logado AQUI como o próprio master do passe.
  const auth = await createSupabaseServerClient()
  const { data: { user } } = await auth.auth.getUser()
  if (!user) {
    // Guarda o passe (curto, httpOnly) e manda entrar; depois do login o proxy
    // traz de volta para cá com ?pendente=1.
    const res = NextResponse.redirect(new URL('/login?ver_como=1', req.url))
    res.cookies.set(COOKIE_VER_COMO_PENDENTE, bruto as string, {
      httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: VER_COMO_PENDENTE_MINUTOS * 60,
    })
    return res
  }
  const email = (user.email ?? '').trim().toLowerCase()
  if (!email || email !== passe.m.trim().toLowerCase()) {
    return pagina('Este link foi gerado para outro usuário. Entre com o seu login de master e tente de novo pelo Portal.', 403)
  }
  if ((await resolvePortalRole(email)) !== 'master') {
    return pagina('Só o master pode ver o Recrutamento como outra pessoa.', 403)
  }
  const perfil = passe.p.trim().toLowerCase()
  if (perfil === 'master') {
    return pagina('Não é possível ver como outro master.', 403)
  }
  const alvoRole = perfilToRole(perfil)

  const supabase = await createSupabaseServiceClient()
  // Uma visualização por vez: a anterior (se houver) termina agora.
  const anterior = req.cookies.get(COOKIE_VER_COMO)?.value
  if (anterior && anterior.length <= 200) {
    await supabase.from('ver_como_visualizacoes')
      .update({ encerrada_em: new Date().toISOString() })
      .eq('token_hash', hashSegredo(anterior))
      .is('encerrada_em', null)
  }

  const segredo = novoSegredoCookie()
  const expira = new Date(Date.now() + VER_COMO_MINUTOS * 60 * 1000)
  const { error } = await supabase.from('ver_como_visualizacoes').insert({
    token_hash: hashSegredo(segredo),
    nonce: passe.j,
    master_user_id: user.id,
    master_email: email,
    alvo_email: passe.a.trim().toLowerCase(),
    alvo_nome: passe.n?.slice(0, 200) ?? null,
    alvo_perfil: perfil.slice(0, 40),
    alvo_role: alvoRole,
    colaborador_id: passe.c && /^[0-9a-f-]{36}$/i.test(passe.c) ? passe.c : null,
    expira_em: expira.toISOString(),
  })
  if (error) {
    if (error.code === '23505') {
      return pagina('Este link de visualização já foi usado. Volte ao Portal e clique no olho de novo.', 409)
    }
    console.error('[ver-como] registro falhou', error.code)
    return pagina('Não foi possível abrir a visualização. Tente de novo pelo Portal.', 500)
  }

  const res = NextResponse.redirect(new URL('/admin', req.url))
  res.headers.set('Cache-Control', 'no-store')
  res.cookies.set(COOKIE_VER_COMO, segredo, {
    httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: VER_COMO_MINUTOS * 60,
  })
  apagar(res, COOKIE_VER_COMO_PENDENTE)
  res.cookies.delete('bdt_preview_perfil')
  return res
}
