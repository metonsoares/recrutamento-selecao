/**
 * Leitura da folha de pagamento que o CONTADOR devolve em PDF e conferência
 * contra o que a empresa aprovou aqui.
 *
 * O PDF não tem estrutura de dados — só texto posicionado. O que dá firmeza é
 * a POSIÇÃO horizontal: o cabeçalho define as colunas ("Adicionais" ~x330,
 * "Descontos" ~x403), então o mesmo número significa provento ou desconto
 * conforme onde ele cai. Ler só o texto corrido perderia isso.
 */

/** Um pedaço de texto do PDF, com o x em que começa. */
export interface PedacoPdf { x: number; s: string }
/** Uma linha do PDF: pedaços já ordenados da esquerda para a direita. */
export interface LinhaPdf { itens: PedacoPdf[] }

export interface RubricaContador {
  codigo: string
  descricao: string
  /** "220:00", "30", "" — como veio */
  referencia: string
  valor: number
  tipo: 'provento' | 'desconto'
}

export interface FuncionarioContador {
  codigo: string
  nome: string
  funcao: string | null
  admissao: string | null
  /** Salário contratual impresso ao lado do nome. */
  salarioContratual: number
  rubricas: RubricaContador[]
  totalProventos: number
  totalDescontos: number
  liquido: number
}

export interface FolhaContador {
  empresa: string | null
  cnpj: string | null
  periodoInicio: string | null
  periodoFim: string | null
  funcionarios: FuncionarioContador[]
  totalGeral: number
  totalDescontos: number
  totalLiquido: number
}

/** "1.892,34" → 1892.34 */
export function valorBr(t: string): number {
  const limpo = String(t).replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.')
  const n = Number(limpo)
  return Number.isFinite(n) ? n : 0
}

const EH_VALOR = /^\*{0,20}[\d.]*\d,\d{2}\*{0,20}$/

// ─── Leitura ──────────────────────────────────────────────────────────────────

/**
 * Onde começa a coluna de descontos. Sai do cabeçalho quando ele existe; o
 * padrão cobre o layout usado hoje pelo escritório.
 */
function limiteDesconto(linhas: LinhaPdf[]): number {
  for (const l of linhas) {
    const desc = l.itens.find(i => /^Descontos$/i.test(i.s.trim()))
    if (desc) return desc.x - 25
    }
  return 380
}

