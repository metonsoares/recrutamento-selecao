'use client'
import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { AlertCircle, FileText, Loader2, Upload, UserPlus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SelectCargo } from '@/components/admin/select-cargo'
import { abrirArquivoAssinado } from '@/lib/abrir-arquivo'
import { dataBr, hojeIso } from '@/lib/aviso-previo'
import type { AnexoDoContrato } from '@/lib/contrato-anterior'
import type { CompanyOption } from './ficha-admissao/ficha-admissao-form'

/** O que as duas portas (janela de desligar e ficha do desligado) precisam saber. */
export interface ContextoNovaAdmissao {
  companies: CompanyOption[]
  cargos: string[]
  empresaAtualId: string
  funcaoAtual: string
  salarioAtual: string
}

export interface NovaAdmissao {
  company_id: string
  date: string
  function_title: string
  salary: string
  status: 'contratado' | 'aprovado'
}

export function admissaoInicial(ctx: ContextoNovaAdmissao): NovaAdmissao {
  return {
    company_id: '', date: hojeIso(), function_title: ctx.funcaoAtual, salary: ctx.salarioAtual, status: 'contratado',
  }
}

/** Mensagem do que falta, ou null quando dá para enviar. */
export function conferirAdmissao(a: NovaAdmissao, saida: string | null): string | null {
  if (!a.company_id) return 'Escolha a empresa da nova admissão.'
  if (!a.date) return 'Informe a data da nova admissão.'
  if (saida && a.date < saida) return 'A nova admissão não pode ser antes do desligamento.'
  if (!a.function_title.trim()) return 'Informe a função na nova empresa.'
  if (!Number(a.salary.replace(/\D/g, ''))) return 'Informe o salário na nova empresa.'
  return null
}

function maskBRL(raw: string): string {
  const digits = raw.replace(/\D/g, '')
  return digits ? (Number(digits) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : ''
}

const nomeDa = (c: CompanyOption) => c.apelido || c.razao_social || 'Empresa'

export function CamposNovaAdmissao({ ctx, valor, onChange, permitirMesma = false }: {
  ctx: ContextoNovaAdmissao
  valor: NovaAdmissao
  onChange: (v: NovaAdmissao) => void
  /** Quem já saiu pode voltar para a mesma empresa; na troca direta, não. */
  permitirMesma?: boolean
}) {
  const set = <K extends keyof NovaAdmissao>(k: K, v: NovaAdmissao[K]) => onChange({ ...valor, [k]: v })
  const opcoes = ctx.companies
    .filter(c => permitirMesma || c.id !== ctx.empresaAtualId)
    .sort((a, b) => nomeDa(a).localeCompare(nomeDa(b), 'pt-BR'))

  // Lojas diferentes podem ser o mesmo empregador: aí o comum é transferir.
  const razao = (id: string) => (ctx.companies.find(c => c.id === id)?.razao_social ?? '').trim().toLowerCase()
  const mesmaRazao = !!valor.company_id && valor.company_id !== ctx.empresaAtualId
    && !!razao(valor.company_id) && razao(valor.company_id) === razao(ctx.empresaAtualId)

  const rotulo = 'text-xs font-medium text-gray-600'
  const seletor = 'h-9 w-full border border-gray-300 rounded-md px-3 text-sm bg-white'
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <label className={rotulo} htmlFor="na-empresa">Nova empresa *</label>
        <select id="na-empresa" value={valor.company_id} onChange={e => set('company_id', e.target.value)} className={seletor}>
          <option value="">Selecionar...</option>
          {opcoes.map(c => (
            <option key={c.id} value={c.id}>{nomeDa(c)}{c.id === ctx.empresaAtualId ? ' (mesma de antes)' : ''}</option>
          ))}
        </select>
        {mesmaRazao && (
          <p className="text-[11.5px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
            As duas lojas têm a mesma razão social. Nesse caso o comum é usar <strong>Transferir de empresa</strong>,
            na Ficha de Admissão, sem desligar. Confirme com a contabilidade.
          </p>
        )}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label className={rotulo} htmlFor="na-data">Data da admissão *</label>
          <Input id="na-data" type="date" value={valor.date} onChange={e => set('date', e.target.value)} />
        </div>
        <div className="space-y-1">
          <label className={rotulo} htmlFor="na-vinculo">Vínculo *</label>
          <select id="na-vinculo" value={valor.status} onChange={e => set('status', e.target.value as NovaAdmissao['status'])} className={seletor}>
            <option value="contratado">Contratado</option>
            <option value="aprovado">Intermitente</option>
          </select>
        </div>
        <div className="space-y-1">
          <label className={rotulo} htmlFor="na-funcao">Função *</label>
          <SelectCargo id="na-funcao" value={valor.function_title} cargos={ctx.cargos} onChange={v => set('function_title', v)} />
        </div>
        <div className="space-y-1">
          <label className={rotulo} htmlFor="na-salario">Salário *</label>
          <Input id="na-salario" inputMode="numeric" placeholder="R$ 0.000,00" value={valor.salary}
            onChange={e => set('salary', maskBRL(e.target.value))} />
        </div>
      </div>
      <p className="text-[11.5px] text-muted-foreground">
        Os dados pessoais são aproveitados. Documentos da empresa, dados para contrato e ASOs recomeçam em
        branco; os do contrato anterior ficam guardados na Ficha de Admissão. Depois de salvar, responda de novo na
        ficha: vale-transporte, gorjeta, prêmio Caju, mensalidade sindical e adicionais.
      </p>
    </div>
  )
}

