/**
 * Relatório de contratados (botão "Exportar" da lista de Contratados).
 *
 * Pedido do dono em 04/12/2026: uma janela para marcar o que entra no
 * relatório; cabeçalho com a empresa e o CNPJ, uma empresa por página; o nome
 * do funcionário sempre sai.
 *
 * Esta lista é a fonte única dos campos — a janela desenha os checkboxes a
 * partir dela e a rota da API só devolve o que está aqui. Campo sensível tem
 * permissão própria (a mesma que abre a aba correspondente na ficha): quem
 * não tem não vê o checkbox, e a API também não entrega.
 */
import type { Permission } from '@/lib/permissions'

export type CampoRelatorio =
  | 'cargo' | 'telefone' | 'cpf' | 'endereco' | 'email'
  | 'admissao' | 'salario' | 'advertencias' | 'banco'

export interface DefCampo {
  key: CampoRelatorio
  rotulo: string
  /** Permissão exigida além de `colaboradores.ver` (que abre a tela). */
  perm?: Permission
}

export const CAMPOS_RELATORIO: DefCampo[] = [
  { key: 'cargo', rotulo: 'Cargo' },
  { key: 'telefone', rotulo: 'Telefone' },
  { key: 'cpf', rotulo: 'CPF', perm: 'ficha.admissao' },
  { key: 'endereco', rotulo: 'Endereço', perm: 'ficha.admissao' },
  { key: 'email', rotulo: 'E-mail' },
  { key: 'admissao', rotulo: 'Data de admissão', perm: 'ficha.admissao' },
  { key: 'salario', rotulo: 'Salário', perm: 'ficha.admissao' },
  { key: 'advertencias', rotulo: 'Nº de advertências', perm: 'ficha.advertencias' },
  { key: 'banco', rotulo: 'Dados bancários', perm: 'ficha.bancarios' },
]

export function ehCampo(v: unknown): v is CampoRelatorio {
  return CAMPOS_RELATORIO.some(c => c.key === v)
}

/** Uma linha do relatório: o nome sempre, o resto só quando foi pedido. */
export type FuncionarioRelatorio = { nome: string } & Partial<Record<CampoRelatorio, string>>

export interface EmpresaRelatorio {
  id: string
  /** Razão social (o que vai no papel); apelido quando não houver. */
  nome: string
  /** Apelido da unidade: duas empresas podem ter a mesma razão social (ACRM). */
  apelido: string | null
  cnpj: string | null
  funcionarios: FuncionarioRelatorio[]
}

/** "12345678000190" → "12.345.678/0001-90"; outro tamanho volta como veio. */
export function formatarCnpj(cnpj: string | null | undefined): string {
  const d = String(cnpj ?? '').replace(/\D/g, '')
  return d.length === 14 ? d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5') : String(cnpj ?? '')
}

const SEM_QUEBRA = new Set<CampoRelatorio>(['telefone', 'cpf', 'admissao', 'salario', 'advertencias'])

/** Relatório em PDF: uma empresa por página, cabeçalho repetido se a lista virar a página. */
export async function gerarRelatorioContratadosPdf(
  empresas: EmpresaRelatorio[],
  campos: CampoRelatorio[],
): Promise<Blob> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ])
  // Muita coluna não cabe em retrato: com 5 colunas ou mais (nome + 4) vai deitado.
  const paisagem = campos.length >= 4
  const doc = new jsPDF({ orientation: paisagem ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' })
  const largura = doc.internal.pageSize.getWidth()
  const emitido = new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })

  const rotulos = campos.map(k => CAMPOS_RELATORIO.find(c => c.key === k)?.rotulo ?? k)
  const cabecalho = ['Nome', ...rotulos]
  const compacto = campos.length >= 6

  empresas.forEach((emp, i) => {
    if (i > 0) doc.addPage()

    const desenharCabecalho = () => {
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(14)
      doc.setTextColor(20, 48, 37) // verde escuro da marca
      doc.text(emp.nome, 40, 44)
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(10)
      doc.setTextColor(80)
      const cnpj = emp.cnpj ? `CNPJ: ${formatarCnpj(emp.cnpj)}` : 'CNPJ não cadastrado'
      const unidade = emp.apelido && emp.apelido !== emp.nome ? `   ·   ${emp.apelido}` : ''
      doc.text(cnpj + unidade, 40, 60)
      doc.setFontSize(8.5)
      doc.setTextColor(120)
      const resumo = `Funcionários contratados: ${emp.funcionarios.length}   ·   Emitido em ${emitido}`
      doc.text(resumo, largura - 40, 60, { align: 'right' })
      doc.setDrawColor(210)
      doc.line(40, 68, largura - 40, 68)
    }

    desenharCabecalho()
    const paginaInicial = doc.getNumberOfPages()

    autoTable(doc, {
      head: [cabecalho],
      body: emp.funcionarios.length
        ? emp.funcionarios.map(f => [f.nome, ...campos.map(k => f[k] ?? '')])
        : [['Nenhum funcionário contratado nesta empresa.', ...campos.map(() => '')]],
      // Total no fim da tabela (pedido do dono, 04/12/2026) — só na última
      // página da empresa, para não parecer subtotal na continuação.
      foot: [[{
        content: `Total de funcionários: ${emp.funcionarios.length}`,
        colSpan: cabecalho.length,
      }]],
      showFoot: 'lastPage',
      footStyles: { fillColor: [232, 240, 236], textColor: [20, 48, 37], fontStyle: 'bold', halign: 'right' },
      startY: 80,
      margin: { left: 40, right: 40, top: 80 },
      styles: { fontSize: compacto ? 7.5 : 9, cellPadding: compacto ? 3.5 : 5, overflow: 'linebreak', valign: 'middle' },
      headStyles: { fillColor: [31, 67, 50], textColor: 255, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [246, 248, 247] },
      // Valor curto não quebra no meio ("R$" numa linha e o número na outra).
      columnStyles: Object.fromEntries([
        [0, { fontStyle: 'bold' }],
        ...campos.map((k, i) => [i + 1, SEM_QUEBRA.has(k) ? { cellWidth: 'wrap' as const } : {}]),
      ]),
      // Lista longa que vira a página continua com a empresa e o CNPJ no topo.
      didDrawPage: () => {
        if (doc.getNumberOfPages() > paginaInicial) desenharCabecalho()
      },
    })
  })

  // Numeração no rodapé.
  const total = doc.getNumberOfPages()
  const altura = doc.internal.pageSize.getHeight()
  for (let p = 1; p <= total; p++) {
    doc.setPage(p)
    doc.setFontSize(8)
    doc.setTextColor(150)
    doc.text(`Página ${p} de ${total}`, largura - 40, altura - 20, { align: 'right' })
  }

  return doc.output('blob')
}
