import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { portalBridge } from '@/lib/portal-bridge'
import { emailDaMarca, escaparHtml } from '@/lib/portal-email'
import { hojeIso, somarDias, dataBr } from '@/lib/aviso-previo'
import { publicAppUrl } from '@/lib/helpers'

/**
 * Documentos da empresa a vencer → e-mail para master e gestor de RH, 7 dias
 * antes (pedido do dono, 14/12/2026). O sino do app já avisava; o e-mail é
 * para quem não abre o app todo dia.
 */

export const DIAS_AVISO_DOC = 7

export interface DocAVencer {
  id: string
  nome: string
  empresa: string
  tipo: string | null
  vence: string   // yyyy-mm-dd
  dias: number    // 0..7
}

/**
 * Documentos que vencem de hoje até daqui a 7 dias e ainda não foram
 * avisados NESTA validade. Normalmente cada um é pego exatamente a 7 dias;
 * a janela cobre documento cadastrado já perto do fim e dia em que o cron
 * não rodou.
 */
export async function documentosAVencer(): Promise<DocAVencer[]> {
  const supabase = await createSupabaseServiceClient()
  const hoje = hojeIso()
  const limite = somarDias(hoje, DIAS_AVISO_DOC)

  const { data, error } = await supabase
    .from('company_files')
    .select('id, name, empresa, category, expires_at')
    .eq('no_expiry', false)
    .gte('expires_at', hoje)
    .lte('expires_at', limite)
    .order('expires_at')
  if (error) throw new Error(error.message)
  if (!data?.length) return []

  const { data: avisados, error: erroAv } = await supabase
    .from('company_files_avisos')
    .select('company_file_id, expires_at')
    .in('company_file_id', data.map(d => d.id as string))
  if (erroAv) throw new Error(erroAv.message)
  const ja = new Set((avisados ?? []).map(a => `${a.company_file_id}|${a.expires_at}`))

  const inicio = Date.parse(hoje + 'T00:00:00Z')
  return data
    .filter(d => !ja.has(`${d.id}|${d.expires_at}`))
    .map(d => ({
      id: d.id as string,
      nome: String(d.name ?? 'Documento').trim(),
      empresa: String(d.empresa ?? '').trim() || 'Sem empresa',
      tipo: (d.category as string | null) || null,
      vence: d.expires_at as string,
      dias: Math.round((Date.parse(d.expires_at + 'T00:00:00Z') - inicio) / 86400000),
    }))
}

/** Master e gestor de RH ativos, só com e-mail da marca (o resto é recusado no envio). */
export async function destinatariosRh(): Promise<{ emails: string[]; erro: string | null }> {
  const r = await portalBridge<{ emails?: string[] }>('destinatarios_rh')
  if (!r) return { emails: [], erro: 'Portal não respondeu à lista de destinatários.' }
  const emails = [...new Set((r.emails ?? []).map(e => e.trim().toLowerCase()).filter(emailDaMarca))]
  return { emails, erro: emails.length ? null : 'Nenhum master ou gestor de RH com e-mail da empresa.' }
}

function quando(dias: number): string {
  if (dias <= 0) return 'vence hoje'
  if (dias === 1) return 'vence amanhã'
  return `vence em ${dias} dias`
}

export function montarEmail(d: DocAVencer): { assunto: string; html: string; texto: string } {
  const prazo = quando(d.dias)
  const link = `${publicAppUrl()}/admin/documentos-empresa`
  const assunto = `Documento ${prazo}: ${d.nome} - ${d.empresa}`
  const linha = (r: string, v: string) =>
    `<tr><td style="padding:6px 0;color:#5C6660">${r}</td><td style="padding:6px 0;text-align:right;font-weight:700;color:#1F4332">${escaparHtml(v)}</td></tr>`
  const html = `<!doctype html><html><body style="margin:0;background:#FAFAF7;font-family:Arial,Helvetica,sans-serif"><div style="max-width:480px;margin:0 auto;padding:24px"><div style="background:#fff;border:1px solid #E5E7E0;border-radius:16px;padding:28px"><h2 style="color:#1F4332;margin:0 0 8px">Documento da empresa ${prazo}</h2><p style="color:#3a3f3c;margin:0 0 14px;font-size:14px">Providencie a versão atualizada e anexe em Documentos da Empresa.</p><table style="width:100%;border-collapse:collapse;font-size:14px;color:#3a3f3c">${linha('Empresa', d.empresa)}${linha('Documento', d.nome)}${d.tipo ? linha('Tipo', d.tipo) : ''}${linha('Validade', dataBr(d.vence))}</table><a href="${link}" style="display:block;margin:18px 0 0;background:#1F4332;color:#fff;text-decoration:none;text-align:center;border-radius:12px;padding:12px;font-size:14px;font-weight:700">Abrir Documentos da Empresa</a><p style="color:#8A8F8B;font-size:12px;margin:18px 0 0">Enviado automaticamente pelo Banco de Talentos · Brownie do Ton.</p></div></div></body></html>`
  const texto = `Documento da empresa ${prazo}.\n\nEmpresa: ${d.empresa}\nDocumento: ${d.nome}\n${d.tipo ? `Tipo: ${d.tipo}\n` : ''}Validade: ${dataBr(d.vence)}\n\nAbrir: ${link}`
  return { assunto, html, texto }
}
