/**
 * ZIP das folhas de ponto, uma pasta por colaborador.
 *
 * Pedido do dono em 14/12/2026: marcar as pessoas no Relatório e baixar as
 * folhas de ponto de todas de uma vez.
 *
 * Roda NO NAVEGADOR, como o das advertências: os arquivos vêm do Storage
 * direto para a máquina de quem baixou — por uma rota da Vercel, o corte de
 * ~4,5 MB da função estouraria já com poucas folhas. Os links saem assinados
 * em lote numa chamada só (`/api/admin/relatorios/folhas-ponto/assinar`).
 */

export interface FolhaParaZip {
  id: string
  reference: string | null
  file_name: string | null
  file_path: string | null
}

export interface PessoaFolhas {
  nome: string
  folhas: FolhaParaZip[]
}

/** Tira do nome o que pasta e sistema de arquivos recusam. */
function limpar(nome: string, limite = 80): string {
  return nome
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limite)
    .replace(/[.\s]+$/, '') || 'sem-nome'
}

/** "11/2026" → "2026-11", que ordena sozinho na pasta; o resto só é limpo. */
function rotuloCompetencia(ref: string | null): string {
  const s = (ref ?? '').trim()
  if (!s) return 'sem competencia'
  const m = s.match(/^(\d{1,2})[/\-.](\d{4})$/)
  if (m) return `${m[2]}-${m[1].padStart(2, '0')}`
  return limpar(s, 40)
}

function separarExtensao(nome: string | null, caminho: string | null): { base: string; ext: string } {
  const original = (nome || caminho?.split('/').pop() || 'folha').split('?')[0]
  const ponto = original.lastIndexOf('.')
  const ext = ponto > 0 ? original.slice(ponto + 1).toLowerCase() : ''
  if (/^[a-z0-9]{1,5}$/.test(ext)) return { base: original.slice(0, ponto), ext }
  const doCaminho = (caminho ?? '').split('?')[0].split('.').pop()?.toLowerCase() ?? ''
  return { base: original, ext: /^[a-z0-9]{1,5}$/.test(doCaminho) ? doCaminho : 'pdf' }
}

async function assinar(ids: string[]): Promise<Map<string, string>> {
  const res = await fetch('/api/admin/relatorios/folhas-ponto/assinar', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  })
  const d = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(d.error || 'Não foi possível preparar as folhas de ponto.')
  return new Map(((d.urls ?? []) as { id: string; url: string }[]).map(u => [u.id, u.url]))
}

/**
 * Monta o ZIP. Baixa poucos arquivos por vez (não todos juntos, para não
 * afogar a rede de quem está na loja) e devolve o que não deu para incluir —
 * a tela avisa em vez de entregar um pacote silenciosamente incompleto.
 */
export async function gerarZipFolhasPonto(
  pessoas: PessoaFolhas[],
  aoProgredir?: (feitos: number, total: number) => void,
): Promise<{ blob: Blob; arquivos: number; falhas: string[] }> {
  const { default: PizZip } = await import('pizzip')
  const zip = new PizZip()
  const falhas: string[] = []
  let arquivos = 0

  const urls = await assinar(pessoas.flatMap(p => p.folhas.map(f => f.id)))

  // Nome final de cada arquivo decidido antes de baixar: duas folhas com a
  // mesma competência e o mesmo nome não podem se sobrescrever no ZIP.
  const tarefas: { pessoa: string; caminho: string; id: string }[] = []
  for (const pessoa of pessoas) {
    const pasta = limpar(pessoa.nome)
    const usados = new Set<string>()
    for (const f of pessoa.folhas) {
      const { base, ext } = separarExtensao(f.file_name, f.file_path)
      const raiz = `${rotuloCompetencia(f.reference)} - ${limpar(base, 60)}`
      let nome = `${raiz}.${ext}`
      let n = 2
      while (usados.has(nome.toLowerCase())) nome = `${raiz} (${n++}).${ext}`
      usados.add(nome.toLowerCase())
      tarefas.push({ pessoa: pessoa.nome, caminho: `${pasta}/${nome}`, id: f.id })
    }
  }

  let feitos = 0
  aoProgredir?.(0, tarefas.length)
  let proxima = 0
  async function trabalhador() {
    while (proxima < tarefas.length) {
      const t = tarefas[proxima++]
      try {
        const url = urls.get(t.id)
        if (!url) throw new Error('arquivo não encontrado')
        const r = await fetch(url)
        if (!r.ok) throw new Error('falha ao baixar')
        zip.file(t.caminho, new Uint8Array(await r.arrayBuffer()), { binary: true })
        arquivos += 1
      } catch (e) {
        falhas.push(`${t.pessoa} — ${t.caminho.split('/').pop()}: ${(e as Error).message}`)
      }
      aoProgredir?.(++feitos, tarefas.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, tarefas.length) }, trabalhador))

  // Sem compressão: PDF e imagem já vêm comprimidos; recomprimir só gasta CPU.
  return { blob: zip.generate({ type: 'blob' }) as Blob, arquivos, falhas }
}
