/**
 * CNDs padrão: toda empresa precisa das 7 (decisão do dono, 15/12/2026).
 * A tela de Documentos da Empresa mostra sempre as 7, anexadas ou não, cada
 * uma com o botão "Solicitar atualização" que abre o site oficial de emissão.
 *
 * O documento anexado é reconhecido pelo NOME ("CND - Federal", "CNDT -
 * Trabalhista"…), por isso cada tipo tem um padrão de busca. O endereço aqui é
 * o padrão; o master troca pela tela e a troca fica em `cnd_links`.
 */

export const CATEGORIA_CND = 'Certidões negativas (CND)'

export interface CndPadrao {
  chave: string
  /** Nome usado ao anexar pela linha vazia. */
  nome: string
  /** Reconhece o documento já anexado pelo nome (sem acento, minúsculo). */
  padrao: RegExp
  urlPadrao: string
  orgao: string
}

export const CNDS_PADRAO: CndPadrao[] = [
  {
    chave: 'crf', nome: 'CND - CRF', padrao: /\bcrf\b|fgts/,
    urlPadrao: 'https://consulta-crf.caixa.gov.br/consultacrf/pages/consultaEmpregador.jsf',
    orgao: 'Caixa (FGTS)',
  },
  {
    chave: 'fisco_facil', nome: 'CND - Fisco Facil', padrao: /fisco/,
    urlPadrao: 'https://portal.fazenda.rj.gov.br/fisco-facil/emissao-de-certidao-de-regularidade-fiscal/',
    orgao: 'SEFAZ-RJ',
  },
  {
    chave: 'correcional', nome: 'CND - Correcional entes privados', padrao: /correcional|\bcgu\b/,
    urlPadrao: 'https://certidoes.cgu.gov.br/',
    orgao: 'CGU',
  },
  {
    chave: 'trabalhista', nome: 'CND - Trabalhista', padrao: /trabalhista|\bcndt\b/,
    urlPadrao: 'https://cndt-certidao.tst.jus.br/inicio.faces',
    orgao: 'TST',
  },
  {
    chave: 'pmp', nome: 'CND - PMP', padrao: /\bpmp\b|municipal|prefeitura/,
    urlPadrao: 'https://www.petropolis.rj.gov.br/',
    orgao: 'Prefeitura de Petrópolis',
  },
  {
    chave: 'pge', nome: 'CND - PGE', padrao: /\bpge\b|divida ativa|estadual/,
    urlPadrao: 'https://www.pge.rj.gov.br/divida-ativa/certidao-de-regularidade-fiscal',
    orgao: 'PGE-RJ',
  },
  {
    chave: 'federal', nome: 'CND - Federal', padrao: /federal|receita|pgfn/,
    urlPadrao: 'https://servicos.receitafederal.gov.br/servico/certidoes/#/home',
    orgao: 'Receita Federal / PGFN',
  },
]

function normalizar(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

/** Qual CND padrão é este documento (pelo nome); null se não for nenhuma. */
export function chaveDaCnd(nome: string | null | undefined): string | null {
  const n = normalizar(nome ?? '')
  return CNDS_PADRAO.find(c => c.padrao.test(n))?.chave ?? null
}

/** Link final de cada CND: o trocado pelo master ou o padrão. */
export function linksDasCnds(trocados: { chave: string; url: string }[] | null | undefined): Record<string, string> {
  const mapa: Record<string, string> = {}
  for (const c of CNDS_PADRAO) mapa[c.chave] = c.urlPadrao
  for (const t of trocados ?? []) if (t.chave in mapa && /^https:\/\//i.test(t.url)) mapa[t.chave] = t.url
  return mapa
}
