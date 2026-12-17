// Hook SÓ para testes: deixa o Node rodar os arquivos .ts da ponte sem o Next.
// Resolve "@/..." e imports sem extensão, e troca o cliente de serviço do
// Supabase por um simulado (nada sai para a rede nem toca banco).
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const RAIZ = new URL('../../../', import.meta.url)
const MOCK = new URL('./supabase-server.mjs', import.meta.url).href
const VAZIO = 'data:text/javascript,export{}'

export async function resolve(specifier, context, next) {
  if (specifier === 'server-only') return { url: VAZIO, shortCircuit: true }
  if (specifier === '@/lib/supabase-server') return { url: MOCK, shortCircuit: true }
  if (specifier === 'next/server') return next('next/server.js', context)
  const base = specifier.startsWith('@/')
    ? new URL(`src/${specifier.slice(2)}`, RAIZ)
    : /^\.\.?\//.test(specifier) && context.parentURL?.startsWith(RAIZ.href + 'src/') ? new URL(specifier, context.parentURL) : null
  if (base) {
    const ts = new URL(`${base.href}.ts`)
    if (existsSync(fileURLToPath(ts))) return { url: ts.href, shortCircuit: true, format: 'module-typescript' }
  }
  return next(specifier, context)
}
