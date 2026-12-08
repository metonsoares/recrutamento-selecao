import { NextRequest, NextResponse } from 'next/server'
import { requireAnyRoleApi } from '@/lib/auth-guard'
import {
  abrirSessaoRhid, listarPessoas, faltasPorDia, periodoDaCompetencia,
  cpfNormalizado, ErroRhid,
} from '@/lib/rhid'
import { hojeIso, somarDias } from '@/lib/aviso-previo'

// Mês inteiro de ~165 pessoas leva ~20s no RHiD; os lotes vão em série.
export const maxDuration = 120

interface Pedido { candidate_id: string; cpf?: string | null }

type Motivo = 'sem_cpf' | 'nao_encontrado'

/**
 * POST — faltas do mês segundo o RHiD (Control iD), para comparar com as
 * faltas lançadas no app (pedido do dono em 08/12/2026). SOMENTE LEITURA:
 * nada é gravado no RHiD nem aqui.
 *
 * Body: { competencia: 'yyyy-mm-01', colaboradores: [{candidate_id, cpf}] }
 * Resposta: { faltas: {candidate_id: ['yyyy-mm-dd', …]}, pendentes: {candidate_id: motivo}, periodo }
 */
export async function POST(req: NextRequest) {
  try {
    const denied = await requireAnyRoleApi(['master', 'gestor_rh'])
    if (denied) return denied

    const body = await req.json().catch(() => ({}))
    const competencia = String(body.competencia ?? '')
    if (!/^\d{4}-\d{2}-01$/.test(competencia)) {
      return NextResponse.json({ error: 'Competência inválida.' }, { status: 400 })
    }

    const { ini } = periodoDaCompetencia(competencia)
    let { fim } = periodoDaCompetencia(competencia)
    // Mês em andamento: só até ONTEM — hoje ainda não acabou e o RHiD marcaria
    // como falta quem ainda nem bateu o ponto.
    const ontem = somarDias(hojeIso(), -1).replace(/-/g, '')
    if (ontem < ini) {
      return NextResponse.json({ ok: true, periodo: { ini, fim: null }, faltas: {}, pendentes: {} })
    }
    if (ontem < fim) fim = ontem

    const pedidos = (Array.isArray(body.colaboradores) ? body.colaboradores : []) as Pedido[]
    const pendentes: Record<string, Motivo> = {}
    const comCpf: { candidate_id: string; cpf: string }[] = []
    for (const p of pedidos) {
      if (!p?.candidate_id) continue
      const cpf = cpfNormalizado(p.cpf)
      if (cpf.length !== 11 || Number(cpf) === 0) pendentes[p.candidate_id] = 'sem_cpf'
      else comCpf.push({ candidate_id: p.candidate_id, cpf })
    }

    const sessao = await abrirSessaoRhid()
    const pessoas = await listarPessoas(sessao)

    // CPF é a chave: o RHiD não conhece o id do nosso app.
    const idPorCpf = new Map<string, number>()
    for (const p of pessoas) if (!idPorCpf.has(p.cpf)) idPorCpf.set(p.cpf, p.id)

    const casados: { candidate_id: string; rhidId: number }[] = []
    for (const p of comCpf) {
      const rhidId = idPorCpf.get(p.cpf)
      if (rhidId == null) pendentes[p.candidate_id] = 'nao_encontrado'
      else casados.push({ candidate_id: p.candidate_id, rhidId })
    }

    const porId = casados.length
      ? await faltasPorDia(sessao, Array.from(new Set(casados.map(c => c.rhidId))), ini, fim)
      : new Map<number, string[]>()

    const faltas: Record<string, string[]> = {}
    for (const c of casados) faltas[c.candidate_id] = porId.get(c.rhidId) ?? []

    return NextResponse.json({ ok: true, periodo: { ini, fim }, faltas, pendentes })
  } catch (err) {
    if (err instanceof ErroRhid) {
      return NextResponse.json({ error: err.message }, { status: err.status })
    }
    if ((err as Error)?.name === 'AbortError') {
      return NextResponse.json({ error: 'O RHiD demorou demais para responder. Tente de novo.' }, { status: 504 })
    }
    console.error('[faltas rhid POST]', err)
    return NextResponse.json({ error: 'Erro interno.' }, { status: 500 })
  }
}
