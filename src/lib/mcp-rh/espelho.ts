import 'server-only'
import { createHash } from 'node:crypto'
import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { autorizacaoDoEspelho, type ContextoMcp } from './auth'
import { lerPdf } from './pdf'
import {
  PILOTO, cnpjsDoTexto, competenciaUnica, lotacaoNaCompetencia, nomeSeguro, origemFiscal, soDigitos,
} from './espelho-regras'

/**
 * Entrega do PDF ORIGINAL de um espelho de ponto aprovado (grupo
 * `espelhos_ponto_download`). Separado de ops.ts de propósito: ler documentos
 * (documentos_rh_read) não dá direito a baixar, e vice-versa.
 *
 * Bytes exatamente como estão no Storage: sem OCR, sem reconstrução. O caminho
 * do arquivo sai do registro em employee_files; nada de caminho, bucket ou URL
 * vindo de fora.
 */

export const ESCOPO_DOWNLOAD = 'espelhos_ponto_download'
/** A Vercel corta a resposta de função em ~4,5 MB. O maior espelho hoje tem 2,4 MB. */
const LIMITE_BYTES = 4_000_000
const BUCKET = 'admission-docs'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Codigo = 'acesso_negado' | 'limite' | 'arquivo_ausente' | 'arquivo_invalido' | 'falha_transitoria'

const RESPOSTA: Record<Codigo, { status: number; mensagem: string }> = {
  // Uma frase só para toda recusa: não diz se o documento existe nem de quem é.
  acesso_negado: { status: 403, mensagem: 'Este documento não está liberado para download.' },
  arquivo_ausente: { status: 404, mensagem: 'O documento está liberado, mas o arquivo não está no armazenamento. Avise o RH.' },
  arquivo_invalido: { status: 422, mensagem: 'O arquivo guardado não pode ser entregue por aqui. Peça a exportação ao RH.' },
  limite: { status: 429, mensagem: 'Limite de downloads atingido. Tente mais tarde ou peça a exportação ao RH.' },
  falha_transitoria: { status: 503, mensagem: 'Falha temporária ao buscar o arquivo. Tente de novo em instantes.' },
}

export class ErroEspelho extends Error {
  readonly status: number
  readonly codigo: Codigo
  /** Só para a auditoria do Portal; nunca sai na resposta. */
  readonly motivo: string
  constructor(codigo: Codigo, motivo: string) {
    super(RESPOSTA[codigo].mensagem)
    this.codigo = codigo
    this.status = RESPOSTA[codigo].status
    this.motivo = motivo
  }
}

export interface EspelhoPronto {
  dados: {
    documento_id: string
    nome_arquivo: string
    mime: 'application/pdf'
    tamanho_bytes: number
    sha256: string
    competencia: string
    unidade_cnpj: string
  }
  bytes: Uint8Array<ArrayBuffer>
  /** Em que se apoiou a liberação (vai para a auditoria). */
  evidencia: string
}

/** Os dois ids em formato válido, ou null. Documentos de admissão (cd_) e contratos (fc_) nunca são espelho. */
export function idsDoPedido(args: Record<string, unknown>): { funcionarioId: string; documentoId: string } | null {
  const funcionarioId = String(args.funcionario_id ?? '').toLowerCase()
  const documentoId = String(args.documento_id ?? '').toLowerCase()
  return UUID.test(funcionarioId) && documentoId.startsWith('ef_') && UUID.test(documentoId.slice(3))
    ? { funcionarioId, documentoId }
    : null
}

