/**
 * Nomes dos cookies do "ver como o colaborador" — separados de lib/ver-como.ts
 * porque o proxy só precisa deles (sem banco, sem node:crypto).
 */
// Prefixo __Host-: o navegador só aceita o cookie vindo deste mesmo host, com
// Secure e Path=/ — outro subdomínio de browniedoton.com.br não consegue
// plantá-lo (o que travaria as gravações de todo mundo).
export const COOKIE_VER_COMO = '__Host-bdt_ver_como'
export const COOKIE_VER_COMO_PENDENTE = '__Host-bdt_ver_como_pendente'
/** Quanto tempo o passe espera o master entrar (igual à validade do passe). */
export const VER_COMO_PENDENTE_MINUTOS = 4
/** Única gravação aceita enquanto o cookie existir. */
export const ROTA_ENCERRAR_VER_COMO = '/api/ver-como/encerrar'
