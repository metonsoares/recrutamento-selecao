/**
 * Quem enxerga e quem altera cada modelo da tela Templates.
 *
 * O Master vê e altera tudo. O Gestor RH (pedido do dono em 29/12/2026) entra
 * na tela, mas só enxerga os modelos em PDF e os que o próprio RH cadastrou —
 * os contratos em Word, com variáveis mapeadas, continuam sendo do Master. E só
 * altera ou remove o que o RH cadastrou: um PDF do Master ele consulta e baixa.
 *
 * Fica num arquivo sem dependência de servidor porque a tela (cliente) e as
 * rotas precisam responder a mesma coisa.
 */
import type { Role } from '@/lib/permissions'

export const PERFIS_TEMPLATES: Role[] = ['master', 'gestor_rh']

export interface TemplateAcesso {
  file_type?: string | null
  created_by_role?: string | null
}

/** O Gestor RH enxerga este modelo? */
export function rhVeTemplate(t: TemplateAcesso): boolean {
  return String(t.file_type ?? '').toLowerCase() === 'pdf' || t.created_by_role === 'gestor_rh'
}

/** O Gestor RH pode editar, mapear ou remover este modelo? */
export function rhGerenciaTemplate(t: TemplateAcesso): boolean {
  return t.created_by_role === 'gestor_rh'
}
