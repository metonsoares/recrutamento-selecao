import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServiceClient } from '@/lib/supabase-server'
import { getEffectiveRole } from '@/lib/portal-perfil'
import { getGrantedPerms } from '@/lib/permissions-server'
import { salarioVigente, agruparAumentos } from '@/lib/salario-vigente'
import { hojeIso, dataBr } from '@/lib/aviso-previo'
import { formatName } from '@/lib/helpers'
import {
  CAMPOS_RELATORIO, ehCampo,
  type CampoRelatorio, type EmpresaRelatorio, type FuncionarioRelatorio,
} from '@/lib/relatorio-contratados'

export const dynamic = 'force-dynamic'

type Ficha = Record<string, unknown>
type Banco = { bank_code?: string; bank_name?: string; agency?: string; account?: string; pix_type?: string; pix_key?: string }

const txt = (v: unknown) => String(v ?? '').trim()

function cpfFormatado(v: unknown): string {
  const d = txt(v).replace(/\D/g, '')
  return d.length === 11 ? d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4') : txt(v)
}

function endereco(f: Ficha): string {
  const rua = [txt(f.address_street), txt(f.address_number)].filter(Boolean).join(', ')
  const partes = [rua, txt(f.address_complement), txt(f.address_bairro), txt(f.address_city)].filter(Boolean)
  const cep = txt(f.address_cep)
  return partes.join(' – ') + (cep ? ` – CEP ${cep}` : '')
}

function dadosBancarios(b: Banco | null): string {
  if (!b) return ''
  const banco = [txt(b.bank_code), txt(b.bank_name)].filter(Boolean).join(' ')
  const linhas = [
    banco,
    txt(b.agency) ? `Ag. ${txt(b.agency)}` : '',
    txt(b.account) ? `Conta ${txt(b.account)}` : '',
    txt(b.pix_key) ? `PIX${txt(b.pix_type) ? ` (${txt(b.pix_type)})` : ''}: ${txt(b.pix_key)}` : '',
  ].filter(Boolean)
  return linhas.join(' · ')
}

/**
 * POST /api/admin/relatorio-contratados
 * Corpo: { empresa: string | 'todas', campos: CampoRelatorio[] }
 *
 * Devolve os contratados agrupados por empresa, só com os campos pedidos.
 * Quem pede sem a permissão de um campo sensível recebe 403 — a janela nem
 * mostra o checkbox, então isso só acontece chamando a rota na mão.
 */
export async function POST(req: NextRequest) {
  const { user, role } = await getEffectiveRole()
  if (!user) return NextResponse.json({ error: 'Não autorizado.' }, { status: 401 })
  const perms = await getGrantedPerms(role)
  if (!perms.has('colaboradores.ver')) {
    return NextResponse.json({ error: 'Sem permissão para esta ação.' }, { status: 403 })
  }

  const body = await req.json().catch(() => ({})) as { empresa?: string; campos?: unknown[] }
  const campos = (Array.isArray(body.campos) ? body.campos : []).filter(ehCampo)
  const negado = CAMPOS_RELATORIO.find(c => campos.includes(c.key) && c.perm && !perms.has(c.perm))
  if (negado) {
    return NextResponse.json({ error: `Sem permissão para incluir "${negado.rotulo}".` }, { status: 403 })
  }
  const quer = (k: CampoRelatorio) => campos.includes(k)
  const empresaPedida = txt(body.empresa) && body.empresa !== 'todas' ? txt(body.empresa) : null

  try {
    const supabase = await createSupabaseServiceClient()
    const [{ data: apps }, { data: empresas }] = await Promise.all([
      supabase.from('applications')
        .select('candidate_id, admission_form, bank_data, jobs(title)')
        .eq('status', 'contratado').eq('is_latest', true),
      supabase.from('companies').select('id, apelido, razao_social, cnpj'),
    ])

    const lista = (apps ?? []).filter(a => {
      const id = txt((a.admission_form as Ficha | null)?.selected_company_id)
      return empresaPedida ? id === empresaPedida : true
    })
    const ids = lista.map(a => a.candidate_id as string).filter(Boolean)
    if (!ids.length) return NextResponse.json({ empresas: [] })

    const [{ data: cands }, { data: aumentos }, { data: advertencias }] = await Promise.all([
      supabase.from('candidates').select('id, full_name, phone, email, cpf, deleted_at').in('id', ids),
      quer('salario')
        ? supabase.from('salary_raises').select('candidate_id, raise_date, new_value').in('candidate_id', ids)
        : Promise.resolve({ data: [] as { candidate_id: string; raise_date: string; new_value: number }[] }),
      quer('advertencias')
        ? supabase.from('warnings').select('candidate_id').in('candidate_id', ids)
        : Promise.resolve({ data: [] as { candidate_id: string }[] }),
    ])

    const candPorId = new Map((cands ?? []).map(c => [c.id as string, c]))
    const aumentosPorCand = agruparAumentos(aumentos)
    const advPorCand = new Map<string, number>()
    for (const w of advertencias ?? []) advPorCand.set(w.candidate_id, (advPorCand.get(w.candidate_id) ?? 0) + 1)
    const hoje = hojeIso()

    const porEmpresa = new Map<string, FuncionarioRelatorio[]>()
    for (const a of lista) {
      const c = candPorId.get(a.candidate_id as string)
      if (!c || c.deleted_at) continue
      const f = (a.admission_form ?? {}) as Ficha
      const job = Array.isArray(a.jobs) ? a.jobs[0] : a.jobs
      const linha: FuncionarioRelatorio = { nome: formatName(c.full_name as string) }
      if (quer('cargo')) linha.cargo = txt(f.function_title) || txt((job as { title?: string } | null)?.title)
      if (quer('telefone')) linha.telefone = txt(c.phone)
      if (quer('cpf')) linha.cpf = cpfFormatado(txt(f.cpf_value) || c.cpf)
      if (quer('endereco')) linha.endereco = endereco(f)
      if (quer('email')) linha.email = txt(c.email)
      if (quer('admissao')) linha.admissao = /^\d{4}-\d{2}-\d{2}/.test(txt(f.admission_date)) ? dataBr(txt(f.admission_date)) : txt(f.admission_date)
      if (quer('salario')) linha.salario = salarioVigente(txt(f.salary) || null, aumentosPorCand.get(c.id as string), hoje) ?? ''
      if (quer('advertencias')) linha.advertencias = String(advPorCand.get(c.id as string) ?? 0)
      if (quer('banco')) linha.banco = dadosBancarios(a.bank_data as Banco | null)

      const empId = txt(f.selected_company_id) || 'sem-empresa'
      const grupo = porEmpresa.get(empId) ?? []
      grupo.push(linha)
      porEmpresa.set(empId, grupo)
    }

    const empPorId = new Map((empresas ?? []).map(e => [e.id as string, e]))
    const resultado: EmpresaRelatorio[] = [...porEmpresa.entries()].map(([id, funcionarios]) => {
      const e = empPorId.get(id)
      return {
        id,
        nome: txt(e?.razao_social) || txt(e?.apelido) || 'Sem empresa definida',
        apelido: txt(e?.apelido) || null,
        cnpj: txt(e?.cnpj) || null,
        funcionarios: funcionarios.sort((x, y) => x.nome.localeCompare(y.nome, 'pt-BR')),
      }
    }).sort((x, y) => x.nome.localeCompare(y.nome, 'pt-BR'))

    return NextResponse.json({ empresas: resultado })
  } catch (err) {
    console.error('[relatorio-contratados]', err)
    return NextResponse.json({ error: 'Erro ao montar o relatório.' }, { status: 500 })
  }
}
