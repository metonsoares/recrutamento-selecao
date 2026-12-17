import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServerClient, createSupabaseServiceClient } from '@/lib/supabase-server'
import { requirePermissionApi } from '@/lib/auth-guard'
import { conferirData } from '@/lib/helpers'
import { dataBr } from '@/lib/aviso-previo'
import type { ArquivoAnexo, DadosDesligamento, FichaArquivada } from '@/lib/contrato-anterior'

export const dynamic = 'force-dynamic'

type Json = Record<string, unknown>

const erro = (msg: string, status = 400) => NextResponse.json({ error: msg }, { status })

/** "R$ 1.892,34" → 1892.34 */
function valorBrl(v: unknown): number {
  return Number(String(v ?? '').replace(/\D/g, '')) / 100
}

/** Dia em São Paulo de um timestamp (o banco guarda em UTC). */
function diaSp(ts: string): string {
  return new Date(ts).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
}

/** Só aceita arquivo da própria pessoa: o caminho vem do navegador. */
function arquivoValido(v: unknown, candidateId: string): ArquivoAnexo | null {
  const f = v as Partial<ArquivoAnexo> | null
  if (!f?.path || !String(f.path).startsWith(`${candidateId}/`)) return null
  return { url: String(f.url ?? ''), name: String(f.name ?? 'arquivo'), path: String(f.path) }
}

async function semPermissao(): Promise<NextResponse | null> {
  return (await requirePermissionApi('acao.desligar')) ?? (await requirePermissionApi('ficha.admissao'))
}

