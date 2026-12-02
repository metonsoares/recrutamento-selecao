import PizZip from 'pizzip'
import Docxtemplater from 'docxtemplater'
import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { caminhoNoBucket } from '@/lib/arquivo-url'

const BUCKET_TEMPLATES = 'admission-docs'

/**
 * Remove o "$" que precede variáveis (templates escritos como ${"campo"}),
 * inclusive quando o $ e a { estão em runs XML diferentes do Word.
 */
function stripDollarBeforeTags(zip: PizZip) {
  const targets = Object.keys(zip.files).filter(n =>
    /^word\/(document|header\d*|footer\d*)\.xml$/.test(n)
  )
  for (const name of targets) {
    const xml = zip.file(name)?.asText()
    if (!xml) continue
    const cleaned = xml.replace(/\$((?:<[^>]+>)*\{)/g, '$1')
    if (cleaned !== xml) zip.file(name, cleaned)
  }
}

/**
 * Baixa o arquivo do template. `contract_templates.file_url` guarda o link
 * PÚBLICO do bucket `admission-docs`, mas o bucket ficou privado na
 * remediação de segurança (02/06/2026) e o link passou a dar erro — o que
 * travava "gerar contrato a partir de template" inteiro. Arquivo do nosso
 * Storage é lido com a service role; link externo continua por fetch.
 */
export async function baixarTemplate(templateUrl: string): Promise<Buffer | null> {
  const caminho = caminhoNoBucket(templateUrl, BUCKET_TEMPLATES)
  if (caminho) {
    const supabase = await createSupabaseServiceClient()
    const { data, error } = await supabase.storage.from(BUCKET_TEMPLATES).download(caminho)
    if (error || !data) return null
    return Buffer.from(await data.arrayBuffer())
  }
  const res = await fetch(templateUrl)
  if (!res.ok) return null
  return Buffer.from(await res.arrayBuffer())
}

/** Gera um .docx preenchido a partir do template + variáveis (mantém formatação). */
export async function generateDocxFromTemplate(templateUrl: string, variables: Record<string, string>): Promise<Buffer> {
  const buf = await baixarTemplate(templateUrl)
  if (!buf) throw new Error('Falha ao baixar o template.')
  const zip = new PizZip(buf)
  stripDollarBeforeTags(zip)
  const doc = new Docxtemplater(zip, { paragraphLoop: true, linebreaks: true, nullGetter: () => '' })
  doc.render(variables)
  return doc.getZip().generate({ type: 'nodebuffer' }) as Buffer
}
