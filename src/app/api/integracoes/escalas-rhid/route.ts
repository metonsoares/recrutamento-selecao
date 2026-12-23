import { timingSafeEqual } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { abrirSessaoRhid, cpfNormalizado, ErroRhid, jornadasPorDia, listarPessoas, rhidLeitura } from '@/lib/rhid'
import { FIM_DA_MADRUGADA_MIN, juntarJornadas, moverMadrugada, type JornadaDia } from '@/lib/rhid-jornada'
import { hojeIso, somarDias } from '@/lib/aviso-previo'
import { janelasMensais } from '@/lib/mcp-rh/ponto'

// Até 25 pessoas por chamada, duas leituras no RHiD cada.
export const maxDuration = 120

/**
 * Ponte de LEITURA para o app BDT Escalas (Portal BDT).
 *
 * Quem chama: a Edge Function `esc-rhid-sync` do Portal, servidor a servidor,
 * com o mesmo `IMPORT_TOKEN` das outras pontes Portal ↔ Recrutamento.
 * Fica fora de /api/admin porque não há sessão de usuário (o proxy só protege
 * /api/admin/**): a autenticação é o token, conferido em tempo constante.
 *
 * O que faz: para cada funcionário (id do candidato), casa com o RHiD pelo CPF
 * e devolve o saldo do banco de horas na data pedida (D-1) e a escala prevista
 * de cada dia do período. NADA é gravado no RHiD.
 *
 * O que NÃO devolve: CPF, nome, PIS, e-mail ou qualquer dado pessoal além do
 * id do RHiD. Falha de leitura vira `ok: false` — nunca saldo zero.
 *
 * Body: { candidate_ids: string[] (máx. 25), inicio: 'YYYY-MM-DD', fim: 'YYYY-MM-DD' (máx. 31 dias),
 *         data_saldo: 'YYYY-MM-DD' }
 *
 * Com `acao: 'batidas'` devolve só as marcações de dias já encerrados (máx. 7
 * dias), para comparar com a escala publicada. Também SOMENTE LEITURA.
 *   Body: { acao: 'batidas', candidate_ids, inicio, fim }
 *   Resultado por pessoa: { candidate_id, encontrado, motivo?,
 *     dias: [{ data, ok, batidas: [minutos desde 0h], justificado_dia, sem_almoco }] }
 * O TIPO da justificativa não sai daqui: atestado e afastamento são dado de
 * saúde. Dia que não pôde ser lido vem com `ok: false`, nunca como sem batida.
 */

const LIMITE_PESSOAS = 25
const DATA = /^\d{4}-\d{2}-\d{2}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Campos que nunca saem daqui, mesmo que o RHiD os mande dentro da escala.
const CAMPOS_PESSOAIS = /cpf|pis|nome|name|email|rg|nascimento|birth|telefone|phone/i

function tokenValido(recebido: string | null): boolean {
  const esperado = process.env.IMPORT_TOKEN ?? ''
  if (!esperado || !recebido) return false
  const a = Buffer.from(recebido)
  const b = Buffer.from(esperado)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Remove dados pessoais de qualquer profundidade do JSON do RHiD. */
function semDadosPessoais(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(semDadosPessoais)
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (!CAMPOS_PESSOAIS.test(k)) out[k] = semDadosPessoais(x)
    }
    return out
  }
  return v
}

type Json = Record<string, unknown>