export async function prepararEspelho(
  { funcionarioId, documentoId }: { funcionarioId: string; documentoId: string },
  ctx: ContextoMcp,
  authorization: string | null,
): Promise<EspelhoPronto> {
  const arquivoId = documentoId.slice(3)
  if (!ctx.escopos.includes(ESCOPO_DOWNLOAD)) throw new ErroEspelho('acesso_negado', 'sem o grupo de download')

  // 1) A lista aprovada manda: fora dela, nem se consulta o banco do RH.
  const aut = await autorizacaoDoEspelho(authorization, funcionarioId, documentoId)
  if (aut === 'falha') throw new ErroEspelho('falha_transitoria', 'Portal não respondeu à autorização')
  if (!aut) throw new ErroEspelho('acesso_negado', 'fora da lista aprovada')
  const negar = (motivo: string) => new ErroEspelho('acesso_negado', motivo)
  if (aut.cnpj !== PILOTO.cnpj) throw negar('unidade fora do piloto')
  if (!(PILOTO.competencias as readonly string[]).includes(aut.competencia)) throw negar('competência fora do piloto')

  // 2) O registro real precisa bater com o que foi aprovado.
  const db = await createSupabaseServiceClient()
  const [arq, apps, empresas] = await Promise.all([
    db.from('employee_files').select('kind, reference, file_path').eq('id', arquivoId).eq('candidate_id', funcionarioId).maybeSingle(),
    db.from('applications')
      .select('admission_form, admission_form_history, terminated_at, candidate:candidates!applications_candidate_id_fkey(deleted_at)')
      .eq('candidate_id', funcionarioId).eq('is_latest', true).maybeSingle(),
    db.from('companies').select('id, cnpj'),
  ])
  if (arq.error || apps.error || empresas.error) {
    throw new ErroEspelho('falha_transitoria', 'falha ao ler o banco do RH')
  }
  if (!arq.data) throw negar('documento não corresponde ao funcionário')
  if (arq.data.kind !== 'folha_ponto') throw negar('não é espelho de ponto')
  if (competenciaUnica(arq.data.reference) !== aut.competencia) throw negar('competência do registro não confere')

  const casa = (empresas.data ?? []).map(e => ({ id: String(e.id), cnpj: soDigitos(e.cnpj) }))
  const filiais = casa.filter(e => e.cnpj === aut.cnpj)
  if (filiais.length !== 1) throw negar('filial não identificada no cadastro')
  if (ctx.empresas && !ctx.empresas.includes(filiais[0].id)) throw negar('filial fora do recorte da conta')

  // 3) Lotação histórica naquele mês — não a empresa de hoje.
  const candidato = Array.isArray(apps.data?.candidate) ? apps.data.candidate[0] : apps.data?.candidate
  if (!apps.data || !candidato || candidato.deleted_at) throw negar('cadastro do funcionário indisponível')
  const lotacao = lotacaoNaCompetencia(apps.data, filiais[0].id, aut.competencia)
  if (lotacao === 'divergente') throw negar('lotação em outra unidade na competência')
  if (lotacao === 'insuficiente' && !aut.conferencia_manual) throw negar('lotação sem evidência suficiente')

  // 4) O arquivo.
  const caminho = String(arq.data.file_path ?? '')
  if (!caminho || caminho.includes('..') || caminho.startsWith('/')) {
    throw new ErroEspelho('arquivo_ausente', 'registro sem caminho válido')
  }
  const { data: blob, error } = await db.storage.from(BUCKET).download(caminho)
    .catch(() => ({ data: null, error: { message: 'rede' } }))
  if (error || !blob) {
    const e = error as { message?: string; status?: number; statusCode?: string | number } | null
    const sumiu = Number(e?.status) === 404 || Number(e?.statusCode) === 404 || /not.?found/i.test(e?.message ?? '')
    throw sumiu
      ? new ErroEspelho('arquivo_ausente', 'objeto ausente no Storage')
      : new ErroEspelho('falha_transitoria', 'falha ao baixar do Storage')
  }
  const bytes = new Uint8Array(await blob.arrayBuffer())
  if (bytes.length > LIMITE_BYTES) throw new ErroEspelho('arquivo_invalido', 'acima do limite de tamanho')
  if (Buffer.from(bytes.subarray(0, 5)).toString('latin1') !== '%PDF-') {
    throw new ErroEspelho('arquivo_invalido', 'o arquivo não é PDF')
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if (aut.sha256 !== sha256) throw negar('arquivo diferente do que foi aprovado')

  // 5) Origem fiscal: o CNPJ impresso no próprio PDF (lido, nunca alterado).
  const texto = await lerPdf(bytes)
    .then(p => p.paginas.flatMap(x => x.linhas).join('\n'))
    .catch(() => '')
  const origem = origemFiscal(cnpjsDoTexto(texto), aut.cnpj, casa.map(e => e.cnpj).filter(Boolean))
  if (origem === 'divergente') throw negar('CNPJ de outra empresa no PDF')
  if (origem === 'insuficiente' && !aut.conferencia_manual) throw negar('origem fiscal sem evidência suficiente')

  const historico = apps.data.admission_form_history
  const lotacaoPor = lotacao !== 'comprovada' ? 'conferencia_manual'
    : Array.isArray(historico) && historico.length > 0 ? 'historico' : 'cadastro_atual'
  return {
    bytes,
    evidencia: `lotacao=${lotacaoPor}; cnpj=${origem === 'comprovada' ? 'pdf' : 'conferencia_manual'}`,
    dados: {
      documento_id: documentoId,
      nome_arquivo: nomeSeguro(aut.competencia, documentoId),
      mime: 'application/pdf',
      tamanho_bytes: bytes.length,
      sha256,
      competencia: aut.competencia,
      unidade_cnpj: aut.cnpj,
    },
  }
}