/** Envia e devolve null quando deu certo, ou a mensagem de erro. */
export async function enviarNovaAdmissao(candidateId: string, body: unknown): Promise<string | null> {
  try {
    const res = await fetch(`/api/admin/candidatos/${candidateId}/nova-admissao`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    if (res.ok) return null
    const d = await res.json().catch(() => ({}))
    return d.error || `Não foi possível salvar (erro ${res.status}).`
  } catch {
    return 'Sem conexão. Tente de novo.'
  }
}

/** Na ficha de quem já está desligado: admitir de novo, em outra empresa ou na mesma. */
export function AdmitirNovamente({ candidateId, ctx, saida }: {
  candidateId: string
  ctx: ContextoNovaAdmissao
  /** Data do desligamento registrado (`yyyy-mm-dd`). */
  saida: string | null
}) {
  const [open, setOpen] = useState(false)
  const [valor, setValor] = useState(() => admissaoInicial(ctx))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function salvar() {
    const falta = conferirAdmissao(valor, saida)
    if (falta) { setError(falta); return }
    setSaving(true); setError('')
    const problema = await enviarNovaAdmissao(candidateId, { admissao: valor })
    if (problema) { setSaving(false); setError(problema); return }
    // Recarrega de verdade: a ficha guarda o que leu ao abrir, e uma tela
    // antiga em memória poderia regravar a empresa anterior por cima.
    window.location.assign(`/admin/candidatos/${candidateId}?tab=ficha`)
  }

  return (
    <div className="mt-6 border-t pt-5 max-w-3xl">
      <div className="rounded-2xl border bg-white p-4 sm:p-5 flex items-start gap-2.5 flex-wrap">
        <UserPlus className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
        <div className="flex-1 min-w-[220px]">
          <p className="text-sm font-bold text-gray-900">Nova admissão</p>
          <p className="text-[12px] text-muted-foreground mt-0.5">
            Admite em outra empresa e guarda o contrato e o desligamento anteriores.
          </p>
        </div>
        <Button variant="outline" size="sm" className="gap-1.5 shrink-0 border-emerald-300 text-emerald-700 hover:bg-emerald-50"
          onClick={() => { setValor(admissaoInicial(ctx)); setError(''); setOpen(true) }}>
          <UserPlus className="w-3.5 h-3.5" />Admitir em outra empresa
        </Button>
      </div>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[90dvh] flex flex-col">
            <div className="flex items-center justify-between px-5 py-4 border-b">
              <div className="flex items-center gap-2">
                <UserPlus className="w-5 h-5 text-emerald-600" />
                <h2 className="text-base font-semibold text-gray-900">Admitir em outra empresa</h2>
              </div>
              <button onClick={() => setOpen(false)} aria-label="Fechar" className="p-1 rounded-lg hover:bg-gray-100 text-gray-400"><X className="w-4 h-4" /></button>
            </div>
            <div className="px-5 py-4 space-y-3 overflow-y-auto">
              {saida && <p className="text-[12.5px] text-gray-700">Desligamento registrado em <strong>{dataBr(saida)}</strong>.</p>}
              <CamposNovaAdmissao ctx={ctx} valor={valor} onChange={v => { setValor(v); setError('') }} permitirMesma />
              <p className="text-[11.5px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
                Se a pessoa usava o Portal BDT, o acesso foi bloqueado no desligamento. Reative no cadastro de
                colaboradores do Portal.
              </p>
              {error && <p className="text-xs text-red-600 flex items-center gap-1.5"><AlertCircle className="w-3.5 h-3.5 shrink-0" />{error}</p>}
            </div>
            <div className="flex justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-2xl">
              <Button variant="outline" onClick={() => setOpen(false)} disabled={saving}>Cancelar</Button>
              <Button onClick={salvar} disabled={saving} className="gap-1.5">
                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />}Salvar admissão
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** Dados do desligamento e anexos do contrato encerrado, dentro da ficha arquivada. */
export function ContratoEncerrado({ candidateId, arquivadaEm, resumo, arquivos, podeAnexar }: {
  candidateId: string
  arquivadaEm: string
  resumo: [string, string][]
  arquivos: AnexoDoContrato[]
  podeAnexar: boolean
}) {
  const router = useRouter()
  const ref = useRef<HTMLInputElement>(null)
  const [nome, setNome] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [error, setError] = useState('')
  const grupos = [...new Set(arquivos.map(a => a.grupo))]

  async function anexar(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    if (f.size > 4 * 1024 * 1024) { setError('Arquivo excede 4 MB'); return }
    if (!['application/pdf', 'image/jpeg', 'image/png'].includes(f.type)) { setError('Use PDF, JPG ou PNG'); return }
    setError(''); setEnviando(true)
    try {
      const fd = new FormData(); fd.append('file', f); fd.append('docKey', 'desligamento')
      const up = await fetch(`/api/admin/candidatos/${candidateId}/admission-docs`, { method: 'POST', body: fd })
      const d = await up.json().catch(() => ({}))
      if (!up.ok) throw new Error(d.error || 'Erro no envio do arquivo.')
      const res = await fetch(`/api/admin/candidatos/${candidateId}/nova-admissao`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          arquivada_em: arquivadaEm,
          nome: nome.trim() || f.name,
          arquivo: { url: d.url, name: f.name, path: d.path },
        }),
      })
      const r = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(r.error || 'Erro ao salvar.')
      setNome('')
      router.refresh()
    } catch (err) {
      setError((err as Error).message)
    } finally { setEnviando(false) }
  }

  return (
    <div className="rounded-xl border bg-white p-4 mb-3 space-y-4">
      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-sm">
        {resumo.map(([k, v]) => (
          <div key={k}>
            <dt className="text-[11px] text-muted-foreground">{k}</dt>
            <dd className="font-medium text-gray-900">{v}</dd>
          </div>
        ))}
      </dl>

      <div className="border-t pt-3 space-y-3">
        <p className="text-sm font-semibold text-gray-900">Documentos deste contrato</p>
        {arquivos.length === 0 && <p className="text-[12px] text-muted-foreground">Nenhum documento anexado.</p>}
        {grupos.map(g => (
          <div key={g}>
            <p className="text-[11px] font-semibold text-gray-500 mb-1">{g}</p>
            <ul className="space-y-1">
              {arquivos.filter(a => a.grupo === g).map(a => (
                <li key={a.arquivo.path || a.arquivo.url} className="flex items-center gap-1.5 text-[12.5px] min-w-0">
                  <FileText className="w-3.5 h-3.5 text-red-500 shrink-0" />
                  <a href={a.arquivo.url} target="_blank" rel="noreferrer"
                    onClick={async e => { const erro = await abrirArquivoAssinado(e, a.arquivo); if (erro) setError(erro) }}
                    className="text-emerald-700 hover:underline truncate">{a.rotulo} — {a.arquivo.name}</a>
                </li>
              ))}
            </ul>
          </div>
        ))}

        {podeAnexar && (
          <div className="flex flex-col sm:flex-row gap-2 pt-1">
            <Input value={nome} onChange={e => setNome(e.target.value)} maxLength={120}
              placeholder="Nome do documento (ex.: Termo de rescisão)" aria-label="Nome do documento" className="sm:flex-1" />
            <Button variant="outline" disabled={enviando} onClick={() => ref.current?.click()} className="gap-1.5 shrink-0">
              {enviando ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}Anexar documento
            </Button>
            <input ref={ref} type="file" accept="application/pdf,image/jpeg,image/png" className="hidden" onChange={anexar} />
          </div>
        )}
        {error && <p className="text-xs text-red-600 flex items-center gap-1.5"><AlertCircle className="w-3.5 h-3.5 shrink-0" />{error}</p>}
      </div>
    </div>
  )
}