export function lerFolhaContador(linhas: LinhaPdf[]): FolhaContador {
  const corteDesconto = limiteDesconto(linhas)
  const folha: FolhaContador = {
    empresa: null, cnpj: null, periodoInicio: null, periodoFim: null,
    funcionarios: [], totalGeral: 0, totalDescontos: 0, totalLiquido: 0,
  }
  let atual: FuncionarioContador | null = null

  for (const linha of linhas) {
    const texto = linha.itens.map(i => i.s).join(' ').replace(/\s+/g, ' ').trim()

    // ── Cabeçalho do documento ──
    if (!folha.empresa && /^Empresa\s*:/i.test(texto)) {
      folha.empresa = linha.itens[1]?.s?.trim() ?? null
    }
    if (!folha.cnpj) {
      const m = texto.match(/CNPJ\/CEI:\s*(\d{11,14})/i)
      if (m) folha.cnpj = m[1]
    }
    if (!folha.periodoInicio) {
      const m = texto.match(/Ref\.?:?\s*(\d{2}\/\d{2}\/\d{4})\s*a\s*(\d{2}\/\d{2}\/\d{4})/i)
      if (m) { folha.periodoInicio = m[1]; folha.periodoFim = m[2] }
    }

    // ── Início de um funcionário: código de 6 dígitos + nome ──
    const inicio = texto.match(/^(\d{6})\s+(.+?)\s+([\d.]*\d,\d{2})\s+Fun[çc][ãa]o\s*:?\s*(.*?)(?:\s+Livro|$)/i)
    if (inicio) {
      if (atual) folha.funcionarios.push(atual)
      atual = {
        codigo: inicio[1],
        nome: inicio[2].trim(),
        salarioContratual: valorBr(inicio[3]),
        funcao: inicio[4]?.trim() || null,
        admissao: null,
        rubricas: [],
        totalProventos: 0, totalDescontos: 0, liquido: 0,
      }
      continue
    }
    if (!atual) continue

    const adm = texto.match(/Admiss[ãa]o\s*:?\s*(\d{2}\/\d{2}\/\d{4})/i)
    if (adm) { atual.admissao = adm[1]; continue }

    // ── Rubrica: código de 3 dígitos, descrição, referência opcional, valor ──
    const codigo = linha.itens[0]
    if (codigo && /^\d{3}$/.test(codigo.s.trim()) && codigo.x < 60) {
      const valorItem = [...linha.itens].reverse().find(i => EH_VALOR.test(i.s.trim()))
      if (valorItem) {
        const meio = linha.itens.slice(1, linha.itens.indexOf(valorItem))
        const referencia = meio.find(i => /^\d+[:,.]?\d*$/.test(i.s.trim()) && i.x > 150)?.s.trim() ?? ''
        const descricao = meio
          .filter(i => i.s.trim() !== referencia)
          .map(i => i.s)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim()
        atual.rubricas.push({
          codigo: codigo.s.trim(),
          descricao,
          referencia,
          valor: valorBr(valorItem.s),
          tipo: valorItem.x >= corteDesconto ? 'desconto' : 'provento',
        })
      }
      continue
    }

    // ── Fecho do funcionário: proventos, descontos e líquido na mesma linha ──
    const valores = linha.itens.filter(i => EH_VALOR.test(i.s.trim()))
    if (valores.length >= 2 && !texto.includes('Base ') && atual.rubricas.length > 0 && !atual.liquido) {
      atual.totalProventos = valorBr(valores[0].s)
      atual.totalDescontos = valores.length >= 3 ? valorBr(valores[1].s) : 0
      atual.liquido = valorBr(valores[valores.length - 1].s)
    }

    // ── Resumo geral ──
    // A linha do resumo carrega DUAS colunas ("Total Geral da Folha … 4.905,22"
    // e "Total Funcionários 2"): vale o primeiro valor da coluna da esquerda.
    const valorEsquerda = () => {
      const item = linha.itens.find(i => i.x < 300 && EH_VALOR.test(i.s.trim()))
      return item ? valorBr(item.s) : 0
    }
    if (/Total Geral da Folha/i.test(texto)) folha.totalGeral = valorEsquerda()
    if (/\(\s*-\s*\)\s*Total de Descontos/i.test(texto)) folha.totalDescontos = valorEsquerda()
    if (/\(\s*=\s*\)\s*Total L[íi]quido/i.test(texto)) folha.totalLiquido = valorEsquerda()
  }
  if (atual) folha.funcionarios.push(atual)
  return folha
}

// ─── Conferência ──────────────────────────────────────────────────────────────

/** O que a nossa folha aprovada diz de um colaborador. */
export interface LinhaNossa {
  nome: string
  salario: number
  gorjeta: number
  vale_transporte: boolean | null
  mensalidade_sindical: boolean | null
  faltas: number
  insalubridade_20: boolean | null
  confianca_valor: number
  quebra_valor: number
  gratificacao: number
  premio: number
  adiantamento: number
  avarias: number
  estorno: number
  horas_extras: boolean
  adicional_noturno: boolean
}

export interface Divergencia {
  campo: string
  nosso: string
  contador: string
  /** alta = número diferente ou pessoa faltando; media = presença/ausência de rubrica. */
  gravidade: 'alta' | 'media'
}

export interface ConferenciaPessoa {
  nome: string
  situacao: 'ok' | 'divergente' | 'so_nosso' | 'so_contador'
  divergencias: Divergencia[]
  /** Referência do contador, quando encontrada. */
  codigoContador?: string
  liquido?: number
  /**
   * Rubricas do contador que não se encaixaram em nada nosso (fora INSS, FGTS
   * e afins). É o que denuncia um nome de rubrica que ainda não conhecemos —
   * sem isso, a divergência apareceria como "contador: R$ 0,00" e ninguém
   * saberia que o valor está lá, com outro rótulo.
   */
  rubricasSemPar?: { descricao: string; valor: number; tipo: 'provento' | 'desconto' }[]
}

/** Um par que PARECE ser a mesma pessoa e precisa da palavra de quem confere. */
export interface SugestaoNome {
  nosso: string
  contador: string
  codigoContador: string
  motivo: string
}

export interface Conferencia {
  empresa: string | null
  /** Período impresso no PDF do contador, conferido contra a competência. */
  periodo: { encontrado: string | null; esperado: string | null; confere: boolean | null }
  pessoas: ConferenciaPessoa[]
  totalDivergencias: number
  conferidos: number
  soNosso: number
  soContador: number
  /** Pares parecidos ainda sem confirmação — a tela pergunta. */
  sugestoes: SugestaoNome[]
  /** Somas comparáveis dos dois lados. */
  totais: { rotulo: string; nosso: number; contador: number }[]
}

