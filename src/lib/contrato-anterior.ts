import { rotuloDoDocumento } from '@/lib/documentos-defs'
import { dataBr } from '@/lib/aviso-previo'

/**
 * Contrato encerrado que virou histórico porque a pessoa foi admitida de novo.
 *
 * Mora em `applications.admission_form_history`, ao lado das fichas arquivadas
 * por "Transferir de empresa". A diferença é `desligada_em`: transferência não
 * encerra contrato, nova admissão sim — e por isso leva junto os documentos, os
 * ASOs e os dados do desligamento, que no contrato novo começam do zero.
 */

export interface ArquivoAnexo { url: string; name: string; path: string }

export interface DadosDesligamento {
  date?: string
  requester?: string
  letter?: ArquivoAnexo | null
  aviso_previo?: boolean
  aviso_fim?: string
}

export interface FichaArquivada {
  arquivada_em?: string
  /** Primeiro dia na empresa seguinte (`yyyy-mm-dd`). */
  transferida_em?: string
  selected_company_id?: string
  admission_date?: string
  function_title?: string
  docs?: Record<string, { files?: ArquivoAnexo[] } | undefined>
  /** Último dia no contrato (`yyyy-mm-dd`). Só existe em contrato encerrado. */
  desligada_em?: string
  desligamento?: DadosDesligamento | null
  /** `status` que a pessoa tinha nesse contrato (contratado ou aprovado = intermitente). */
  vinculo_no_contrato?: string
  contrato_anterior?: {
    contract_data?: unknown
    company_docs?: unknown
    aso_data?: unknown
  } | null
}

export function contratosEncerrados(historico: unknown): FichaArquivada[] {
  return (Array.isArray(historico) ? historico as FichaArquivada[] : []).filter(h => !!h?.desligada_em)
}

/** "a pedido do funcionário", "pela empresa" ou vazio. */
export function quemPediu(requester?: string | null): string {
  return requester === 'funcionario' ? 'a pedido do funcionário'
    : requester === 'empresa' ? 'pela empresa' : ''
}

export interface EventoContrato { date: string; label: string; type: 'admissao' | 'desligamento' }

/**
 * Linha do tempo dos contratos encerrados: admissão, desligamento e a admissão
 * seguinte. A tela e o dossiê leem daqui para contarem a mesma história.
 */
export function eventosDeContratosEncerrados(
  historico: unknown,
  empresaAtualId: string | null | undefined,
  nomeEmpresa: (id?: string | null) => string | null,
): EventoContrato[] {
  const lista = Array.isArray(historico) ? historico as FichaArquivada[] : []
  const eventos: EventoContrato[] = []
  // Admissões já escritas como "Nova admissão" do contrato de antes.
  const jaContadas = new Set<string>()

  lista.forEach((h, i) => {
    if (!h?.desligada_em) return
    const de = nomeEmpresa(h.selected_company_id)
    const para = nomeEmpresa(lista[i + 1]?.selected_company_id ?? empresaAtualId)
    if (h.admission_date && !jaContadas.has(h.admission_date)) {
      eventos.push({ date: h.admission_date, label: de ? `Admissão: ${de}` : 'Admissão / contratação', type: 'admissao' })
    }
    const quem = quemPediu(h.desligamento?.requester)
    eventos.push({
      date: h.desligada_em,
      label: `Desligamento${de ? `: ${de}` : ''}${quem ? ` (${quem})` : ''}`,
      type: 'desligamento',
    })
    if (h.transferida_em) {
      jaContadas.add(h.transferida_em)
      eventos.push({ date: h.transferida_em, label: `Nova admissão${para ? `: ${para}` : ''}`, type: 'admissao' })
    }
  })
  return eventos
}

export interface AnexoDoContrato { grupo: string; rotulo: string; arquivo: ArquivoAnexo }

/** Todos os anexos do contrato encerrado, com rótulo, sem repetir arquivo. */
export function arquivosDoContratoAnterior(h: FichaArquivada): AnexoDoContrato[] {
  const saida: AnexoDoContrato[] = []
  const vistos = new Set<string>()
  const incluir = (grupo: string, rotulo: string, f: Partial<ArquivoAnexo> | null | undefined) => {
    const chave = f?.path || f?.url
    if (!chave || vistos.has(chave)) return
    vistos.add(chave)
    saida.push({ grupo, rotulo, arquivo: { url: f?.url ?? '', name: f?.name || 'arquivo', path: f?.path ?? '' } })
  }

  incluir('Desligamento', 'Carta de demissão', h.desligamento?.letter)

  const anterior = h.contrato_anterior ?? {}
  const docs = (anterior.company_docs ?? {}) as Record<string, unknown>
  for (const [chave, valor] of Object.entries(docs)) {
    const grupo = chave === '__desligamento' ? 'Desligamento' : 'Documentos'
    if (Array.isArray(valor)) {
      for (const item of valor as { name?: string; files?: ArquivoAnexo[] }[]) {
        for (const f of item?.files ?? []) incluir(grupo, item?.name?.trim() || 'Documento', f)
      }
      continue
    }
    const files = (valor as { files?: ArquivoAnexo[] } | null)?.files
    for (const f of Array.isArray(files) ? files : []) incluir(grupo, rotuloDoDocumento(chave), f)
  }

  const aso = (anterior.aso_data ?? {}) as {
    admissional?: { date?: string; file?: ArquivoAnexo | null }
    periodicos?: { date?: string; file?: ArquivoAnexo | null }[]
    demissional?: { date?: string; file?: ArquivoAnexo | null }
    mudanca_risco?: { date?: string; file?: ArquivoAnexo | null }[]
    afastamentos?: { afastamento_date?: string; afastamento_file?: ArquivoAnexo | null; retorno_date?: string; retorno_file?: ArquivoAnexo | null }[]
  }
  const comData = (nome: string, d?: string) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? `${nome} ${dataBr(d)}` : nome)
  incluir('ASOs', comData('Admissional', aso.admissional?.date), aso.admissional?.file)
  // Saiu da ficha ativa: o exame é de cada admissão.
  for (const f of h.docs?.atestado_admissional?.files ?? []) incluir('ASOs', 'Atestado admissional', f)
  for (const p of aso.periodicos ?? []) incluir('ASOs', comData('Periódico', p?.date), p?.file)
  incluir('ASOs', comData('Demissional', aso.demissional?.date), aso.demissional?.file)
  for (const m of aso.mudanca_risco ?? []) incluir('ASOs', comData('Mudança de risco', m?.date), m?.file)
  for (const a of aso.afastamentos ?? []) {
    incluir('ASOs', comData('Afastamento', a?.afastamento_date), a?.afastamento_file)
    incluir('ASOs', comData('Retorno ao trabalho', a?.retorno_date), a?.retorno_file)
  }

  const contrato = (anterior.contract_data ?? {}) as {
    rg_cpf_file?: ArquivoAnexo | null
    comprovante_residencia_file?: ArquivoAnexo | null
    quitacao_file?: ArquivoAnexo | null
    adjustments?: { description?: string; receipt?: ArquivoAnexo | null }[]
  }
  incluir('Dados para contrato', 'RG / CPF', contrato.rg_cpf_file)
  incluir('Dados para contrato', 'Comprovante de residência', contrato.comprovante_residencia_file)
  incluir('Dados para contrato', 'Quitação de contrato', contrato.quitacao_file)
  for (const a of Array.isArray(contrato.adjustments) ? contrato.adjustments : []) {
    incluir('Dados para contrato', a?.description?.trim() || 'Recibo', a?.receipt)
  }
  return saida
}
