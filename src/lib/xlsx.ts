// Gera um .xlsx real (OOXML) sem dependência extra — o projeto já usa pizzip.
// O PizZip entra por import() dinâmico: importado no topo, ele ia junto no
// bundle de 7 rotas (~80 KB) por causa de um botão que raramente é clicado.
// Usa inlineStr para texto, evitando a tabela de sharedStrings.

type Celula = string | number | null | undefined

function escapar(v: string): string {
  return v
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // Remove caracteres de controle que invalidam o XML
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
}

/** Referência da coluna: 0 → A, 25 → Z, 26 → AA. */
function coluna(i: number): string {
  let s = ''
  let n = i
  do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1 } while (n >= 0)
  return s
}

function celulaXml(ref: string, valor: Celula, negrito: boolean): string {
  const estilo = negrito ? ' s="1"' : ''
  if (valor === null || valor === undefined || valor === '') return `<c r="${ref}"${estilo}/>`
  if (typeof valor === 'number' && Number.isFinite(valor)) {
    return `<c r="${ref}"${estilo}><v>${valor}</v></c>`
  }
  return `<c r="${ref}"${estilo} t="inlineStr"><is><t xml:space="preserve">${escapar(String(valor))}</t></is></c>`
}

/**
 * Monta a planilha e devolve um Blob pronto para download.
 * A primeira linha é tratada como cabeçalho (negrito).
 */
export async function gerarXlsx(linhas: Celula[][], nomeAba = 'Planilha1'): Promise<Blob> {
  return gerarXlsxAbas([{ nome: nomeAba, linhas, negrito: [0] }])
}

export interface AbaXlsx {
  nome: string
  linhas: Celula[][]
  /** Índices (base 0) das linhas em negrito — cabeçalho, título. */
  negrito?: number[]
}

/**
 * Nome de aba que o Excel aceita: até 31 caracteres, sem : \ / ? * [ ],
 * e sem repetir (duas abas iguais corrompem o arquivo).
 */
function nomesDeAba(nomes: string[]): string[] {
  const usados = new Set<string>()
  return nomes.map((bruto, i) => {
    const base = (bruto.replace(/[:\\/?*[\]]/g, ' ').replace(/\s+/g, ' ').trim() || `Planilha${i + 1}`).slice(0, 31)
    let nome = base
    for (let n = 2; usados.has(nome.toLowerCase()); n++) {
      const sufixo = ` (${n})`
      nome = base.slice(0, 31 - sufixo.length) + sufixo
    }
    usados.add(nome.toLowerCase())
    return nome
  })
}

/** Planilha com várias abas (ex.: uma por empresa). */
export async function gerarXlsxAbas(abas: AbaXlsx[]): Promise<Blob> {
  const { default: PizZip } = await import('pizzip')
  const nomes = nomesDeAba(abas.map(a => a.nome))

  const sheets = abas.map(aba => {
    const negrito = new Set(aba.negrito ?? [0])
    const linhasXml = aba.linhas.map((linha, i) => {
      const celulas = linha
        .map((valor, j) => celulaXml(`${coluna(j)}${i + 1}`, valor, negrito.has(i)))
        .join('')
      return `<row r="${i + 1}">${celulas}</row>`
    }).join('')
    const colunas = Math.max(1, ...aba.linhas.map(l => l.length))
    const larguras = Array.from({ length: colunas }, (_, j) => `<col min="${j + 1}" max="${j + 1}" width="28" customWidth="1"/>`).join('')
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<cols>${larguras}</cols><sheetData>${linhasXml}</sheetData></worksheet>`
  })

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${nomes.map((n, i) => `<sheet name="${escapar(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('\n')}
<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="1"><fill><patternFill patternType="none"/></fill></fills>
<borders count="1"><border/></borders>
<cellStyleXfs count="1"><xf/></cellStyleXfs>
<cellXfs count="2"><xf xfId="0"/><xf xfId="0" fontId="1" applyFont="1"/></cellXfs>
</styleSheet>`

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('\n')}
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`

  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`

  const zip = new PizZip()
  zip.file('[Content_Types].xml', contentTypes)
  zip.folder('_rels')!.file('.rels', rels)
  const xl = zip.folder('xl')!
  xl.file('workbook.xml', workbook)
  xl.file('styles.xml', styles)
  xl.folder('_rels')!.file('workbook.xml.rels', workbookRels)
  const pasta = xl.folder('worksheets')!
  sheets.forEach((s, i) => pasta.file(`sheet${i + 1}.xml`, s))

  return zip.generate({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }) as Blob
}

/** Dispara o download de um Blob no navegador. */
export function baixarArquivo(blob: Blob, nomeArquivo: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = nomeArquivo
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}