/**
 * POST /api/admin/candidatos/[id]/nova-admissao
 *
 * Encerra o contrato atual e abre outro, em geral em outra empresa.
 * body: {
 *   desligamento?: { date, requester, letter } — obrigatório se a pessoa ainda
 *     está contratada; ignorado se já está desligada (vale o registro dela)
 *   admissao: { company_id, date, function_title, salary, status }
 * }
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const denied = await semPermissao()
    if (denied) return denied

    const { id } = await params
    const body = (await req.json().catch(() => ({}))) as { desligamento?: Json; admissao?: Json }
    const adm = body.admissao ?? {}

    const companyId = String(adm.company_id ?? '').trim()
    const dataAdmissao = String(adm.date ?? '').trim()
    const funcao = String(adm.function_title ?? '').trim()
    const salario = valorBrl(adm.salary)
    const status = adm.status === 'aprovado' ? 'aprovado' : 'contratado'

    if (!/^[0-9a-f-]{36}$/i.test(companyId)) return erro('Escolha a empresa da nova admissão.')
    const problemaAdm = conferirData(dataAdmissao, 'A data da nova admissão')
    if (problemaAdm) return erro(problemaAdm)
    if (!funcao) return erro('Informe a função na nova empresa.')
    if (!(salario > 0)) return erro('Informe o salário na nova empresa.')

    const supabase = await createSupabaseServiceClient()
    const [
      { data: app, error }, { data: empresa }, { data: aumentos }, { data: funcoes }, { data: ferias }, { data: abertos },
    ] = await Promise.all([
      supabase.from('applications')
        .select('id, status, updated_at, admission_form, contract_data, company_docs, aso_data, termination_data, terminated_at, admission_form_history')
        .eq('candidate_id', id).eq('is_latest', true).maybeSingle(),
      supabase.from('companies').select('id, apelido, razao_social').eq('id', companyId).maybeSingle(),
      supabase.from('salary_raises').select('raise_date').eq('candidate_id', id).order('raise_date', { ascending: false }).limit(1),
      supabase.from('role_changes').select('change_date').eq('candidate_id', id).order('change_date', { ascending: false }).limit(1),
      supabase.from('vacations').select('end_date').eq('candidate_id', id).order('end_date', { ascending: false }).limit(1),
      supabase.from('absences').select('id').eq('candidate_id', id).eq('kind', 'afastamento').eq('em_aberto', true).limit(1),
    ])
    if (error) return erro(error.message, 500)
    if (!app) return erro('Candidatura não encontrada.', 404)
    if (!empresa) return erro('Empresa não encontrada.', 404)

    const jaDesligado = app.status === 'desligado'
    if (!jaDesligado && app.status !== 'contratado' && app.status !== 'aprovado') {
      return erro('A nova admissão vale para quem está contratado ou já foi desligado.')
    }

    const ficha = (app.admission_form ?? {}) as Json
    const contrato = (app.contract_data ?? {}) as Json
    const empresaAnterior = String(ficha.selected_company_id || contrato.company_id || '')
    const registrado = (app.termination_data ?? {}) as DadosDesligamento

    // ── O desligamento ──────────────────────────────────────────────────────
    let desligamento: DadosDesligamento
    if (jaDesligado) {
      const dia = app.terminated_at ? diaSp(String(app.terminated_at)) : (registrado.aviso_fim || registrado.date || '')
      desligamento = { ...registrado, date: dia }
    } else {
      const d = body.desligamento ?? {}
      const dia = String(d.date ?? '').trim()
      const problema = conferirData(dia, 'A data do desligamento')
      if (problema) return erro(problema)
      const requester = String(d.requester ?? '')
      if (requester !== 'funcionario' && requester !== 'empresa') {
        return erro('Informe quem solicitou o desligamento.')
      }
      if (empresaAnterior && empresaAnterior === companyId) {
        return erro('A nova admissão precisa ser em outra empresa.')
      }
      desligamento = {
        date: dia,
        requester,
        // Quem estava em aviso pode já ter entregado a carta.
        letter: arquivoValido(d.letter, id) ?? (requester === 'funcionario' ? registrado.letter ?? null : null),
        aviso_previo: false,
      }
    }
    const saida = String(desligamento.date ?? '').slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(saida)) return erro('O desligamento está sem data.')
    if (dataAdmissao < saida) return erro('A nova admissão não pode ser antes do desligamento.')

    // ── Datas que não fecham ────────────────────────────────────────────────
    // O contrato encerrado não se apaga pela tela: melhor recusar agora.
    const admissaoAntiga = String(ficha.admission_date ?? '').slice(0, 10)
    if (!jaDesligado && admissaoAntiga && saida < admissaoAntiga) {
      return erro(`O desligamento não pode ser antes da admissão atual (${dataBr(admissaoAntiga)}). Confira o ano.`)
    }
    const historico = (Array.isArray(app.admission_form_history) ? app.admission_form_history : []) as FichaArquivada[]
    const ultimaTroca = historico.map(h => String(h?.arquivada_em ?? '').slice(0, 10)).sort().at(-1) ?? ''
    if (ultimaTroca && dataAdmissao < ultimaTroca) {
      return erro(`A nova admissão não pode ser antes da última troca de empresa (${dataBr(ultimaTroca)}).`)
    }
    // Lançamentos do contrato antigo que ainda valeriam no novo.
    const aumento = String(aumentos?.[0]?.raise_date ?? '').slice(0, 10)
    if (aumento && aumento >= dataAdmissao) {
      return erro(`Há um aumento de salário lançado em ${dataBr(aumento)}, que valeria no contrato novo. Remova-o na Ficha de Admissão antes.`)
    }
    const troca = String(funcoes?.[0]?.change_date ?? '').slice(0, 10)
    if (troca && troca > dataAdmissao) {
      return erro(`Há uma mudança de função lançada em ${dataBr(troca)}, depois da nova admissão. Remova-a na Ficha de Admissão antes.`)
    }
    const fimFerias = String(ferias?.[0]?.end_date ?? '').slice(0, 10)
    if (fimFerias && fimFerias >= dataAdmissao) {
      return erro(`Há férias do contrato atual até ${dataBr(fimFerias)}. Ajuste-as na aba Férias antes.`)
    }
    if (abertos?.length) {
      return erro('Há um afastamento em aberto. Informe o retorno na aba Férias antes.')
    }

    // ── Contrato que vira histórico ─────────────────────────────────────────
    // O carimbo é a data da ADMISSÃO NOVA: até a véspera, a ficha do mês é a
    // antiga (fichaDaCompetencia). O horário só mantém o carimbo único.
    const anterior: FichaArquivada & Json = {
      ...ficha,
      selected_company_id: empresaAnterior,
      arquivada_em: `${dataAdmissao}T${new Date().toISOString().slice(11)}`,
      transferida_em: dataAdmissao,
      desligada_em: saida,
      desligamento,
      // Quem já estava desligado não guarda o vínculo que tinha: o contrato
      // intermitente anexado é o que diz.
      vinculo_no_contrato: !jaDesligado ? String(app.status)
        : ((app.company_docs as Record<string, { files?: unknown[] }> | null)?.contrato_intermitente?.files?.length
          ? 'aprovado' : 'contratado'),
      contrato_anterior: {
        contract_data: app.contract_data ?? null,
        company_docs: app.company_docs ?? null,
        aso_data: app.aso_data ?? null,
      },
    }

    // ── Ficha nova: dados pessoais continuam, o que é do contrato recomeça ──
    const docs = { ...((ficha.docs ?? {}) as Json) }
    delete docs.atestado_admissional // o exame é de cada admissão
    const novaFicha = {
      ...ficha,
      docs,
      selected_company_id: companyId,
      admission_date: dataAdmissao,
      function_title: funcao,
      salary: salario.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }),
      trial_contract: '45 + 45 dias', // mesmo padrão de uma ficha nova
      // Dependem da função e da loja, e entram sozinhos na folha (cargo de
      // confiança soma 40%): no contrato novo precisam ser respondidos de novo.
      union_dues: null, transport_benefit: null, transport_company: '', transport_count: '',
      cargo_confianca: null, insalubridade_20: null, quebra_caixa_15: null, gorjeta: null, premio_caju: null,
    }

    const funcaoAnterior = String(ficha.function_title ?? '').trim()
    const mudouFuncao = !!funcaoAnterior && funcaoAnterior.toLowerCase() !== funcao.toLowerCase()
    const auth = await createSupabaseServerClient()
    const { data: { user } } = await auth.auth.getUser()
    const nomeEmpresa = empresa.apelido || empresa.razao_social || 'outra empresa'

    const { data: gravou, error: erroRpc } = await supabase.rpc('registrar_nova_admissao', {
      p_application: app.id,
      p_esperado: app.updated_at,
      p_anterior: anterior,
      p_ficha: novaFicha,
      p_contrato: { company_id: companyId, company_name: empresa.razao_social || empresa.apelido || '' },
      p_status: status,
      p_salario: aumentos?.length ? salario : null,
      p_funcao: mudouFuncao
        ? { anterior: funcaoAnterior, nova: funcao, comentario: `Nova admissão em ${nomeEmpresa}`, autor: user?.email ?? null }
        : null,
    })
    if (erroRpc) {
      console.error('[nova-admissao rpc]', erroRpc.message)
      return erro('Não foi possível salvar a nova admissão. Nada foi alterado.', 500)
    }
    if (!gravou) return erro('A ficha foi alterada agora há pouco. Recarregue a página e tente de novo.', 409)

    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[nova-admissao POST]', err)
    return erro('Erro interno.', 500)
  }
}

/**
 * PATCH — anexa um documento da rescisão ao contrato já encerrado.
 *
 * Termo de rescisão, exame demissional e carta costumam chegar depois da
 * saída, e nessa hora a aba Documentos já é a da empresa nova.
 * body: { arquivada_em, nome, arquivo: { url, name, path } }
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const denied = await semPermissao()
    if (denied) return denied

    const { id } = await params
    const body = (await req.json().catch(() => ({}))) as Json
    const arquivo = arquivoValido(body.arquivo, id)
    const nome = String(body.nome ?? '').trim().slice(0, 120)
    if (!arquivo || !nome || !body.arquivada_em) return erro('Informe o nome do documento e o arquivo.')

    const supabase = await createSupabaseServiceClient()
    const { data: app } = await supabase.from('applications')
      .select('id, updated_at, admission_form_history')
      .eq('candidate_id', id).eq('is_latest', true).maybeSingle()
    const historico = (Array.isArray(app?.admission_form_history) ? app.admission_form_history : []) as FichaArquivada[]
    const i = historico.findIndex(h => h?.arquivada_em === body.arquivada_em && !!h?.desligada_em)
    if (!app || i < 0) return erro('Contrato anterior não encontrado.', 404)

    const anterior = historico[i].contrato_anterior ?? {}
    const docs = (anterior.company_docs ?? {}) as Json
    const lista = Array.isArray(docs.__desligamento) ? docs.__desligamento : []
    const proximo = [...historico]
    proximo[i] = {
      ...historico[i],
      contrato_anterior: {
        ...anterior,
        company_docs: { ...docs, __desligamento: [...lista, { id: crypto.randomUUID(), name: nome, files: [arquivo] }] },
      },
    }

    // Só grava se ninguém mexeu na ficha desde a leitura: é a lista inteira
    // que volta para o banco.
    const { data: salvo, error } = await supabase.from('applications')
      .update({ admission_form_history: proximo, updated_at: new Date().toISOString() })
      .eq('id', app.id)
      .eq('updated_at', app.updated_at)
      .select('id')
    if (error) return erro(error.message, 500)
    if (!salvo?.length) return erro('A ficha foi alterada agora há pouco. Recarregue e tente de novo.', 409)
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[nova-admissao PATCH]', err)
    return erro('Erro interno.', 500)
  }
}
