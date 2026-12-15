'use client'
import { useState, useRef, useMemo } from 'react'
import {
  FolderArchive, Plus, Trash2, Loader2, X, Upload, FileText, FileDown,
  CheckCircle2, AlertCircle, Download, Search, Building2, ChevronDown, Clock, ShieldAlert, Pencil, ExternalLink, Link2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { formatDate, contemBusca } from '@/lib/helpers'
import { abrirArquivoAssinado } from '@/lib/abrir-arquivo'
import { VerArquivo } from '@/components/ver-arquivo'
import { CATEGORIA_CND, CNDS_PADRAO, chaveDaCnd } from '@/lib/cnd-padrao'

interface CompanyFile {
  id: string
  name: string
  category: string | null
  empresa: string | null
  expires_at: string | null
  no_expiry: boolean
  file_url: string | null
  file_name: string | null
  file_path: string | null
  created_at: string
}

interface Props {
  files: CompanyFile[]
  companyOptions: string[]
  /** Site de emissão de cada CND padrão, já com as trocas do master. */
  cndLinks: Record<string, string>
  podeEditarLinks: boolean
}

const TIPOS = ['Fiscais', CATEGORIA_CND, 'Laudos', 'Outros']

// Validade → { label, tone }
function validityInfo(f: CompanyFile): { label: string; tone: 'ok' | 'warn' | 'danger' | 'none' } {
  if (f.no_expiry) return { label: 'Não expira', tone: 'none' }
  if (!f.expires_at) return { label: '—', tone: 'none' }
  const exp = new Date(f.expires_at + 'T00:00:00')
  const now = new Date(); now.setHours(0, 0, 0, 0)
  const days = Math.round((exp.getTime() - now.getTime()) / 86400000)
  if (days < 0) return { label: `Vencido em ${formatDate(f.expires_at)}`, tone: 'danger' }
  if (days <= 30) return { label: `Vence ${formatDate(f.expires_at)}`, tone: 'warn' }
  return { label: `Válido até ${formatDate(f.expires_at)}`, tone: 'ok' }
}

export function DocumentosEmpresaManager({ files: initial, companyOptions, cndLinks, podeEditarLinks }: Props) {
  const [files, setFiles] = useState<CompanyFile[]>(initial)
  const [search, setSearch] = useState('')
  const [empresaFilter, setEmpresaFilter] = useState('all')
  const [tipoFilter, setTipoFilter] = useState('all')
  const [modalOpen, setModalOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [existingFileName, setExistingFileName] = useState<string | null>(null)
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; name: string } | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())  // vazio = tudo recolhido

  // form
  const [name, setName] = useState('')
  const [empresa, setEmpresa] = useState('')
  const [category, setCategory] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  const [noExpiry, setNoExpiry] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  // Links de emissão das CNDs (só o master edita)
  const [links, setLinks] = useState(cndLinks)
  const [editandoLinks, setEditandoLinks] = useState<Record<string, string> | null>(null)
  const [salvandoLinks, setSalvandoLinks] = useState(false)
  const [erroLinks, setErroLinks] = useState('')

  function showToast(type: 'ok' | 'err', msg: string) { setToast({ type, msg }); setTimeout(() => setToast(null), 4000) }

  function openModal() { setEditingId(null); setExistingFileName(null); setName(''); setEmpresa(''); setCategory(''); setExpiresAt(''); setNoExpiry(false); setFile(null); setError(''); setModalOpen(true) }

  /** Anexar uma CND padrão que falta: modal já com empresa, nome e tipo. */
  function anexarCnd(emp: string, nome: string) {
    openModal(); setEmpresa(emp); setName(nome); setCategory(CATEGORIA_CND)
  }

  async function salvarLinks() {
    if (!editandoLinks) return
    setErroLinks(''); setSalvandoLinks(true)
    try {
      const res = await fetch('/api/admin/documentos-empresa/cnd-links', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ links: editandoLinks }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || 'Não foi possível salvar os links.')
      const novos = { ...links }
      for (const c of CNDS_PADRAO) novos[c.chave] = (editandoLinks[c.chave] ?? '').trim() || c.urlPadrao
      setLinks(novos); setEditandoLinks(null)
      showToast('ok', 'Links das CNDs salvos.')
    } catch (e) {
      setErroLinks((e as Error).message)
    } finally { setSalvandoLinks(false) }
  }

  function openEdit(f: CompanyFile) {
    setEditingId(f.id); setExistingFileName(f.file_name || null)
    setName(f.name || ''); setEmpresa(f.empresa || ''); setCategory(f.category || '')
    setExpiresAt(f.expires_at || ''); setNoExpiry(f.no_expiry); setFile(null); setError(''); setModalOpen(true)
  }

  function toggleGroup(key: string) {
    setExpanded(prev => { const n = new Set(prev); if (n.has(key)) n.delete(key); else n.add(key); return n })
  }

  async function handleSave() {
    setError('')
    if (!empresa) { setError('Selecione a empresa.'); return }
    if (!name.trim()) { setError('Informe o nome do documento.'); return }
    if (!noExpiry && !expiresAt) { setError('Informe a validade ou marque "Não expira".'); return }
    if (!editingId && !file) { setError('Anexe um arquivo.'); return }
    if (file && file.size > 10 * 1024 * 1024) { setError('Arquivo excede 10 MB.'); return }
    setSaving(true)
    const fd = new FormData()
    if (file) fd.append('file', file)
    fd.append('name', name); fd.append('category', category); fd.append('empresa', empresa)
    fd.append('no_expiry', String(noExpiry)); fd.append('expires_at', expiresAt)
    try {
      const res = await fetch(editingId ? `/api/admin/company-files/${editingId}` : '/api/admin/company-files',
        { method: editingId ? 'PUT' : 'POST', body: fd })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error)
      if (editingId) {
        setFiles(prev => prev.map(f => f.id === editingId ? data.file : f))
        showToast('ok', 'Documento atualizado.')
      } else {
        setFiles(prev => [data.file, ...prev])
        showToast('ok', 'Documento adicionado.')
      }
      setModalOpen(false)
    } catch (e) {
      setError((e as Error).message || 'Erro ao salvar.')
    } finally { setSaving(false) }
  }

  async function handleDelete(id: string) {
    setDeletingId(id)
    const res = await fetch(`/api/admin/company-files/${id}`, { method: 'DELETE' })
    const data = await res.json()
    setDeletingId(null)
    if (!res.ok) { showToast('err', data.error || 'Erro ao remover.'); return }
    setFiles(prev => prev.filter(f => f.id !== id))
    setConfirmDelete(null)
    showToast('ok', 'Documento removido.')
  }

  /**
   * CNDs padrão sem documento nesta empresa. Com busca digitada, só as que
   * combinam com a busca (pelo nome ou pela empresa).
   */
  function cndsFaltando(emp: string) {
    const tem = new Set(files.filter(f => f.empresa === emp && f.category === CATEGORIA_CND).map(f => chaveDaCnd(f.name)))
    return CNDS_PADRAO.filter(c => !tem.has(c.chave))
      .filter(c => !search.trim() || contemBusca(`${c.nome} ${CATEGORIA_CND} ${emp}`, search))
  }

  // Filtra
  const filtered = useMemo(() => files
    .filter(f => empresaFilter === 'all' || f.empresa === empresaFilter)
    .filter(f => tipoFilter === 'all' || f.category === tipoFilter)
    .filter(f =>
      !search.trim() ||
      contemBusca(f.name, search) ||
      contemBusca(f.category || '', search) ||
      contemBusca(f.empresa || '', search)
    ), [files, empresaFilter, tipoFilter, search])

  // Agrupa por empresa → por tipo
  const grouped = useMemo(() => {
    const byCompany: Record<string, Record<string, CompanyFile[]>> = {}
    for (const f of filtered) {
      const emp = f.empresa || 'Sem empresa'
      const tipo = f.category || 'Sem tipo'
      byCompany[emp] = byCompany[emp] || {}
      byCompany[emp][tipo] = byCompany[emp][tipo] || []
      byCompany[emp][tipo].push(f)
    }
    // As 7 CNDs são padrão de toda empresa: o grupo existe mesmo sem arquivo
    // nenhum (e empresa sem documento também aparece), para a falta ficar à vista.
    if (tipoFilter === 'all' || tipoFilter === CATEGORIA_CND) {
      for (const emp of companyOptions) {
        if (empresaFilter !== 'all' && emp !== empresaFilter) continue
        if (cndsFaltando(emp).length === 0) continue
        byCompany[emp] = byCompany[emp] || {}
        byCompany[emp][CATEGORIA_CND] = byCompany[emp][CATEGORIA_CND] || []
      }
    }
    return byCompany
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered, companyOptions, empresaFilter, tipoFilter, search, files])

  const companyNames = Object.keys(grouped).sort((a, b) => a.localeCompare(b, 'pt-BR'))

  const toneClass = {
    ok: 'bg-emerald-100 text-emerald-700',
    warn: 'bg-amber-100 text-amber-700',
    danger: 'bg-red-100 text-red-700',
    none: 'bg-gray-100 text-gray-500',
  }

  return (
    <div className="p-4 sm:p-6 max-w-4xl mx-auto space-y-5">
      {toast && (
        <div className={`fixed bottom-5 right-5 z-50 flex items-center gap-2 px-4 py-3 rounded-xl shadow-lg text-sm font-medium ${toast.type === 'ok' ? 'bg-emerald-600 text-white' : 'bg-red-600 text-white'}`}>
          {toast.type === 'ok' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          {toast.msg}
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <FolderArchive className="w-6 h-6 text-[#333]" />
          <div>
            <h1 className="text-xl font-bold text-gray-900">Documentos da Empresa</h1>
            <p className="text-sm text-muted-foreground mt-0.5">{files.length} documento{files.length !== 1 ? 's' : ''}</p>
          </div>
        </div>
        <div className="flex flex-wrap justify-end gap-2 shrink-0">
          {podeEditarLinks && (
            <Button variant="outline" onClick={() => { setErroLinks(''); setEditandoLinks({ ...links }) }} className="gap-1.5"
              title="Trocar o site que cada botão Solicitar atualização abre">
              <Link2 className="w-4 h-4" />Links das CNDs
            </Button>
          )}
          <Button onClick={openModal} className="gap-1.5">
            <Plus className="w-4 h-4" />Adicionar documento
          </Button>
        </div>
      </div>

      {/* Filtros */}
      <div className="flex flex-wrap gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input className="pl-9" placeholder="Buscar documento..." value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <select value={empresaFilter} onChange={e => setEmpresaFilter(e.target.value)}
          className="h-9 border border-gray-300 rounded-md px-3 text-sm bg-white min-w-[180px]">
          <option value="all">Todas as empresas</option>
          {companyOptions.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <select value={tipoFilter} onChange={e => setTipoFilter(e.target.value)}
          className="h-9 border border-gray-300 rounded-md px-3 text-sm bg-white min-w-[160px]">
          <option value="all">Todos os tipos</option>
          {TIPOS.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
      </div>

      {/* Quadros por empresa */}
      {companyNames.length === 0 && (
        <div className="bg-white rounded-2xl border shadow-sm py-12 text-center text-sm text-muted-foreground">
          <FolderArchive className="w-8 h-8 text-gray-200 mx-auto mb-2" />
          Nenhum documento cadastrado.
        </div>
      )}

      {companyNames.map(emp => {
        const tipos = grouped[emp]
        const tipoNames = Object.keys(tipos).sort((a, b) => a.localeCompare(b, 'pt-BR'))
        const total = tipoNames.reduce((s, t) => s + tipos[t].length, 0)
        const vencidosEmpresa = tipoNames.reduce((s, t) => s + tipos[t].filter(d => validityInfo(d).tone === 'danger').length, 0)
        return (
          <div key={emp} className="bg-white rounded-2xl border shadow-sm overflow-hidden">
            {/* Cabeçalho da empresa */}
            <div className="flex items-center gap-2 px-5 py-3 border-b bg-gray-50">
              <Building2 className="w-5 h-5 text-[#333]" />
              <h2 className="text-sm font-bold text-gray-900 flex-1">{emp}</h2>
              {vencidosEmpresa > 0 && (
                <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700">
                  {vencidosEmpresa} vencido{vencidosEmpresa !== 1 ? 's' : ''}
                </span>
              )}
              <span className="text-[11px] font-semibold text-muted-foreground bg-white border px-2 py-0.5 rounded-full">{total}</span>
            </div>

            {/* Grupos por tipo */}
            <div className="divide-y">
              {tipoNames.map(tipo => {
                const key = `${emp}::${tipo}`
                const isExpanded = expanded.has(key)
                const docs = tipos[tipo]
                const vencidos = docs.filter(d => validityInfo(d).tone === 'danger').length
                const faltando = tipo === CATEGORIA_CND && companyOptions.includes(emp) ? cndsFaltando(emp) : []
                return (
                  <div key={key}>
                    <button onClick={() => toggleGroup(key)}
                      className="w-full flex items-center gap-2 px-5 py-2.5 hover:bg-gray-50 transition-colors">
                      <ChevronDown className={`w-4 h-4 text-gray-400 transition-transform ${isExpanded ? '' : '-rotate-90'}`} />
                      <span className="text-[13px] font-semibold text-gray-700">{tipo}</span>
                      <span className="text-[11px] text-muted-foreground">({docs.length})</span>
                      {vencidos > 0 && (
                        <span className="ml-1 inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-red-100 text-red-700">
                          {vencidos} vencido{vencidos !== 1 ? 's' : ''}
                        </span>
                      )}
                      {faltando.length > 0 && (
                        <span className="ml-1 inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800">
                          {faltando.length} não anexada{faltando.length !== 1 ? 's' : ''}
                        </span>
                      )}
                    </button>
                    {isExpanded && (
                      <div className="divide-y divide-gray-100">
                        {docs.map(f => {
                          const v = validityInfo(f)
                          return (
                            <div key={f.id} className="flex items-center gap-3 px-5 py-2.5 pl-11 hover:bg-gray-50 transition-colors">
                              <div className="flex-1 min-w-0">
                                {f.file_url ? (
                                  <a href={f.file_url ?? undefined} onClick={e => abrirArquivoAssinado(e, { url: f.file_url, path: f.file_path, name: f.file_name })}
                                    target="_blank" rel="noreferrer" download
                                    className="inline-flex items-center gap-1.5 text-emerald-700 hover:underline font-medium text-sm">
                                    {f.file_name?.endsWith('.pdf') ? <FileText className="w-4 h-4 text-red-500 shrink-0" /> : <FileDown className="w-4 h-4 text-blue-500 shrink-0" />}
                                    {f.name}
                                    <Download className="w-3.5 h-3.5 opacity-60" />
                                  </a>
                                ) : <span className="text-sm text-gray-700">{f.name}</span>}
                              </div>
                              {tipo === CATEGORIA_CND && chaveDaCnd(f.name) && (
                                <SolicitarCnd url={links[chaveDaCnd(f.name) as string]} orgao={CNDS_PADRAO.find(c => c.chave === chaveDaCnd(f.name))?.orgao} />
                              )}
                              <span className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full shrink-0 ${toneClass[v.tone]}`}>
                                {v.tone === 'danger' ? <ShieldAlert className="w-3 h-3" /> : v.tone === 'none' ? null : <Clock className="w-3 h-3" />}
                                {v.label}
                              </span>
                              {/* Olho abre numa aba; clicar no nome continua baixando. */}
                              <span className="p-0.5 shrink-0">
                                <VerArquivo file={{ url: f.file_url, path: f.file_path, name: f.file_name }} titulo="Visualizar sem baixar" />
                              </span>
                              <button onClick={() => openEdit(f)}
                                className="p-1.5 rounded-lg text-gray-400 hover:text-primary hover:bg-primary/5 transition-colors shrink-0" title="Editar">
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button onClick={() => setConfirmDelete({ id: f.id, name: f.name })} disabled={deletingId === f.id}
                                className="p-1.5 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0" title="Remover">
                                {deletingId === f.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                              </button>
                            </div>
                          )
                        })}
                        {faltando.map(c => (
                          <div key={c.chave} className="flex items-center gap-3 px-5 py-2.5 pl-11 bg-amber-50/30">
                            <span className="flex-1 min-w-0 inline-flex items-center gap-1.5 text-sm text-gray-500">
                              <FileText className="w-4 h-4 text-gray-300 shrink-0" />
                              {c.nome}
                            </span>
                            <SolicitarCnd url={links[c.chave]} orgao={c.orgao} />
                            <span className="inline-flex items-center text-[11px] font-medium px-2 py-0.5 rounded-full shrink-0 bg-amber-100 text-amber-800">
                              Não anexada
                            </span>
                            <button onClick={() => anexarCnd(emp, c.nome)}
                              className="inline-flex items-center gap-1 text-[12px] font-medium px-2 py-1 rounded-lg border border-dashed border-gray-300 text-gray-600 hover:border-primary hover:text-primary transition-colors shrink-0">
                              <Upload className="w-3.5 h-3.5" />Anexar
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )
      })}

      {/* Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between px-5 py-4 border-b sticky top-0 bg-white">
              <h2 className="text-base font-semibold text-gray-900">{editingId ? 'Editar documento' : 'Adicionar documento'}</h2>
              <button onClick={() => setModalOpen(false)} className="p-1 rounded-lg hover:bg-gray-100 text-gray-400"><X className="w-4 h-4" /></button>
            </div>
            <div className="px-5 py-4 space-y-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-gray-600">Empresa *</label>
                <select value={empresa} onChange={e => setEmpresa(e.target.value)}
                  className="h-9 w-full border border-gray-300 rounded-md px-3 text-sm bg-white">
                  <option value="">Selecionar empresa...</option>
                  {companyOptions.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-gray-600">Nome do documento *</label>
                <Input value={name} onChange={e => setName(e.target.value)} placeholder="Ex: Cartão CNPJ" />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-gray-600">Tipo de documento</label>
                <select value={category} onChange={e => setCategory(e.target.value)}
                  className="h-9 w-full border border-gray-300 rounded-md px-3 text-sm bg-white">
                  <option value="">Selecionar tipo...</option>
                  {TIPOS.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>

              {/* Validade */}
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-gray-600">Validade</label>
                <Input type="date" value={expiresAt} disabled={noExpiry}
                  onChange={e => setExpiresAt(e.target.value)} className="disabled:opacity-50" />
                <label className="flex items-center gap-2 cursor-pointer text-sm pt-0.5">
                  <input type="checkbox" checked={noExpiry} onChange={e => { setNoExpiry(e.target.checked); if (e.target.checked) setExpiresAt('') }} className="accent-primary" />
                  Não expira
                </label>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-gray-600">
                  Arquivo {editingId ? '(opcional — deixe em branco para manter o atual)' : '*'} (PDF, DOC, JPG, PNG — até 10 MB)
                </label>
                {file ? (
                  <div className="flex items-center gap-1.5 bg-emerald-50 border border-emerald-300 rounded-lg px-2.5 py-1.5">
                    <FileText className="w-4 h-4 text-red-500 shrink-0" />
                    <span className="text-[12px] text-emerald-700 truncate flex-1">{file.name}</span>
                    <button onClick={() => setFile(null)} className="text-gray-400 hover:text-red-500 shrink-0"><X className="w-3.5 h-3.5" /></button>
                  </div>
                ) : (
                  <>
                    {editingId && existingFileName && (
                      <p className="text-[11px] text-muted-foreground flex items-center gap-1.5 mb-1">
                        <FileText className="w-3.5 h-3.5 text-gray-400" />Atual: {existingFileName}
                      </p>
                    )}
                    <button onClick={() => fileRef.current?.click()}
                      className="flex items-center gap-1.5 text-[12px] font-medium px-3 py-1.5 rounded-lg border border-dashed border-gray-300 text-gray-500 hover:border-primary hover:text-primary transition-colors w-full justify-center">
                      <Upload className="w-3.5 h-3.5" />{editingId ? 'Substituir arquivo' : 'Selecionar arquivo'}
                    </button>
                  </>
                )}
                <input ref={fileRef} type="file" accept="application/pdf,image/jpeg,image/png,.doc,.docx" className="hidden"
                  onChange={e => setFile(e.target.files?.[0] || null)} />
              </div>
              {error && <p className="text-xs text-red-600 flex items-center gap-1.5"><AlertCircle className="w-3.5 h-3.5 shrink-0" />{error}</p>}
            </div>
            <div className="flex justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-2xl sticky bottom-0">
              <Button variant="outline" onClick={() => setModalOpen(false)} disabled={saving}>Cancelar</Button>
              <Button onClick={handleSave} disabled={saving} className="gap-1.5">
                {saving ? <><Loader2 className="w-3.5 h-3.5 animate-spin" />Salvando...</> : editingId ? <><CheckCircle2 className="w-3.5 h-3.5" />Salvar alterações</> : <><Plus className="w-3.5 h-3.5" />Adicionar</>}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Links de emissão das CNDs (master) */}
      {editandoLinks && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between px-5 py-4 border-b sticky top-0 bg-white">
              <div>
                <h2 className="text-base font-semibold text-gray-900">Links das CNDs</h2>
                <p className="text-xs text-muted-foreground mt-0.5">Site que o botão "Solicitar atualização" abre. Em branco volta ao padrão.</p>
              </div>
              <button onClick={() => setEditandoLinks(null)} className="p-1 rounded-lg hover:bg-gray-100 text-gray-400"><X className="w-4 h-4" /></button>
            </div>
            <div className="px-5 py-4 space-y-3">
              {CNDS_PADRAO.map(c => (
                <div key={c.chave} className="space-y-1">
                  <label className="text-xs font-medium text-gray-600">{c.nome} <span className="text-gray-400">· {c.orgao}</span></label>
                  <Input type="url" value={editandoLinks[c.chave] ?? ''} placeholder={c.urlPadrao}
                    onChange={e => setEditandoLinks(l => ({ ...(l ?? {}), [c.chave]: e.target.value }))} />
                </div>
              ))}
              {erroLinks && <p className="text-xs text-red-600 flex items-center gap-1.5"><AlertCircle className="w-3.5 h-3.5 shrink-0" />{erroLinks}</p>}
            </div>
            <div className="flex justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-2xl sticky bottom-0">
              <Button variant="outline" onClick={() => setEditandoLinks(null)} disabled={salvandoLinks}>Cancelar</Button>
              <Button onClick={salvarLinks} disabled={salvandoLinks} className="gap-1.5">
                {salvandoLinks ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}Salvar
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmação de remoção */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm">
            <div className="flex items-center gap-2.5 px-5 py-4 border-b">
              <div className="w-9 h-9 rounded-full bg-red-50 flex items-center justify-center shrink-0">
                <Trash2 className="w-4 h-4 text-red-600" />
              </div>
              <h2 className="text-base font-semibold text-gray-900">Remover documento</h2>
            </div>
            <div className="px-5 py-4 text-sm text-gray-600">
              Tem certeza que deseja remover <span className="font-medium text-gray-900">{confirmDelete.name}</span>?
              <br />Esta ação não pode ser desfeita.
            </div>
            <div className="flex justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-2xl">
              <Button variant="outline" onClick={() => setConfirmDelete(null)} disabled={deletingId === confirmDelete.id}>Cancelar</Button>
              <Button variant="destructive" onClick={() => handleDelete(confirmDelete.id)} disabled={deletingId === confirmDelete.id} className="gap-1.5">
                {deletingId === confirmDelete.id ? <><Loader2 className="w-3.5 h-3.5 animate-spin" />Removendo...</> : <><Trash2 className="w-3.5 h-3.5" />Remover</>}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** Abre o site oficial onde a certidão nova é emitida. No celular, só o ícone. */
function SolicitarCnd({ url, orgao }: { url: string; orgao?: string }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer"
      title={`Solicitar atualização no site ${orgao ?? 'oficial'}`} aria-label={`Solicitar atualização no site ${orgao ?? 'oficial'}`}
      className="inline-flex items-center gap-1 text-[12px] font-medium px-2 py-1 rounded-lg border border-gray-300 text-gray-700 hover:border-primary hover:text-primary transition-colors shrink-0">
      <ExternalLink className="w-3.5 h-3.5" />
      <span className="hidden sm:inline">Solicitar atualização</span>
    </a>
  )
}