/** Nome sem acento, sem pontuação e em maiúsculas — para casar as duas listas. */
function chaveNome(n: string): string {
  return String(n ?? '')
    .normalize('NFD').replace(/\p{Diacritic}/gu, '')
    .replace(/[^A-Za-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
}

/** Partes do nome que valem para comparar: fora as ligações e as iniciais. */
const LIGACOES = new Set(['DA', 'DE', 'DO', 'DAS', 'DOS', 'E'])
function partesNome(n: string): string[] {
  return chaveNome(n).split(' ').filter(t => t.length > 2 && !LIGACOES.has(t))
}

/**
 * "Thais Ferreira" e "Thais Ferreira da Silva" são a mesma pessoa? Provavelmente
 * — o nome curto está inteiro dentro do longo. Provavelmente não basta: quem
 * confere é que decide, então isto só gera a PERGUNTA.
 */
function nomeParecido(a: string, b: string): string | null {
  const A = partesNome(a)
  const B = partesNome(b)
  if (A.length === 0 || B.length === 0) return null
  const menor = A.length <= B.length ? A : B
  const maior = A.length <= B.length ? B : A
  const comuns = menor.filter(t => maior.includes(t))
  if (comuns.length >= 2 && comuns.length === menor.length) {
    return `${comuns.length} nomes em comum (${comuns.join(' ')})`
  }
  // Primeiro e último nome iguais cobre o caso do nome do meio faltando.
  if (A[0] === B[0] && A[A.length - 1] === B[B.length - 1] && A[0] !== A[A.length - 1]) {
    return 'primeiro e último nome iguais'
  }
  return null
}

/**
 * O contador nomeia as rubricas com o vocabulário DELE: o que aqui é "cargo de
 * confiança" chega como "GRATIFICAÇÃO DE FUNÇÃO". Por isso a busca é por
 * padrão, não por igualdade — e "função" sozinha já vale como confiança, que
 * em folha é sempre a mesma coisa.
 */
const PADROES = {
  salario: /sal[áa]rio\s*base|sal\.?\s*base|ordenado/i,
  gorjeta: /gorjeta/i,
  vale_transporte: /vale\s*transporte|vale-transporte|\bv\.?\s?t\.?\b/i,
  sindical: /sindical|contrib.*sind|mensalidade\s*sind/i,
  faltas: /falta|d\.?s\.?r\.?\s*sobre\s*falta/i,
  insalubridade: /insalubr/i,
  // "Gratificação de função", "grat. função", "adicional de função", "função
  // gratificada" — tudo isso é o adicional de cargo de confiança.
  confianca: /confian[çc]a|fun[çc][ãa]o/i,
  quebra: /quebra\s*de\s*caixa/i,
  // Gratificação avulsa é a que NÃO é de função.
  gratificacao: /gratifica[çc][ãa]o(?!.*fun[çc][ãa]o)/i,
  // Prêmio avulso; o Prêmio Caju é pago no cartão e não é rubrica da folha.
  premio: /pr[êe]mio(?!.*caju)/i,
  adiantamento: /adiantamento|vale\s*sal[áa]rio/i,
  avarias: /avaria|desconto\s*de\s*danos|quebra\s*de\s*material/i,
  // Estorno é rubrica própria; sem este padrão ela cairia em "sem par" na
  // conferência, como se o contador tivesse inventado a linha.
  estorno: /estorno/i,
  horas_extras: /hora[s]?\s*extra|\bh\.?\s?e\.?\s*\d/i,
  noturno: /noturn/i,
}

/** Rubricas que todo holerite tem e não vieram desta folha — não são "sobra". */
const DE_PRAXE = /inss|fgts|irrf|i\.?r\.?r\.?f|imposto\s*de\s*renda|sal[áa]rio\s*fam[íi]lia|arredond|l[íi]quido|base\s/i

const CENTAVO = 0.02

/**
 * Compara a nossa folha aprovada com a folha do contador.
 *
 * `vinculos` são os pares que a pessoa já confirmou serem o mesmo colaborador
 * (nome nosso → nome do contador): sem eles, "Thais Ferreira" e "Thais Ferreira
 * da Silva" apareceriam como duas ausências.
 */
export function conferirFolha(
  nossas: LinhaNossa[],
  folha: FolhaContador,
  opcoes: { competencia?: string; vinculos?: Record<string, string> } = {},
): Conferencia {
  const porNome = new Map(folha.funcionarios.map(f => [chaveNome(f.nome), f]))
  const vinculos = opcoes.vinculos ?? {}
  const usados = new Set<string>()
  const pessoas: ConferenciaPessoa[] = []
  const sugestoes: SugestaoNome[] = []

  const tem = (f: FuncionarioContador, re: RegExp) => f.rubricas.some(r => re.test(r.descricao))
  const somaDe = (f: FuncionarioContador, re: RegExp) =>
    f.rubricas.filter(r => re.test(r.descricao)).reduce((s, r) => s + r.valor, 0)

  for (const n of nossas) {
    const chave = chaveNome(n.nome)
    const vinculado = vinculos[n.nome]
    const f = porNome.get(chave) ?? (vinculado ? porNome.get(chaveNome(vinculado)) : undefined)
    if (!f) {
      // Antes de dar por ausente, procura um nome parecido ainda livre.
      const parecido = folha.funcionarios
        .filter(x => !usados.has(chaveNome(x.nome)) && !nossas.some(o => chaveNome(o.nome) === chaveNome(x.nome)))
        .map(x => ({ x, motivo: nomeParecido(n.nome, x.nome) }))
        .find(c => c.motivo)
      if (parecido?.motivo) {
        sugestoes.push({
          nosso: n.nome, contador: parecido.x.nome,
          codigoContador: parecido.x.codigo, motivo: parecido.motivo,
        })
      }
      pessoas.push({
        nome: n.nome, situacao: 'so_nosso',
        divergencias: [{ campo: 'Presença na folha', nosso: 'aprovado aqui', contador: 'não consta', gravidade: 'alta' }],
      })
      continue
    }
    usados.add(chaveNome(f.nome))

    const d: Divergencia[] = []
    const compararValor = (campo: string, nosso: number, contador: number, gravidade: Divergencia['gravidade'] = 'alta') => {
      if (Math.abs(nosso - contador) > CENTAVO) {
        d.push({ campo, nosso: brl(nosso), contador: brl(contador), gravidade })
      }
    }
    const compararPresenca = (campo: string, nosso: boolean, contador: boolean, valorContador?: number) => {
      if (nosso === contador) return
      d.push({
        campo,
        nosso: nosso ? 'sim' : 'não',
        contador: contador ? (valorContador ? brl(valorContador) : 'sim') : 'não consta',
        gravidade: 'media',
      })
    }

    // O salário base do contador tem que ser o da ficha; é a raiz de tudo.
    const salarioContador = somaDe(f, PADROES.salario) || f.salarioContratual
    if (n.salario > 0) compararValor('Salário base', n.salario, salarioContador)

    /**
     * Adicional que é percentual do salário: confere a conta DENTRO da folha do
     * contador (o valor dele sobre a base dele). Comparar com a nossa base
     * esconderia o erro quando as duas bases já divergem — e é justamente aí
     * que a conta costuma sair errada.
     */
    const conferirPercentual = (campo: string, percentual: number, lancado: number) => {
      if (lancado <= 0 || salarioContador <= 0) return
      const esperado = Math.round(salarioContador * percentual * 100) / 100
      if (Math.abs(lancado - esperado) > CENTAVO) {
        d.push({
          campo: `${campo} ${Math.round(percentual * 100)}%`,
          nosso: `${brl(esperado)} (${Math.round(percentual * 100)}% de ${brl(salarioContador)})`,
          contador: brl(lancado),
          gravidade: 'alta',
        })
      }
    }

    if (n.gorjeta > 0 || tem(f, PADROES.gorjeta)) {
      compararValor('Gorjeta', n.gorjeta, somaDe(f, PADROES.gorjeta))
    }
    compararPresenca('Vale transporte', n.vale_transporte === true, tem(f, PADROES.vale_transporte), somaDe(f, PADROES.vale_transporte))
    compararPresenca('Mensalidade sindical', n.mensalidade_sindical === true, tem(f, PADROES.sindical))
    compararPresenca('Faltas', n.faltas > 0, tem(f, PADROES.faltas))
    compararPresenca('Insalubridade', n.insalubridade_20 === true, tem(f, PADROES.insalubridade))
    compararPresenca('Horas extras', n.horas_extras, tem(f, PADROES.horas_extras))
    compararPresenca('Adicional noturno', n.adicional_noturno, tem(f, PADROES.noturno))

    const confiancaContador = somaDe(f, PADROES.confianca)
    if (n.confianca_valor > 0 || confiancaContador > 0) {
      compararValor('Cargo de confiança', n.confianca_valor, confiancaContador)
      conferirPercentual('Cargo de confiança', 0.4, confiancaContador)
    }
    // A insalubridade vem só como sim/não da ficha; o que dá para conferir é a
    // conta do contador.
    conferirPercentual('Insalubridade', 0.2, somaDe(f, PADROES.insalubridade))
    if (n.quebra_valor > 0 || tem(f, PADROES.quebra)) {
      compararValor('Quebra de caixa', n.quebra_valor, somaDe(f, PADROES.quebra))
    }
    if (n.gratificacao > 0) compararValor('Gratificação', n.gratificacao, somaDe(f, PADROES.gratificacao))
    if (n.premio > 0) compararValor('Prêmio', n.premio, somaDe(f, PADROES.premio))
    if (n.adiantamento > 0) compararValor('Adiantamento salarial', n.adiantamento, somaDe(f, PADROES.adiantamento))
    if (n.avarias > 0) compararValor('Avarias', n.avarias, somaDe(f, PADROES.avarias))
    if (n.estorno > 0) compararValor('Estorno', n.estorno, somaDe(f, PADROES.estorno))

    const conhecidas = Object.values(PADROES)
    const semPar = f.rubricas
      .filter(r => !DE_PRAXE.test(r.descricao) && !conhecidas.some(re => re.test(r.descricao)))
      .map(r => ({ descricao: r.descricao, valor: r.valor, tipo: r.tipo }))

    pessoas.push({
      nome: n.nome,
      situacao: d.length ? 'divergente' : 'ok',
      divergencias: d,
      codigoContador: f.codigo,
      liquido: f.liquido,
      rubricasSemPar: semPar.length ? semPar : undefined,
    })
  }

  // Quem está na folha do contador e não na nossa.
  for (const f of folha.funcionarios) {
    if (usados.has(chaveNome(f.nome))) continue
    pessoas.push({
      nome: f.nome,
      situacao: 'so_contador',
      codigoContador: f.codigo,
      liquido: f.liquido,
      divergencias: [{ campo: 'Presença na folha', nosso: 'não aprovado aqui', contador: 'consta na folha', gravidade: 'alta' }],
    })
  }

  const somaNossa = (f: (l: LinhaNossa) => number) => nossas.reduce((s, l) => s + f(l), 0)
  const somaContador = (re: RegExp) =>
    folha.funcionarios.reduce((s, f) => s + f.rubricas.filter(r => re.test(r.descricao)).reduce((t, r) => t + r.valor, 0), 0)

  return {
    empresa: folha.empresa,
    periodo: conferirPeriodo(folha, opcoes.competencia),
    pessoas: pessoas.sort((a, b) => {
      const peso = { so_contador: 0, so_nosso: 1, divergente: 2, ok: 3 }
      return peso[a.situacao] - peso[b.situacao] || a.nome.localeCompare(b.nome, 'pt-BR')
    }),
    conferidos: pessoas.filter(p => p.situacao === 'ok' || p.situacao === 'divergente').length,
    sugestoes,
    totalDivergencias: pessoas.reduce((s, p) => s + p.divergencias.length, 0),
    soNosso: pessoas.filter(p => p.situacao === 'so_nosso').length,
    soContador: pessoas.filter(p => p.situacao === 'so_contador').length,
    totais: [
      { rotulo: 'Colaboradores', nosso: nossas.length, contador: folha.funcionarios.length },
      { rotulo: 'Salários base', nosso: somaNossa(l => l.salario), contador: somaContador(PADROES.salario) },
      { rotulo: 'Gorjetas', nosso: somaNossa(l => l.gorjeta), contador: somaContador(PADROES.gorjeta) },
    ],
  }
}

/**
 * O PDF é do mês certo? Sem isso, todo o resto é ruído: conferir agosto contra
 * setembro acusa divergência em quase todo mundo.
 */
function conferirPeriodo(folha: FolhaContador, competencia?: string): Conferencia['periodo'] {
  const encontrado = folha.periodoInicio && folha.periodoFim
    ? `${folha.periodoInicio} a ${folha.periodoFim}`
    : null
  if (!competencia) return { encontrado, esperado: null, confere: null }

  const [ano, mes] = competencia.split('-')
  const esperado = `${mes}/${ano}`
  if (!folha.periodoInicio) return { encontrado, esperado, confere: null }

  const doPdf = folha.periodoInicio.slice(3)   // "01/08/2026" → "08/2026"
  return { encontrado, esperado, confere: doPdf === esperado }
}

function brl(n: number): string {
  return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}
