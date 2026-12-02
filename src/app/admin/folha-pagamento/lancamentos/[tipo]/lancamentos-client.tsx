'use client'
import { useState, useMemo, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import {
  Search, ChevronLeft, ChevronRight, ChevronDown, Download, ExternalLink,
  Check, Loader2, AlertCircle, CheckCircle2, History, Trash2, Copy, Wallet, Plus, Calculator, FileSignature,
} from 'lucide-react'
import { useConfirmarExclusao } from '@/components/confirmar-exclusao'
import { gerarReciboAvaria, ItemRecibo } from './recibo-avaria'
import { Button } from '@/components/ui/button'
import { formatName, contemBusca } from '@/lib/helpers'
import { gerarXlsx, baixarArquivo } from '@/lib/xlsx'
import { maiuscula, mesVizinho, rotuloMes } from '@/lib/competencia'
import { formatarHoras, hhMmParaNumero } from '@/lib/horas'
import type { ConfigLancamento, CampoContagem } from '@/lib/folha-lancamentos'

export interface LinhaLancamento {
  candidate_id: string
  nome: string
  cpf: string | null
  cargo: string | null
  empresa_id: string | null
  empresa: string | null
  vinculo: 'contratado' | 'intermitente'
  /** como veio da ficha ("1.892,34") — base dos percentuais */
  salario: string | null
}

export interface EmpresaOpcao {
  id: string
  nome: string
  /** Para o recibo de avaria: o papel vai com a razão social e o CNPJ. */
  razaoSocial?: string | null
  cnpj?: string | null
}

export interface RegistroLancamento {
  candidate_id: string
  competencia: string
  quantidade: number
  quantidade2: number
  quantidade3: number
  quantidade4: number
  quantidade5: number
  valor: number
  desconto: number
  observacao: string | null
  /** Ocorrências de origem cobertas pela linha (AVR-… / BDT-…). */
  referencias?: string[]
}

/**
 * Um item avulso (avarias): o que foi avariado, quantas unidades e o valor
 * UNITÁRIO. O desconto do item é quantidade × valor — dois copos quebrados
 * são uma linha com quantidade 2, não a mesma linha digitada duas vezes.
 */
interface ItemAvulso {
  valor: string
  descricao: string
  qtd: string
  /**
   * Ocorrências que a linha cobre (AVR-… do app Avarias, BDT-… da Central).
   * Ficam FORA do texto de propósito: o RH edita a descrição à vontade, e é
   * por aqui que a tela sabe que aquela ocorrência já está lançada. Antes o
   * número morava no texto — editar tirava o número e a avaria voltava em
   * dobro (novembro/2026, 01/12).
   */
  refs?: string[]
}

/** AVR-2026-000020 / BDT-2026-000113 encontrados num texto (legado). */
function numerosNoTexto(texto: string | null | undefined): string[] {
  return Array.from(new Set((texto ?? '').match(/(?:AVR|BDT)-\d{4}-\d+/g) ?? []))
}

/** "Taça agua — AVR-…" → "Taça agua": o número vai para `refs`, não para a tela. */
function semProtocolo(texto: string): string {
  return texto.replace(/\s*—\s*(?:AVR|BDT)-\d{4}-\d+\s*$/i, '').trim()
}

/**
 * Chave de "mesmo item": sem acento, sem caixa, sem "de/da/do" e sem o
 * número da ocorrência — "Taça de água" e "Taça agua" são a mesma taça.
 */
function chaveItem(texto: string): string {
  return semProtocolo(texto)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\b(?:de|da|do|das|dos)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** Quantidade do item: inteiro ≥ 1; campo vazio vale 1. */
function quantidadeDoItem(it: ItemAvulso): number {
  const n = parseInt((it.qtd ?? '').replace(/\D/g, ''), 10)
  return Number.isFinite(n) && n > 0 ? n : 1
}

/** Desconto do item: quantidade × valor unitário. */
function totalDoItem(it: ItemAvulso): number {
  return Math.round(quantidadeDoItem(it) * paraNumero(it.valor) * 100) / 100
}

/**
 * Como a quantidade aparece na observação do lançamento (e no recibo):
 * "3x Taça de vinho". Sem quantidade vai a descrição pura.
 */
function descricaoComQuantidade(it: ItemAvulso): string {
  const d = it.descricao.trim()
  const q = quantidadeDoItem(it)
  return q > 1 ? `${q}x ${d}` : d
}

/** Desfaz o "3x " ao reabrir o mês: quantidade e descrição voltam separadas. */
function separarQuantidade(observacao: string | null, quantidade: number): { qtd: number; descricao: string } {
  const texto = (observacao ?? '').trim()
  const casa = /^(\d+)\s*[x×]\s*(.*)$/i.exec(texto)
  if (casa) return { qtd: Math.max(1, parseInt(casa[1], 10)), descricao: casa[2].trim() }
  return { qtd: quantidade > 1 ? Math.round(quantidade) : 1, descricao: texto }
}

/**
 * Avaria que vem pronta do Portal e entra sozinha no mês:
 *  - perda/dano pedido na Central de Chamados (número BDT-…): o valor de
 *    reposição do uniforme/EPI;
 *  - avaria APROVADA no app Avarias (número AVR-…, desde 01/12/2026): a
 *    parte do custo que coube à pessoa.
 * `candidate_id` é nulo quando a pessoa não tem ficha no Banco de Talentos.
 */
export interface AvariaCentral {
  candidate_id: string | null
  colaborador: string
  numero: string
  item: string
  /** Valor TOTAL da linha para a pessoa (já multiplicado pela quantidade). */
  valor: number
  descricao: string
  /** Unidades: "2 taças" vira 2 × R$ 16,00 em vez de uma linha de R$ 32,00. */
  quantidade?: number | null
  /** Quando ficou cobrável (aprovação no app / abertura do chamado). */
  criado_em?: string | null
  /** Última alteração na origem (só o app Avarias informa). */
  atualizado_em?: string | null
}

/** Item vindo do Portal → linha da tela (quantidade × valor unitário). */
function itemDoPortal(a: AvariaCentral): ItemAvulso {
  const q = Number(a.quantidade)
  const qtd = Number.isInteger(q) && q > 1 ? q : 1
  const unit = Math.round((Number(a.valor) / qtd) * 100) / 100
  // Só divide quando a conta fecha no centavo; senão fica 1 × total, que
  // nunca erra o valor cobrado.
  const descricao = a.item?.trim() || semProtocolo(a.descricao)
  const refs = a.numero ? [a.numero] : []
  return Math.round(unit * qtd * 100) / 100 === Math.round(Number(a.valor) * 100) / 100
    ? { valor: paraCampo(unit), descricao, qtd: String(qtd), refs }
    : { valor: paraCampo(Number(a.valor)), descricao, qtd: '1', refs }
}

/**
 * Mesmo item, mesmo valor unitário → UMA linha com a quantidade somada
 * (pedido do dono em 01/12/2026: "5 × Taça de água", não cinco linhas).
 *
 * Linha cujas ocorrências já estão todas na linha agrupada é a MESMA avaria
 * repetida — entra uma vez só, não soma. É isso que desfaz o dobro que a
 * versão anterior deixou gravado.
 *
 * `nomeOficial` troca a grafia pela do cadastro de itens quando bate.
 */
function agruparItens(lista: ItemAvulso[], nomeOficial: (chave: string) => string | null): ItemAvulso[] {
  const grupos = new Map<string, ItemAvulso>()
  const soltos: ItemAvulso[] = []
  for (const it of lista) {
    const valor = paraNumero(it.valor)
    const desc = it.descricao.trim()
    if (!desc || valor <= 0) { soltos.push(it); continue }
    const refs = Array.from(new Set([...(it.refs ?? []), ...numerosNoTexto(desc)]))
    const chave = `${chaveItem(desc)}|${Math.round(valor * 100)}`
    const atual = grupos.get(chave)
    if (!atual) {
      grupos.set(chave, {
        ...it,
        descricao: nomeOficial(chaveItem(desc)) ?? semProtocolo(desc),
        refs,
      })
      continue
    }
    const jaTem = new Set(atual.refs ?? [])
    if (refs.length > 0 && refs.every(r => jaTem.has(r))) continue // repetida
    atual.qtd = String(quantidadeDoItem(atual) + quantidadeDoItem(it))
    atual.refs = Array.from(new Set([...(atual.refs ?? []), ...refs]))
  }
  return [...grupos.values(), ...soltos]
}

interface CicloAprovado {
  total_valor: number
  total_qtd: number
  total_qtd2: number
  total_qtd3: number
  total_qtd4: number
  total_qtd5: number
  total_desconto: number
  aprovado_por: string | null
  /** ISO; num mês aprovado só entra do Portal o que ficou cobrável depois. */
  aprovado_em?: string | null
}

function brl(n: number): string {
  return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}
/**
 * "R$ 1.892,34" → 1892.34
 *
 * O salário vem da ficha COM o prefixo "R$ " — sem tirar tudo que não é
 * dígito, vírgula ou ponto, o Number() dava NaN e o valor virava zero, o que
 * fazia todo mundo cair na regra de "salário por hora".
 */
function paraNumero(v: string | null | undefined): number {
  if (!v) return 0
  const limpo = String(v).replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.')
  return Number(limpo) || 0
}
/** 1234.56 → "1234,56" (o campo aceita vírgula) */
function paraCampo(n: number): string {
  return n > 0 ? n.toFixed(2).replace('.', ',') : ''
}

/** Qual total do ciclo corresponde a cada campo de contagem. */
const TOTAL_DO_CAMPO: Record<CampoContagem, (c: CicloAprovado) => number> = {
  quantidade: c => c.total_qtd,
  quantidade2: c => c.total_qtd2,
  quantidade3: c => c.total_qtd3,
  quantidade4: c => c.total_qtd4,
  quantidade5: c => c.total_qtd5,
}

export function LancamentosClient({
  config, competencia, linhas, empresas, historico, cicloAprovado, avariasCentral = [], catalogo = [],
}: {
  config: ConfigLancamento
  competencia: string
  linhas: LinhaLancamento[]
  empresas: EmpresaOpcao[]
  historico: RegistroLancamento[]
  cicloAprovado: CicloAprovado | null
  /** Perdas e danos vindos da Central de Chamados (só o tipo "avarias" recebe). */
  avariasCentral?: AvariaCentral[]
  /** Lista de preços dos itens de avaria (Avarias → Itens). */
  catalogo?: { nome: string; valor: number }[]
}) {
  const router = useRouter()
  const [busca, setBusca] = useState('')
  // "Quem aparece": a tela lista a empresa inteira para poder lançar, mas na
  // hora de conferir o que já foi lançado a lista cheia atrapalha.
  const [quem, setQuem] = useState<'todos' | 'com' | 'sem'>('todos')
  const [empresaFiltro, setEmpresaFiltro] = useState('')
  const [padrao, setPadrao] = useState('')
  const [valores, setValores] = useState<Record<string, string>>({})
  /** candidate_id → { quantidade, quantidade2, quantidade3, quantidade4 } digitados */
  const [contagens, setContagens] = useState<Record<string, Partial<Record<CampoContagem, string>>>>({})
  /** candidate_id → desconto digitado (tipos de valor fixo) */
  const [descontos, setDescontos] = useState<Record<string, string>>({})
  /** candidate_id → lista de itens (avarias) */
  const [itensPorCand, setItensPorCand] = useState<Record<string, ItemAvulso[]>>({})
  const [salvando, setSalvando] = useState(false)
  const [confirmando, setConfirmando] = useState(false)
  const [processando, setProcessando] = useState(false)
  const [erro, setErro] = useState('')
  const [ok, setOk] = useState('')
  const [historicoAberto, setHistoricoAberto] = useState<Set<string>>(new Set())
  const [removendo, setRemovendo] = useState<{ linha: LinhaLancamento; registro: RegistroLancamento } | null>(null)
  const { ask, dialog: dialogExclusao } = useConfirmarExclusao()

  const multiplos = !!config.itensMultiplos
  /** Só avarias têm recibo de ciência para assinar. */
  const ehAvaria = config.slug === 'avarias'
  const temContagens = config.colunas.length > 0

  /** Valor sugerido pelo percentual do salário (0 quando não se aplica). */
  function sugestaoDe(l: LinhaLancamento): number {
    if (!config.percentualSalario) return 0
    const salario = paraNumero(l.salario)
    // Salário abaixo de R$ 100 na ficha é valor/HORA (padrão dos
    // intermitentes): calcular percentual sobre isso daria um adicional
    // irrisório e enganoso, então melhor não sugerir nada.
    if (salario < 100) return 0
    return Math.round(salario * config.percentualSalario * 100) / 100
  }

  const itensDe = (l: LinhaLancamento): ItemAvulso[] =>
    itensPorCand[l.candidate_id] ?? [{ valor: '', descricao: '', qtd: '1' }]

  /**
   * Preço do item no cadastro, ignorando maiúscula e espaço — é o que permite
   * digitar "taça bordeaux" e receber o valor sem escolher no mouse.
   */
  /** Quando o mês foi aprovado (null = ainda não). */
  const cicloAprovadoEm = cicloAprovado?.aprovado_em ?? null

  /** Nome do cadastro de itens com a mesma chave ("taca agua" → "Taça de água"). */
  function nomeOficialDoItem(chave: string): string | null {
    const achado = catalogo.find(c => chaveItem(c.nome) === chave)
    return achado ? achado.nome : null
  }

  function precoDoCadastro(nome: string): number | null {
    const chave = nome.trim().toLowerCase()
    if (!chave) return null
    const achado = catalogo.find(c => c.nome.trim().toLowerCase() === chave)
    return achado ? achado.valor : null
  }

  function mudarItem(id: string, i: number, campo: keyof ItemAvulso, v: string) {
    setItensPorCand(prev => {
      const lista = [...(prev[id] ?? [{ valor: '', descricao: '', qtd: '1' }])]
      lista[i] = { ...lista[i], [campo]: v }
      // Item reconhecido no cadastro traz o valor junto; item de fora segue
      // digitado à mão, que é como as avarias novas entram.
      if (campo === 'descricao') {
        const preco = precoDoCadastro(v)
        if (preco !== null) lista[i] = { ...lista[i], valor: paraCampo(preco) }
      }
      return { ...prev, [id]: lista }
    })
  }
  function adicionarItem(id: string) {
    setItensPorCand(prev => ({
      ...prev,
      [id]: [...(prev[id] ?? [{ valor: '', descricao: '', qtd: '1' }]), { valor: '', descricao: '', qtd: '1' }],
    }))
  }
  /**
   * Tirar um item do lançamento SEMPRE pergunta antes (regra do dono,
   * 03/11/2026): num mês já aprovado, a linha que some aqui é um lançamento
   * que deixa de existir na próxima aprovação. Linha ainda em branco não tem
   * o que perder, então segue direto.
   */
  async function removerItem(id: string, i: number) {
    const item = (itensPorCand[id] ?? [])[i]
    const descricao = (item?.descricao ?? '').trim()
    const valor = (item?.valor ?? '').trim()
    if (descricao || valor) {
      const alvo = [
        descricaoComQuantidade({ ...item, descricao: descricao || 'item sem descrição' }),
        valor && `R$ ${paraCampo(totalDoItem(item))}`,
      ].filter(Boolean).join(' — ')
      if (!(await ask(`Remover ${alvo} deste lançamento?`))) return
    }
    setItensPorCand(prev => {
      const lista = (prev[id] ?? []).filter((_, k) => k !== i)
      return { ...prev, [id]: lista.length ? lista : [{ valor: '', descricao: '', qtd: '1' }] }
    })
  }

  /**
   * Recibo de ciência das avarias do MÊS: um PDF só e um recibo só, com os
   * itens discriminados (quantidade, valor unitário e valor) e o total do
   * período embaixo — decisão do dono em 10/11/2026, no lugar da folha por
   * item de 03/11. Uma assinatura cobre o mês inteiro.
   */
  function baixarRecibo(l: LinhaLancamento, competenciaDoMes: string) {
    const emp = empresas.find(e => e.id === l.empresa_id)
    const itens = itensDoMes.get(`${l.candidate_id}|${competenciaDoMes}`) ?? []
    gerarReciboAvaria({
      razaoSocial: emp?.razaoSocial ?? l.empresa ?? null,
      cnpj: emp?.cnpj ?? null,
      funcionario: l.nome,
      periodo: rotuloMes(competenciaDoMes),
      itens: itens.length > 0 ? itens : [{ descricao: null, valor: 0 }],
    })
  }

  const totalItensDe = (l: LinhaLancamento) =>
    Math.round(itensDe(l).reduce((s, it) => s + totalDoItem(it), 0) * 100) / 100

  /** Avarias: cada item tem quantidade, e o valor digitado é o unitário. */
  const comQuantidade = !!config.itensComQuantidade
  const valorFixo = !!config.valorFixo
  /** Valor é a própria conta: sem campo para digitar. */
  const valorCalculado = !!config.valorCalculado
  const descontoDe = (l: LinhaLancamento) => paraNumero(descontos[l.candidate_id])

  /**
   * Valor do mês. Em tipo de base fixa (quebra de caixa) é o cálculo menos o
   * desconto, nunca negativo — desconto maior que a base zera, não vira dívida.
   */
  const valorDe = (l: LinhaLancamento) => {
    if (multiplos) return totalItensDe(l)
    if (valorCalculado) return sugestaoDe(l)
    if (valorFixo) return Math.max(0, Math.round((sugestaoDe(l) - descontoDe(l)) * 100) / 100)
    return paraNumero(valores[l.candidate_id])
  }

  const ehHora = (campo: CampoContagem) => !!config.colunas.find(c => c.campo === campo)?.horas

  const contagemDe = (l: LinhaLancamento, campo: CampoContagem) => {
    const texto = contagens[l.candidate_id]?.[campo]
    return ehHora(campo) ? hhMmParaNumero(texto ?? '') : paraNumero(texto)
  }

  const temLancamento = (l: LinhaLancamento) =>
    valorDe(l) > 0 || config.colunas.some(c => contagemDe(l, c.campo) > 0)

  function mudarContagem(id: string, campo: CampoContagem, v: string) {
    // Em hora, aceita só dígitos e ":" enquanto digita; o hh:mm completo é
    // montado no blur — formatar a cada tecla atrapalha quem está digitando.
    const texto = ehHora(campo) ? v.replace(/[^\d:]/g, '').slice(0, 6) : v
    setContagens(prev => ({ ...prev, [id]: { ...(prev[id] ?? {}), [campo]: texto } }))
  }

  /** Ao sair do campo, "608" e "6:8" viram "06:08". */
  function normalizarHora(id: string, campo: CampoContagem) {
    setContagens(prev => {
      const atual = prev[id]?.[campo] ?? ''
      if (!atual.trim()) return prev
      return { ...prev, [id]: { ...(prev[id] ?? {}), [campo]: formatarHoras(hhMmParaNumero(atual)) } }
    })
  }

  // Com vários lançamentos por mês (avarias), o histórico soma por competência
  // — senão o mesmo mês apareceria repetido, uma vez por item.
  const historicoPorCand = useMemo(() => {
    const m = new Map<string, RegistroLancamento[]>()
    for (const h of historico) {
      const arr = m.get(h.candidate_id) ?? []
      const mesmoMes = arr.find(x => x.competencia === h.competencia)
      if (mesmoMes) {
        mesmoMes.valor = Math.round((mesmoMes.valor + h.valor) * 100) / 100
        mesmoMes.quantidade += h.quantidade
        mesmoMes.quantidade2 += h.quantidade2
        mesmoMes.quantidade3 += h.quantidade3
        mesmoMes.quantidade4 += h.quantidade4
        mesmoMes.quantidade5 += h.quantidade5
        mesmoMes.desconto = Math.round((mesmoMes.desconto + h.desconto) * 100) / 100
      } else {
        arr.push({ ...h })
      }
      m.set(h.candidate_id, arr)
    }
    for (const arr of m.values()) arr.sort((a, b) => b.competencia.localeCompare(a.competencia))
    return m
  }, [historico])

  // Os itens de cada mês, preservados: o histórico soma por competência, mas
  // "R$ 12,90" sem dizer do que se trata não serve para conferir nada.
  const itensDoMes = useMemo(() => {
    const m = new Map<string, ItemRecibo[]>()
    for (const h of historico) {
      const chave = `${h.candidate_id}|${h.competencia}`
      const arr = m.get(chave) ?? []
      // O recibo discrimina quantidade e valor de cada unidade, então a
      // descrição volta sem o "3x " e o unitário é recalculado do total.
      const { qtd, descricao } = separarQuantidade(h.observacao, h.quantidade)
      arr.push({
        descricao: descricao || null,
        quantidade: qtd,
        valorUnitario: Math.round((h.valor / qtd) * 100) / 100,
        valor: h.valor,
      })
      m.set(chave, arr)
    }
    return m
  }, [historico])

  const aprovadosNoMes = useMemo(() => {
    const m = new Map<string, RegistroLancamento>()
    for (const h of historico.filter(x => x.competencia === competencia)) {
      const atual = m.get(h.candidate_id)
      if (atual) {
        atual.valor = Math.round((atual.valor + h.valor) * 100) / 100
        atual.quantidade += h.quantidade
        atual.quantidade2 += h.quantidade2
        atual.quantidade3 += h.quantidade3
        atual.quantidade4 += h.quantidade4
        atual.quantidade5 += h.quantidade5
        atual.desconto = Math.round((atual.desconto + h.desconto) * 100) / 100
      } else {
        m.set(h.candidate_id, { ...h })
      }
    }
    return m
  }, [historico, competencia])

  /** Itens do mês já aprovados, para semear a lista das avarias. */
  const itensAprovadosNoMes = useMemo(() => {
    const m = new Map<string, ItemAvulso[]>()
    for (const h of historico.filter(x => x.competencia === competencia && x.valor > 0)) {
      const arr = m.get(h.candidate_id) ?? []
      // O que foi gravado é o TOTAL do item; aqui ele volta a ser
      // quantidade × unitário, para o campo abrir do jeito que foi digitado.
      const { qtd, descricao } = separarQuantidade(h.observacao, h.quantidade)
      arr.push({
        valor: paraCampo(Math.round((h.valor / qtd) * 100) / 100),
        descricao,
        qtd: String(qtd),
        refs: Array.from(new Set([...(h.referencias ?? []), ...numerosNoTexto(h.observacao)])),
      })
      m.set(h.candidate_id, arr)
    }
    return m
  }, [historico, competencia])

  // Mês novo: limpa antes de semear (este efeito vem ANTES do de baixo de
  // propósito — na ordem inversa apagaria o que acabou de ser semeado).
  useEffect(() => {
    setValores({}); setContagens({}); setItensPorCand({}); setDescontos({}); setErro(''); setOk('')
  }, [competencia])

  // Semeia o que já está aprovado e, quando o tipo é percentual do salário, a
  // sugestão calculada — sem encostar no que foi digitado e ainda não
  // aprovado, porque router.refresh() reexecuta este efeito.
  useEffect(() => {
    setValores(atual => {
      const novo = { ...atual }
      for (const l of linhas) {
        if (novo[l.candidate_id] !== undefined) continue
        const aprovado = aprovadosNoMes.get(l.candidate_id)
        if (aprovado && aprovado.valor > 0) { novo[l.candidate_id] = paraCampo(aprovado.valor); continue }
        const sugerido = sugestaoDe(l)
        if (sugerido > 0) novo[l.candidate_id] = paraCampo(sugerido)
      }
      return novo
    })
    setDescontos(atual => {
      const novo = { ...atual }
      for (const [id, r] of aprovadosNoMes) {
        if (novo[id] === undefined && r.desconto > 0) novo[id] = paraCampo(r.desconto)
      }
      return novo
    })
    setContagens(atual => {
      const novo = { ...atual }
      for (const [id, r] of aprovadosNoMes) {
        if (novo[id] !== undefined) continue
        const c: Partial<Record<CampoContagem, string>> = {}
        for (const col of config.colunas) {
          const v = r[col.campo]
          if (v > 0) c[col.campo] = col.horas ? formatarHoras(v) : paraCampo(v)
        }
        if (Object.keys(c).length) novo[id] = c
      }
      return novo
    })
    setItensPorCand(atual => {
      const novo = { ...atual }
      for (const [id, lista] of itensAprovadosNoMes) {
        if (novo[id] === undefined) novo[id] = lista
      }
      // Avarias que chegam prontas do Portal (Central + app Avarias). Duas
      // travas contra cobrar em dobro:
      //  1) ocorrência já coberta por uma linha (refs, ou o número no texto
      //     das linhas antigas) não entra de novo — mesmo com a descrição
      //     editada;
      //  2) mês JÁ APROVADO só recebe o que ficou cobrável DEPOIS da
      //     aprovação: o que existia foi revisado pelo RH, e o que ele tirou
      //     não volta sozinho. Para não cobrar algo novo, cancele na origem.
      const aprovadoEm = cicloAprovadoEm ? Date.parse(cicloAprovadoEm) : null
      const tocados = new Set<string>()

      // Ocorrência ALTERADA no app Avarias depois da aprovação do mês (nome
      // do item, valor): a linha que a cobre passa a mostrar a versão nova.
      // Pedido do dono em 02/12/2026 — ele renomeou "perda" para "Queima de
      // misto quente" no app e a folha continuava com "perda". Só vale para
      // linha de UMA ocorrência; o que o RH editou depois, na própria folha,
      // não é tocado se a origem não mudou de novo.
      if (aprovadoEm) {
        const porNumero = new Map(avariasCentral.filter(a => a.numero).map(a => [a.numero, a]))
        for (const id of Object.keys(novo)) {
          novo[id] = novo[id].map(it => {
            const refs = it.refs ?? []
            if (refs.length !== 1) return it
            const a = porNumero.get(refs[0])
            if (!a?.atualizado_em || Date.parse(a.atualizado_em) <= aprovadoEm) return it
            const doApp = itemDoPortal(a)
            const mudou = doApp.descricao !== it.descricao.trim()
              || Math.round(totalDoItem(doApp) * 100) !== Math.round(totalDoItem(it) * 100)
            if (!mudou) return it
            tocados.add(id)
            return doApp
          })
        }
      }

      for (const a of avariasCentral) {
        const id = a.candidate_id
        if (!id) continue
        if (aprovadoEm && a.criado_em && Date.parse(a.criado_em) <= aprovadoEm) continue
        const lista = (novo[id] ?? []).filter(i => i.descricao.trim() || paraNumero(i.valor) > 0)
        const cobertas = new Set(lista.flatMap(i => [...(i.refs ?? []), ...numerosNoTexto(i.descricao)]))
        if (a.numero && cobertas.has(a.numero)) continue
        novo[id] = [...lista, itemDoPortal(a)]
        tocados.add(id)
      }
      // Mesmo item → uma linha só, com a quantidade ao lado.
      for (const id of new Set([...tocados, ...itensAprovadosNoMes.keys()])) {
        if (novo[id]) novo[id] = agruparItens(novo[id], nomeOficialDoItem)
      }
      return novo
    })
    // `linhas` é estável dentro do mesmo render do servidor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aprovadosNoMes, itensAprovadosNoMes, avariasCentral])

  // Quem a Central cobrou e não tem ficha no Banco de Talentos: não dá para
  // lançar, então o RH precisa ver o nome em vez de a cobrança sumir.
  const idsConhecidos = useMemo(() => new Set(linhas.map(l => l.candidate_id)), [linhas])
  const avariasLancadas = useMemo(
    () => avariasCentral.filter(a => a.candidate_id && idsConhecidos.has(a.candidate_id)),
    [avariasCentral, idsConhecidos],
  )

  const avariasSemFicha = useMemo(
    () => avariasCentral.filter(a => !a.candidate_id || !idsConhecidos.has(a.candidate_id)),
    [avariasCentral, idsConhecidos],
  )

  const filtradas = linhas.filter(l => {
    if (empresaFiltro && l.empresa_id !== empresaFiltro) return false
    if (quem === 'com' && !temLancamento(l)) return false
    if (quem === 'sem' && temLancamento(l)) return false
    const termo = busca.trim()
    if (!termo) return true
    const digitos = termo.replace(/\D/g, '')
    if (digitos.length >= 3 && (l.cpf ?? '').includes(digitos)) return true
    return contemBusca(`${l.nome} ${l.cargo ?? ''}`, termo)
  })

  // A busca por nome é SÓ visual: o fechamento vale para a empresa inteira,
  // porque a rota substitui o escopo. Mandar a lista visível apagaria o resto.
  const noEscopo = linhas.filter(l => !empresaFiltro || l.empresa_id === empresaFiltro)

  const comLancamento = noEscopo.filter(temLancamento).length
  const totalValor = noEscopo.reduce((s, l) => s + valorDe(l), 0)
  const nomeEmpresa = empresas.find(e => e.id === empresaFiltro)?.nome
  const baseNome = `${config.slug}-${competencia.slice(0, 7)}${nomeEmpresa ? '-' + nomeEmpresa.replace(/[^\w]+/g, '-') : ''}`

  const alternarHistorico = (id: string) => setHistoricoAberto(s => {
    const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n
  })

  function aplicarATodos() {
    const texto = padrao.trim()
    if (!texto) return
    if (valorFixo) {
      setDescontos(v => {
        const novo = { ...v }
        for (const l of filtradas) novo[l.candidate_id] = texto
        return novo
      })
    } else if (config.temValor && !multiplos) {
      setValores(v => {
        const novo = { ...v }
        for (const l of filtradas) novo[l.candidate_id] = texto
        return novo
      })
    } else if (temContagens) {
      const campo = config.colunas[0].campo
      setContagens(prev => {
        const novo = { ...prev }
        for (const l of filtradas) novo[l.candidate_id] = { ...(novo[l.candidate_id] ?? {}), [campo]: texto }
        return novo
      })
    }
    setOk(`Aplicado a ${filtradas.length} colaborador${filtradas.length !== 1 ? 'es' : ''}.`)
  }

  async function aprovar() {
    setSalvando(true); setErro(''); setOk('')
    try {
      // Com vários itens por pessoa, cada avaria vira uma LINHA própria: é
      // isso que preserva a descrição de cada uma no fechamento.
      const itens = multiplos
        ? noEscopo.flatMap(l => itensDe(l)
            .filter(it => totalDoItem(it) > 0)
            .map(it => ({
              candidate_id: l.candidate_id, nome: l.nome, cargo: l.cargo,
              empresa_id: l.empresa_id, empresa_nome: l.empresa,
              // Vai o total do item; a quantidade fica na coluna própria e
              // também na observação, que é o que se lê no recibo.
              valor: totalDoItem(it),
              quantidade: quantidadeDoItem(it),
              observacao: descricaoComQuantidade(it),
              referencias: it.refs ?? [],
            })))
        : noEscopo.map(l => ({
            candidate_id: l.candidate_id, nome: l.nome, cargo: l.cargo,
            empresa_id: l.empresa_id, empresa_nome: l.empresa,
            valor: config.temValor ? valorDe(l) : 0,
            desconto: valorFixo ? descontoDe(l) : 0,
            quantidade: contagemDe(l, 'quantidade'),
            quantidade2: contagemDe(l, 'quantidade2'),
            quantidade3: contagemDe(l, 'quantidade3'),
            quantidade4: contagemDe(l, 'quantidade4'),
            quantidade5: contagemDe(l, 'quantidade5'),
          }))

      const res = await fetch(`/api/admin/folha-pagamento/lancamentos/${config.slug}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ competencia, escopo_empresa: empresaFiltro || null, itens }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || 'Erro ao aprovar.')
      setOk(`${d.aprovados} lançamento(s) registrados em ${rotuloMes(competencia)}.`)
      setConfirmando(false)
      router.refresh()
    } catch (e) {
      setErro((e as Error).message)
    } finally { setSalvando(false) }
  }

  async function remover() {
    if (!removendo) return
    setProcessando(true); setErro('')
    try {
      const res = await fetch(`/api/admin/folha-pagamento/lancamentos/${config.slug}`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          competencia: removendo.registro.competencia,
          candidate_id: removendo.linha.candidate_id,
        }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || 'Erro ao remover.')
      setOk('Lançamento removido.'); setRemovendo(null)
      router.refresh()
    } catch (e) {
      setErro((e as Error).message)
    } finally { setProcessando(false) }
  }

  /** Resumo de um mês no histórico: contagens e/ou valor. */
  function resumoRegistro(h: RegistroLancamento): string {
    const partes: string[] = []
    for (const c of config.colunas) {
      const v = h[c.campo]
      if (v > 0) partes.push(`${c.horas ? formatarHoras(v) : v} ${c.rotulo.toLowerCase()}`)
    }
    if (config.temValor && h.valor > 0) partes.push(brl(h.valor))
    if (h.desconto > 0) partes.push(`desconto ${brl(h.desconto)}`)
    return partes.join(' · ') || '—'
  }

  const CABECALHO = [
    'Colaborador', 'Empresa', 'Cargo',
    ...config.colunas.map(c => c.rotulo),
    ...(config.temValor && valorFixo ? ['Base', 'Desconto', 'Valor do mês'] : []),
    ...(config.temValor && !valorFixo ? ['Valor'] : []),
  ]

  async function exportar() {
    const corpo = filtradas.map(l => [
      formatName(l.nome), l.empresa ?? '—', l.cargo ?? '—',
      ...config.colunas.map(c => (c.horas ? formatarHoras(contagemDe(l, c.campo)) : contagemDe(l, c.campo))),
      ...(config.temValor && valorFixo ? [sugestaoDe(l), descontoDe(l), valorDe(l)] : []),
      ...(config.temValor && !valorFixo ? [valorDe(l)] : []),
    ])
    baixarArquivo(await gerarXlsx([CABECALHO, ...corpo], config.titulo), `${baseNome}.xlsx`)
  }

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-5">
      {/* ── Cabeçalho ── */}
      <div className="flex items-start gap-3 flex-wrap">
        <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
          <Wallet className="w-5 h-5 text-primary" />
        </div>
        <div className="flex-1 min-w-[220px]">
          <h1 className="text-2xl font-bold leading-tight">{config.titulo}</h1>
          <p className="text-sm text-muted-foreground">{config.descricao}</p>
          {config.slug === 'avarias' && (
            <p className="text-[12.5px] text-muted-foreground mt-0.5">
              {catalogo.length > 0
                ? `Digite o começo do nome: ${catalogo.length} ite${catalogo.length !== 1 ? 'ns' : 'm'} cadastrado${catalogo.length !== 1 ? 's' : ''} preenche${catalogo.length !== 1 ? 'm' : ''} o valor sozinho. `
                : 'Nenhum item cadastrado ainda — dá para digitar o nome e o valor na hora. '}
              <Link href="/admin/folha-pagamento/itens-avaria" className="text-primary font-medium hover:underline">
                Itens de avaria
              </Link>
            </p>
          )}
        </div>

        <div className="inline-flex items-center rounded-lg border bg-white overflow-hidden">
          <Link href={`?competencia=${mesVizinho(competencia, -1)}`} scroll={false}
            className="p-2 hover:bg-gray-50" title="Mês anterior">
            <ChevronLeft className="w-4 h-4 text-gray-500" />
          </Link>
          <span className="px-3 text-[13px] font-semibold text-gray-800 border-x whitespace-nowrap">
            {maiuscula(rotuloMes(competencia))}
          </span>
          <Link href={`?competencia=${mesVizinho(competencia, 1)}`} scroll={false}
            className="p-2 hover:bg-gray-50" title="Mês seguinte">
            <ChevronRight className="w-4 h-4 text-gray-500" />
          </Link>
        </div>

        <Button variant="outline" onClick={exportar} disabled={filtradas.length === 0} className="gap-1.5">
          <Download className="w-3.5 h-3.5" />Exportar
        </Button>
      </div>

      {config.percentualSalario && (
        <p className="text-[12.5px] text-muted-foreground flex items-center gap-1.5">
          <Calculator className="w-3.5 h-3.5 shrink-0" />
          O valor é {Math.round(config.percentualSalario * 100)}% do salário da ficha
          {valorCalculado
            ? ' e não é editável aqui: para mudar, corrija o salário na ficha do colaborador.'
            : ' — confira e ajuste onde precisar antes de aprovar.'}
        </p>
      )}

      {cicloAprovado && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 flex items-center gap-2 flex-wrap">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <p className="text-[13px] text-emerald-900 flex-1">
            Mês <strong>registrado</strong>
            {config.temValor && <> — {brl(cicloAprovado.total_valor)}</>}
            {/* O total sai do CAMPO da coluna, não da posição dela: a ordem
                das colunas na tela muda, o campo no banco não. */}
            {config.colunas.map(c => {
              const t = TOTAL_DO_CAMPO[c.campo](cicloAprovado)
              return t > 0 ? <span key={c.campo}> · {t} {c.rotulo.toLowerCase()}</span> : null
            })}
            {cicloAprovado.aprovado_por ? ` por ${cicloAprovado.aprovado_por}` : ''}. Reaprovar substitui o registro.
          </p>
        </div>
      )}

      {/* ── Avarias que chegam prontas do Portal (Central de Chamados + app Avarias) ── */}
      {multiplos && avariasCentral.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 flex flex-col gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <Wallet className="w-4 h-4 text-amber-700 shrink-0" />
            <p className="text-[13px] text-amber-900 flex-1">
              <strong>{avariasLancadas.length}</strong> avaria(s) de {rotuloMes(competencia)} vindas do Portal já
              estão lançadas abaixo — as aprovadas no <strong>app Avarias</strong> (AVR-…) e as perdas/danos da
              <strong> Central de Chamados</strong> (BDT-…). Confira e aprove o mês. Para não cobrar, cancele a
              ocorrência no app de origem.
            </p>
          </div>
          {avariasLancadas.length > 0 && (
            <ul className="text-[12px] text-amber-900/90 flex flex-col gap-0.5">
              {avariasLancadas.slice(0, 8).map(a => (
                <li key={`${a.numero}-${a.descricao}`}>
                  {formatName(a.colaborador)} — {Number(a.quantidade) > 1 ? `${a.quantidade}x ` : ''}{a.descricao} · {brl(a.valor)}
                </li>
              ))}
              {avariasLancadas.length > 8 && <li>e mais {avariasLancadas.length - 8}…</li>}
            </ul>
          )}
          {avariasSemFicha.length > 0 && (
            <p className="text-[12px] text-amber-900/90">
              {avariasSemFicha.length} sem ficha no Banco de Talentos (não dá para lançar):{' '}
              {avariasSemFicha.slice(0, 4).map(a => formatName(a.colaborador)).join(', ')}
              {avariasSemFicha.length > 4 ? '…' : ''}
            </p>
          )}
        </div>
      )}

      {/* ── Filtros ── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input value={busca} onChange={e => setBusca(e.target.value)}
            placeholder="Buscar por nome, cargo ou CPF…"
            className="h-9 w-full border border-gray-300 rounded-md pl-8 pr-2.5 text-sm bg-white" />
        </div>
        <select value={empresaFiltro} onChange={e => setEmpresaFiltro(e.target.value)}
          className="h-9 w-full border border-gray-300 rounded-md px-2.5 text-sm bg-white">
          <option value="">Todas as empresas</option>
          {empresas.map(e => <option key={e.id} value={e.id}>{e.nome}</option>)}
        </select>
        <select value={quem} onChange={e => setQuem(e.target.value as 'todos' | 'com' | 'sem')}
          className="h-9 w-full border border-gray-300 rounded-md px-2.5 text-sm bg-white">
          <option value="todos">Todos os colaboradores</option>
          <option value="com">Só com {config.titulo.toLowerCase()}</option>
          <option value="sem">Só sem {config.titulo.toLowerCase()}</option>
        </select>
        {/* Nada para digitar em massa quando o valor é a própria conta. */}
        {!multiplos && !(valorCalculado && !temContagens) && (
          <div className="flex gap-2">
            <input value={padrao} onChange={e => setPadrao(e.target.value.replace(/[^\d,]/g, ''))}
              placeholder={valorFixo ? 'Desconto p/ todos' : config.temValor && !valorCalculado ? 'Valor p/ todos' : `${config.colunas[0]?.rotulo ?? 'Qtd'} p/ todos`}
              inputMode="decimal"
              className="h-9 flex-1 min-w-0 border border-gray-300 rounded-md px-2.5 text-sm bg-white" />
            <Button variant="outline" onClick={aplicarATodos} disabled={!padrao.trim() || filtradas.length === 0}
              className="gap-1.5 shrink-0" title="Aplicar aos listados">
              <Copy className="w-3.5 h-3.5" />Todos
            </Button>
          </div>
        )}
        <Button onClick={() => { setErro(''); setOk(''); setConfirmando(true) }}
          disabled={comLancamento === 0}
          title={comLancamento === 0 ? 'Preencha pelo menos um colaborador' : undefined}
          className="gap-1.5 w-full sm:col-start-2 lg:col-start-4">
          <Check className="w-3.5 h-3.5" />Aprovar
        </Button>
      </div>

      {/* ── Resumo ── */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Cartao titulo="Listados" valor={String(filtradas.length)} cor="text-gray-900" />
        {config.temValor && <Cartao titulo="Total" valor={brl(totalValor)} cor="text-primary" />}
        {valorFixo && (
          <Cartao titulo="Descontos" valor={brl(noEscopo.reduce((s, l) => s + descontoDe(l), 0))} cor="text-amber-700" />
        )}
      </div>

      {erro && <p className="text-[13px] text-red-600 flex items-center gap-1"><AlertCircle className="w-3.5 h-3.5" />{erro}</p>}
      {ok && <p className="text-[13px] text-emerald-700 flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" />{ok}</p>}

      {/* Sugestões do cadastro de itens: nativo do navegador, funciona no
          celular e não atrapalha quem digita um item que não está na lista. */}
      {catalogo.length > 0 && (
        <datalist id="cadastro-itens-avaria">
          {catalogo.map(c => <option key={c.nome} value={c.nome}>{brl(c.valor)}</option>)}
        </datalist>
      )}

      {/* ── Lista ── */}
      <div className="rounded-2xl border bg-white shadow-sm overflow-hidden">
        {/* A rolagem é DESTA área (e não da página): é o que dá ao cabeçalho um
            ponto fixo para grudar enquanto a lista corre por baixo. */}
        <div className="overflow-auto max-h-[70vh]">
          {/* border-separate porque a coluna presa precisa pintar o próprio
              fundo e a própria borda — com bordas colapsadas a linha some
              justamente na célula que fica parada. */}
          <table className="w-full text-sm border-separate border-spacing-0">
            <thead className="bg-gray-50 border-b">
              <tr className="text-left text-[11px] uppercase tracking-wide text-muted-foreground align-bottom [&>th]:border-b [&>th]:border-gray-200">
                <th className="pl-5 pr-3 py-2 font-semibold sticky top-0 z-20 bg-gray-50">Colaborador</th>
                <th className="px-3 py-2 font-semibold sticky top-0 z-20 bg-gray-50">Empresa</th>
                {/* Quatro contagens cabem porque a coluna é estreita: o
                    conteúdo é sempre um número de 1 a 3 dígitos. */}
                {/* O rótulo quebra em duas linhas em vez de esticar a coluna:
                    "Adicional noturno 20%" numa linha só empurrava a tabela
                    para fora do quadro. */}
                {config.colunas.map(c => (
                  <th key={c.campo} className="px-2 py-2 font-semibold text-center max-w-[86px] sticky top-0 z-20 bg-gray-50">{c.rotulo}</th>
                ))}
                {config.temValor && valorFixo && (
                  <>
                    <th className="px-3 py-2 font-semibold text-right whitespace-nowrap sticky top-0 z-20 bg-gray-50">
                      Base ({Math.round((config.percentualSalario ?? 0) * 100)}%)
                    </th>
                    <th className="px-3 py-2 font-semibold text-right whitespace-nowrap sticky top-0 z-20 bg-gray-50">Desconto</th>
                    <th className="px-3 py-2 font-semibold text-right whitespace-nowrap sticky top-0 z-20 bg-gray-50">Valor do mês</th>
                  </>
                )}
                {config.temValor && !valorFixo && (
                  <th className="px-3 py-2 font-semibold sticky top-0 z-20 bg-gray-50">
                    {multiplos ? `Valor e ${(config.rotuloDescricao ?? 'descrição').toLowerCase()}` : 'Valor'}
                  </th>
                )}
                {/* Em avarias a coluna "Ficha" não fica presa à direita: presa,
                    ela cobria a lixeira das linhas de item. */}
                <th className={`pl-4 pr-5 py-2 w-px top-0 bg-gray-50 ${multiplos ? '' : 'sticky right-0 z-30'}`} />
              </tr>
            </thead>
            <tbody className="[&>tr>td]:border-t [&>tr>td]:border-gray-200">
              {filtradas.map(l => {
                const hist = historicoPorCand.get(l.candidate_id) ?? []
                const jaAprovado = aprovadosNoMes.get(l.candidate_id)
                const sugerido = sugestaoDe(l)
                return (
                  <tr key={l.candidate_id} className="group hover:bg-gray-50 align-top">
                    <td className="pl-5 pr-3 py-2 whitespace-nowrap">
                      <span className="font-medium text-gray-900">{formatName(l.nome)}</span>
                      {l.vinculo === 'intermitente' && (
                        <span className="ml-2 text-[9px] font-bold uppercase tracking-wide rounded-full px-1.5 py-0.5 bg-sky-100 text-sky-700 align-middle">
                          Intermitente
                        </span>
                      )}
                      {l.cargo && <span className="block text-[11px] text-muted-foreground">{l.cargo}</span>}
                      {hist.length > 0 && (
                        <div className="mt-1">
                          <button onClick={() => alternarHistorico(l.candidate_id)}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline">
                            {historicoAberto.has(l.candidate_id)
                              ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                            <History className="w-3 h-3" />
                            {hist.length} {hist.length === 1 ? 'mês' : 'meses'}
                          </button>
                          {historicoAberto.has(l.candidate_id) && (
                            <div className="mt-1 ml-4 pl-2.5 border-l-2 border-emerald-200 space-y-0.5">
                              {hist.map(h => (
                                <div key={h.competencia}>
                                  <p className="text-[11.5px] text-gray-600 flex items-center gap-1">
                                    <span>
                                      {maiuscula(rotuloMes(h.competencia))}{' — '}
                                      <strong className="text-emerald-700">{resumoRegistro(h)}</strong>
                                    </span>
                                    {/* Recibo de ciência do mês: um PDF, uma folha
                                        por avaria, para o colaborador assinar. */}
                                    {ehAvaria && (
                                      <button onClick={() => baixarRecibo(l, h.competencia)}
                                        title="Recibo de ciência das avarias deste mês (PDF)"
                                        className="inline-flex items-center gap-1 shrink-0 px-2 py-0.5 rounded-md bg-red-600 text-white text-[10.5px] font-semibold hover:bg-red-700 transition-colors">
                                        <FileSignature className="w-3 h-3" />Recibo
                                      </button>
                                    )}
                                    <button onClick={() => setRemovendo({ linha: l, registro: h })}
                                      title="Remover o lançamento deste mês"
                                      className="p-1 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded">
                                      <Trash2 className="w-3 h-3" />
                                    </button>
                                  </p>
                                  {/* Item a item, descrição primeiro. */}
                                  {multiplos && (itensDoMes.get(`${l.candidate_id}|${h.competencia}`) ?? []).map((it, i) => (
                                    <p key={i} className="text-[11px] text-muted-foreground ml-2 flex items-center gap-1">
                                      <span>{it.descricao || 'sem descrição'} — {brl(it.valor)}</span>
                                    </p>
                                  ))}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    {/* Nome de empresa longo é cortado com reticências: ele
                        não pode decidir a largura da tabela. */}
                    <td className="px-3 py-2 text-gray-600">
                      <span className="block max-w-[150px] truncate" title={l.empresa ?? undefined}>
                        {l.empresa ?? '—'}
                      </span>
                    </td>

                    {config.colunas.map(c => (
                      <td key={c.campo} className="px-2 py-2 text-center">
                        <input value={contagens[l.candidate_id]?.[c.campo] ?? ''}
                          onChange={e => mudarContagem(l.candidate_id, c.campo, e.target.value)}
                          onBlur={() => c.horas && normalizarHora(l.candidate_id, c.campo)}
                          placeholder={c.horas ? '00:00' : '0'} inputMode={c.horas ? 'numeric' : 'decimal'}
                          title={c.horas ? 'Horas e minutos (hh:mm)' : undefined}
                          className={`h-8 mx-auto block border border-gray-300 rounded-md px-2 text-[13px] bg-white text-center ${c.horas ? 'w-[62px]' : 'w-14'}`} />
                      </td>
                    ))}

                    {config.temValor && !multiplos && !valorFixo && !valorCalculado && (
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-2">
                          <span className="text-[12px] text-gray-400">R$</span>
                          <input value={valores[l.candidate_id] ?? ''}
                            onChange={e => setValores(v => ({ ...v, [l.candidate_id]: e.target.value.replace(/[^\d,]/g, '') }))}
                            placeholder="0,00" inputMode="decimal"
                            className="h-8 w-24 border border-gray-300 rounded-md px-2 text-[13px] bg-white text-right" />
                          {jaAprovado && <span className="text-[11px] font-semibold text-emerald-700">✓</span>}
                        </div>
                        {sugerido > 0 && (
                          <span className="block text-[10.5px] text-muted-foreground mt-0.5">
                            {Math.round((config.percentualSalario ?? 0) * 100)}% de {brl(paraNumero(l.salario))}
                          </span>
                        )}
                        {config.percentualSalario && sugerido === 0 && (
                          <span className="block text-[10.5px] text-amber-700 mt-0.5">
                            {l.salario ? 'salário por hora — informe o valor' : 'sem salário na ficha'}
                          </span>
                        )}
                      </td>
                    )}

                    {config.temValor && valorCalculado && (
                      /* Sem campo de propósito: o adicional é regra do cargo,
                         não digitação. O que muda o valor é o salário da ficha. */
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        {sugerido > 0 ? (
                          <>
                            <span className="font-semibold text-gray-900">{brl(sugerido)}</span>
                            {jaAprovado && <span className="text-[11px] font-semibold text-emerald-700"> ✓</span>}
                            <span className="block text-[10.5px] text-muted-foreground">
                              {Math.round((config.percentualSalario ?? 0) * 100)}% de {brl(paraNumero(l.salario))}
                            </span>
                          </>
                        ) : (
                          <span className="text-[11px] text-amber-700">
                            {l.salario ? 'salário por hora — sem cálculo' : 'sem salário na ficha'}
                          </span>
                        )}
                      </td>
                    )}

                    {config.temValor && valorFixo && (
                      <>
                        {/* Base calculada: não editável de propósito — é regra,
                            não digitação. O que varia no mês é o desconto. */}
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          {sugestaoDe(l) > 0 ? (
                            <span className="text-gray-700">{brl(sugestaoDe(l))}</span>
                          ) : (
                            <span className="text-[11px] text-amber-700">
                              {l.salario ? 'salário por hora' : 'sem salário na ficha'}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-1.5 justify-end">
                            <span className="text-[12px] text-gray-400">R$</span>
                            <input value={descontos[l.candidate_id] ?? ''}
                              onChange={e => setDescontos(v => ({ ...v, [l.candidate_id]: e.target.value.replace(/[^\d,]/g, '') }))}
                              placeholder="0,00" inputMode="decimal"
                              disabled={sugestaoDe(l) <= 0}
                              className="h-8 w-24 border border-gray-300 rounded-md px-2 text-[13px] bg-white text-right disabled:bg-gray-50 disabled:text-gray-400" />
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          <span className="font-semibold text-gray-900">{brl(valorDe(l))}</span>
                          {jaAprovado && <span className="text-[11px] font-semibold text-emerald-700"> ✓</span>}
                          {descontoDe(l) > sugestaoDe(l) && sugestaoDe(l) > 0 && (
                            <span className="block text-[10.5px] text-amber-700">
                              desconto maior que a base — zerado
                            </span>
                          )}
                        </td>
                      </>
                    )}

                    {/* Vários itens por pessoa: valor + descrição, um por linha,
                        com o total do mês no rodapé da célula. */}
                    {config.temValor && multiplos && (
                      <td className="px-3 py-2">
                        <div className="space-y-1.5">
                          {itensDe(l).map((it, i) => (
                            <div key={i} className="flex items-center gap-1.5">
                              {/* Descrição antes do valor: primeiro se diz o
                                  que é, depois quanto custa. */}
                              <input value={it.descricao}
                                onChange={e => mudarItem(l.candidate_id, i, 'descricao', e.target.value)}
                                placeholder={config.rotuloDescricao ?? 'Descrição'}
                                list={catalogo.length > 0 ? 'cadastro-itens-avaria' : undefined}
                                autoComplete="off"
                                className="h-8 flex-1 min-w-[120px] max-w-[280px] border border-gray-300 rounded-md px-2 text-[13px] bg-white" />
                              {/* Quantidade ao lado do item: dois copos iguais
                                  são uma linha com 2, não a mesma linha duas
                                  vezes. O valor ao lado é o de UMA unidade. */}
                              {comQuantidade && (
                                <input value={it.qtd}
                                  onChange={e => mudarItem(l.candidate_id, i, 'qtd', e.target.value.replace(/\D/g, '').slice(0, 3))}
                                  placeholder="1" inputMode="numeric" title="Quantidade"
                                  className="h-8 w-12 shrink-0 border border-gray-300 rounded-md px-1 text-[13px] bg-white text-center" />
                              )}
                              <span className="text-[12px] text-gray-400">{comQuantidade ? '× R$' : 'R$'}</span>
                              <input value={it.valor}
                                onChange={e => mudarItem(l.candidate_id, i, 'valor', e.target.value.replace(/[^\d,]/g, ''))}
                                placeholder="0,00" inputMode="decimal" title="Valor de cada unidade"
                                className="h-8 w-24 shrink-0 border border-gray-300 rounded-md px-2 text-[13px] bg-white text-right" />
                              {comQuantidade && quantidadeDoItem(it) > 1 && totalDoItem(it) > 0 && (
                                <span className="text-[12px] font-medium text-gray-700 whitespace-nowrap shrink-0">
                                  = {brl(totalDoItem(it))}
                                </span>
                              )}
                              {/* Espaço FIXO para lixeira e "+": com a descrição
                                  empurrando a linha, a lixeira ia parar embaixo
                                  da coluna "Ficha" (que fica presa à direita) e
                                  sumia — só a última linha mostrava. Agora toda
                                  linha com conteúdo tem a sua lixeira. */}
                              <div className="w-[52px] shrink-0 flex items-center gap-0.5">
                                {(itensDe(l).length > 1 || it.descricao.trim() || paraNumero(it.valor) > 0) && (
                                  <button onClick={() => removerItem(l.candidate_id, i)} title="Remover este item"
                                    className="p-1 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded">
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                {i === itensDe(l).length - 1 && (
                                  <button onClick={() => adicionarItem(l.candidate_id)} title="Adicionar outro item"
                                    className="p-1 text-primary hover:bg-primary/10 rounded">
                                    <Plus className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </div>
                          ))}
                          {totalItensDe(l) > 0 && (
                            <p className="text-[11.5px] text-gray-600 pl-6">
                              Total do mês: <strong className="text-gray-900">{brl(totalItensDe(l))}</strong>
                              {jaAprovado && <span className="text-emerald-700 font-semibold"> ✓</span>}
                            </p>
                          )}
                        </div>
                      </td>
                    )}

                    <td className={`pl-4 pr-5 py-2 text-right align-middle bg-white group-hover:bg-gray-50 ${multiplos ? '' : 'sticky right-0 z-10'}`}>
                      <Link href={`/admin/candidatos/${l.candidate_id}?tab=ficha`}
                        className="inline-flex items-center gap-1 text-[12px] font-medium text-primary hover:underline whitespace-nowrap">
                        Ficha<ExternalLink className="w-3 h-3" />
                      </Link>
                    </td>
                  </tr>
                )
              })}
              {filtradas.length === 0 && (
                <tr>
                  <td colSpan={4 + config.colunas.length + (valorFixo ? 2 : 0)} className="px-4 py-10 text-center text-sm text-muted-foreground">
                    Nenhum colaborador nesta lista.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ── Confirmar aprovação ── */}
      {confirmando && (
        <Modal titulo={`Aprovar ${config.titulo.toLowerCase()}`} onFechar={() => setConfirmando(false)}>
          <p className="text-[13px] text-gray-700">
            Registrar <strong>{comLancamento}</strong> lançamento(s) em{' '}
            <strong>{maiuscula(rotuloMes(competencia))}</strong>
            {nomeEmpresa ? <> para <strong>{nomeEmpresa}</strong></> : ' para todas as empresas'}
            {config.temValor && <> — total de <strong>{brl(totalValor)}</strong></>}.
          </p>
          <p className="text-[12px] text-muted-foreground">
            Reaprovar substitui o que já estava registrado {nomeEmpresa ? 'nesta empresa' : 'no mês'}.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirmando(false)} disabled={salvando}>Cancelar</Button>
            <Button onClick={aprovar} disabled={salvando} className="gap-1.5">
              {salvando ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}Aprovar
            </Button>
          </div>
        </Modal>
      )}

      {dialogExclusao}

      {/* ── Remover lançamento ── */}
      {removendo && (
        <Modal titulo="Remover lançamento" onFechar={() => setRemovendo(null)}>
          <p className="text-[13px] text-gray-700">
            Remover o lançamento de <strong>{formatName(removendo.linha.nome)}</strong> em{' '}
            <strong>{maiuscula(rotuloMes(removendo.registro.competencia))}</strong>? Não dá para desfazer.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setRemovendo(null)} disabled={processando}>Cancelar</Button>
            <Button onClick={remover} disabled={processando} className="gap-1.5 bg-red-600 hover:bg-red-700">
              {processando ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}Remover
            </Button>
          </div>
        </Modal>
      )}
    </div>
  )
}

function Cartao({ titulo, valor, cor }: { titulo: string; valor: string; cor: string }) {
  return (
    <div className="rounded-2xl border bg-white shadow-sm p-3">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{titulo}</p>
      <p className={`text-xl font-bold ${cor}`}>{valor}</p>
    </div>
  )
}

function Modal({ titulo, onFechar, children }: { titulo: string; onFechar: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onFechar}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-5 space-y-3" onClick={e => e.stopPropagation()}>
        <h2 className="text-base font-semibold">{titulo}</h2>
        {children}
      </div>
    </div>
  )
}
