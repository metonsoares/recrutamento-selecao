'use client'
import { useId, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'

interface Props {
  titulo: string
  /** Linha curta abaixo do título; continua à vista com o bloco recolhido. */
  resumo?: ReactNode
  icone?: ReactNode
  /** Contador ao lado do título, também visível recolhido. */
  selo?: ReactNode
  children: ReactNode
}

/**
 * Bloco com expandir/recolher, sempre recolhido ao abrir a tela (mesmo padrão
 * da Auditoria do Portal). O conteúdo só é montado quando aberto: filtros
 * ficam no componente que usa este bloco, para não se perderem ao recolher.
 */
export function SecaoRecolhivel({ titulo, resumo, icone, selo, children }: Props) {
  const [aberto, setAberto] = useState(false)
  const id = useId()

  return (
    <section className="bg-white rounded-xl border overflow-hidden">
      <h2>
        <button
          type="button"
          onClick={() => setAberto(v => !v)}
          aria-expanded={aberto}
          aria-controls={id}
          className="flex min-h-14 w-full items-center gap-3 px-4 sm:px-5 py-3 text-left transition-colors hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-600/40"
        >
          {icone && <span className="shrink-0">{icone}</span>}
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-sm font-bold text-gray-900">{titulo}</span>
              {selo}
            </span>
            {resumo && <span className="block text-xs font-normal text-muted-foreground">{resumo}</span>}
          </span>
          <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-gray-700">
            <span className="hidden sm:inline">{aberto ? 'Recolher' : 'Expandir'}</span>
            <ChevronDown aria-hidden className={`w-5 h-5 transition-transform ${aberto ? 'rotate-180' : ''}`} />
          </span>
        </button>
      </h2>
      <div id={id} hidden={!aberto} className="border-t p-4 sm:p-5">
        {aberto && children}
      </div>
    </section>
  )
}