export async function POST(req: NextRequest) {
  if (!process.env.IMPORT_TOKEN) {
    return NextResponse.json({ error: 'IMPORT_TOKEN ausente no ambiente.' }, { status: 503 })
  }
  if (!tokenValido(req.headers.get('x-import-token'))) {
    return NextResponse.json({ error: 'Não autorizado.' }, { status: 401 })
  }

  const body = (await req.json().catch(() => ({}))) as Json
  const ids = (Array.isArray(body.candidate_ids) ? body.candidate_ids : [])
    .map(String).filter(x => UUID.test(x))
  const inicio = String(body.inicio ?? '')
  const fim = String(body.fim ?? '')
  const soBatidas = body.acao === 'batidas'
  const dataSaldo = String(body.data_saldo ?? '')
  if (ids.length === 0 || ids.length > LIMITE_PESSOAS) {
    return NextResponse.json({ error: `Envie de 1 a ${LIMITE_PESSOAS} funcionários.` }, { status: 400 })
  }
  if (!DATA.test(inicio) || !DATA.test(fim) || (!soBatidas && !DATA.test(dataSaldo)) || fim < inicio) {
    return NextResponse.json({ error: 'Datas inválidas.' }, { status: 400 })
  }
  // De madrugada, ontem ainda não encerrou: a saída pode não ter sido registrada.
  const horaSp = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', hour: 'numeric', hourCycle: 'h23' }).format(new Date()))
  const abertoDesde = horaSp * 60 < FIM_DA_MADRUGADA_MIN ? somarDias(hojeIso(), -1) : hojeIso()
  if (soBatidas && (fim >= abertoDesde || somarDias(inicio, 6) < fim)) {
    return NextResponse.json({ error: 'Período inválido: até 7 dias, todos já encerrados.' }, { status: 400 })
  }
  const janelas = janelasMensais(inicio, fim)
  if ((new Date(`${fim}T12:00:00Z`).getTime() - new Date(`${inicio}T12:00:00Z`).getTime()) / 864e5 > 31) {
    return NextResponse.json({ error: 'Período máximo de 31 dias.' }, { status: 400 })
  }

  try {
    // CPF do cadastro (formulário de admissão tem prioridade), só para casar.
    const db = await createSupabaseServiceClient()
    const { data: apps, error } = await db
      .from('applications')
      .select('admission_form, candidate:candidates!applications_candidate_id_fkey(id, cpf, deleted_at)')
      .eq('is_latest', true)
      .in('candidate_id', ids)
    if (error) throw new Error(error.message)
    const cpfPorCandidato = new Map<string, string>()
    for (const a of apps ?? []) {
      const c = (Array.isArray(a.candidate) ? a.candidate[0] : a.candidate) as
        { id: string; cpf: string | null; deleted_at: string | null } | null
      if (!c || c.deleted_at) continue
      const cpf = cpfNormalizado(((a.admission_form ?? {}) as Json).cpf_value ?? c.cpf)
      if (cpf.length === 11 && Number(cpf) > 0) cpfPorCandidato.set(c.id, cpf)
    }

    const sessao = await abrirSessaoRhid()
    const pessoas = await listarPessoas(sessao)

    if (soBatidas) {
      // O mesmo CPF pode ter mais de um cadastro (recontratação): lê todos, para
      // o cadastro parado não virar falta.
      const idsPorCpf = new Map<string, number[]>()
      for (const p of pessoas) idsPorCpf.set(p.cpf, [...(idsPorCpf.get(p.cpf) ?? []), p.id])
      const rhidIds = (id: string) => idsPorCpf.get(cpfPorCandidato.get(id) ?? '') ?? []
      const todos = [...new Set(ids.flatMap(rhidIds))]
      // Um dia a mais: a saída depois da meia-noite fica registrada no dia seguinte.
      const ate = somarDias(fim, 1)
      const jornadas = todos.length
        ? await jornadasPorDia(sessao, todos, inicio.replace(/-/g, ''), ate.replace(/-/g, ''))
        : new Map<number, JornadaDia[]>()
      const dias: string[] = []
      for (let d = inicio; d <= ate; d = somarDias(d, 1)) dias.push(d)

      const resultados = ids.map(id => {
        if (!cpfPorCandidato.has(id)) return { candidate_id: id, encontrado: false, motivo: 'sem_cpf' }
        const meus = rhidIds(id)
        if (meus.length === 0) return { candidate_id: id, encontrado: false, motivo: 'nao_encontrado' }
        const partes = meus.map(x => jornadas.get(x) ?? [])
        return { candidate_id: id, encontrado: true, dias: moverMadrugada(dias.map(d => juntarJornadas(d, partes))) }
      })
      return NextResponse.json({ gerado_em: new Date().toISOString(), inicio, fim, resultados })
    }

    const idPorCpf = new Map<string, number>()
    for (const p of pessoas) if (!idPorCpf.has(p.cpf)) idPorCpf.set(p.cpf, p.id)

    const resultados: Json[] = []
    for (const candidateId of ids) {
      const cpf = cpfPorCandidato.get(candidateId)
      if (!cpf) { resultados.push({ candidate_id: candidateId, encontrado: false, motivo: 'sem_cpf' }); continue }
      const idRhid = idPorCpf.get(cpf)
      if (idRhid == null) { resultados.push({ candidate_id: candidateId, encontrado: false, motivo: 'nao_encontrado' }); continue }

      // Saldo do banco de horas na data pedida. Erro ≠ zero ≠ "sem banco".
      let saldo: Json
      try {
        const r = await rhidLeitura(sessao, 'GET', 'customerdb/person.svc/person_banco_horas', {
          params: { date: dataSaldo.replace(/-/g, ''), people: String(idRhid) },
        })
        const lista = (Array.isArray(r) ? r : Array.isArray((r as Json)?.data) ? (r as Json).data : []) as Json[]
        const p = lista.find(x => Number(x.idPerson ?? x.id) === idRhid) ?? lista[0]
        saldo = { ok: true, data: dataSaldo, configurado: !!p && p.saldoBancoHoras != null,
                  minutos: p && p.saldoBancoHoras != null ? Number(p.saldoBancoHoras) : null }
      } catch (e) {
        saldo = { ok: false, data: dataSaldo, erro: e instanceof Error ? e.message.slice(0, 200) : 'falha' }
      }

      // Escala prevista de cada dia (como o RHiD exibe), sem dados pessoais.
      let escala: Json
      try {
        const blocos: unknown[] = []
        for (const j of janelas) {
          blocos.push(await rhidLeitura(sessao, 'GET', 'customerdb/person.svc/person_day_shift', {
            params: { ini: j.ini, fim: j.fim, people: `-1,${idRhid}` },
          }))
        }
        escala = { ok: true, blocos: semDadosPessoais(blocos) }
      } catch (e) {
        escala = { ok: false, erro: e instanceof Error ? e.message.slice(0, 200) : 'falha' }
      }

      resultados.push({ candidate_id: candidateId, encontrado: true, rhid_person_id: idRhid, saldo, escala })
    }

    return NextResponse.json({ gerado_em: new Date().toISOString(), inicio, fim, resultados })
  } catch (e) {
    const status = e instanceof ErroRhid ? e.status : 500
    console.error('[escalas-rhid]', e instanceof Error ? e.message : e)
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Falha ao ler o RHiD.' }, { status })
  }
}
