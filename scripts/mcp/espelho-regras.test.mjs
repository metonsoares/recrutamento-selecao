// Regras puras do download de espelho de ponto. Só dados sintéticos.
// Uso: node --test scripts/mcp/espelho-regras.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  cnpjsDoTexto, competenciaUnica, lotacaoNaCompetencia, nomeSeguro, origemFiscal,
} from '../../src/lib/mcp-rh/espelho-regras.ts'

const FILIAL = 'f1'
const OUTRA = 'f2'
const ficha = (empresa, admissao, extra = {}) => ({ selected_company_id: empresa, admission_date: admissao, ...extra })
const lot = (app, mes = '2026-10') => lotacaoNaCompetencia(app, FILIAL, mes)

test('competência: só um mês exato; intervalo e texto livre não valem', () => {
  assert.equal(competenciaUnica('09/2026'), '2026-09')
  assert.equal(competenciaUnica(' 9/2026 '), '2026-09')
  for (const r of ['09/2026 a 10/2026', '09/2026 e 10/2026', '26/09 a 25/10', '13/2026', '', null]) {
    assert.equal(competenciaUnica(r), null, String(r))
  }
})

test('CNPJ: reconhece formatado, colado e com espaços; ignora dígito verificador errado e CPF', () => {
  assert.deepEqual(cnpjsDoTexto('CNPJ: 43.944.802/0002-43'), ['43944802000243'])
  assert.deepEqual(cnpjsDoTexto('43944802000243'), ['43944802000243'])
  assert.deepEqual(cnpjsDoTexto('43.944.802 / 0002 - 43'), ['43944802000243'])
  assert.deepEqual(cnpjsDoTexto('43.944.802/0001\u201162 43.944.802/0002\u201343'), ['43944802000162', '43944802000243'], 'hífen tipográfico')
  assert.deepEqual(cnpjsDoTexto('43.944.802/0002-44 e 111.444.777-35'), [])
})

test('origem fiscal: outra empresa da casa diverge, mesmo com a filial citada; CNPJ de terceiro não conta', () => {
  const casa = ['43944802000243', '43944802000162']
  assert.equal(origemFiscal(['43944802000243'], '43944802000243', casa), 'comprovada')
  assert.equal(origemFiscal(['43944802000243', '11222333000181'], '43944802000243', casa), 'comprovada')
  assert.equal(origemFiscal(['43944802000162'], '43944802000243', casa), 'divergente')
  assert.equal(origemFiscal(['43944802000162', '43944802000243'], '43944802000243', casa), 'divergente')
  assert.equal(origemFiscal(['43944802000162'], '43944802000243', ['43944802000243']), 'divergente', 'mesma raiz, fora do cadastro')
  assert.equal(origemFiscal(['11222333000181'], '43944802000243', casa), 'insuficiente')
  assert.equal(origemFiscal([], '43944802000243', casa), 'insuficiente')
})

test('lotação sem histórico: o cadastro de hoje nunca nega sozinho', () => {
  assert.equal(lot({ admission_form: ficha(FILIAL, '2025-01-10') }), 'comprovada')
  assert.equal(lot({ admission_form: ficha(OUTRA, '2025-01-10') }), 'insuficiente', 'a empresa pode ter sido trocada direto na ficha')
  assert.equal(lot({ admission_form: ficha(FILIAL, '2026-11-02') }), 'insuficiente', 'admitido depois da competência')
  assert.equal(lot({ admission_form: ficha(FILIAL, '2025-01-10'), terminated_at: '2026-09-30T12:00:00Z' }), 'insuficiente', 'desligado antes')
  assert.equal(lot({ admission_form: ficha(FILIAL, '2025-01-10'), terminated_at: '2026-10-01T12:00:00Z' }), 'comprovada')
  assert.notEqual(lot({ admission_form: ficha(FILIAL, '2025-01-10'), terminated_at: '2026-10-01T01:00:00+00:00' }), 'comprovada',
    '22h de 30/09 em São Paulo não é outubro')
})

test('lotação: transferido da filial depois do mês vale; transferido antes, não — a empresa de hoje não decide', () => {
  const saiu = (em) => ({
    admission_form: ficha(OUTRA, '2025-01-10'),
    admission_form_history: [ficha(FILIAL, '2025-01-10', { arquivada_em: `${em}T02:00:00Z`, transferida_em: em })],
  })
  assert.equal(lot(saiu('2026-11-15')), 'comprovada')
  assert.equal(lot(saiu('2026-10-15')), 'comprovada', 'parte do mês na filial')
  assert.equal(lot(saiu('2026-10-01')), 'divergente', 'saiu no dia 1º: nenhum dia do mês na filial')
  assert.equal(lot(saiu('2026-08-20')), 'divergente')
  const entrou = {
    admission_form: ficha(FILIAL, '2025-01-10'),
    admission_form_history: [ficha(OUTRA, '2025-01-10', { arquivada_em: '2026-11-05T12:00:00Z', transferida_em: '2026-11-05' })],
  }
  assert.equal(lot(entrou), 'divergente', 'hoje na filial, mas não naquele mês')
  assert.equal(lot(entrou, '2026-11'), 'comprovada')
})

test('lotação: contrato encerrado e readmissão em outra empresa', () => {
  const app = {
    admission_form: ficha(OUTRA, '2026-11-10'),
    admission_form_history: [ficha(FILIAL, '2025-01-10', { arquivada_em: '2026-11-10T12:00:00Z', transferida_em: '2026-11-10', desligada_em: '2026-09-20' })],
  }
  assert.equal(lot(app, '2026-09'), 'comprovada')
  assert.equal(lot(app, '2026-10'), 'divergente', 'já desligado, ainda não readmitido')
  assert.equal(lot(app, '2026-11'), 'divergente')
})

test('lotação: evidência insuficiente não vira autorização', () => {
  assert.equal(lot({ admission_form: ficha(FILIAL, '') }), 'insuficiente', 'sem data de admissão')
  assert.equal(lot({ admission_form: ficha('', '2025-01-10') }), 'insuficiente', 'sem empresa na ficha')
  assert.equal(lot({
    admission_form: ficha(OUTRA, '2025-01-10'),
    admission_form_history: [ficha(FILIAL, '2025-01-10')],
  }), 'insuficiente', 'ficha arquivada sem data')
  assert.equal(lot({}), 'insuficiente')
  const soClique = { admission_form: ficha(OUTRA, '2025-01-10'), admission_form_history: [ficha(FILIAL, '2025-01-10', { arquivada_em: '2026-09-05T15:00:00Z' })] }
  assert.equal(lot(soClique, '2026-09'), 'insuficiente', 'registro antigo só com o dia do clique: a saída pode ter sido em agosto')
  assert.equal(lot(soClique, '2026-08'), 'comprovada')
  assert.equal(lot({
    admission_form: ficha(OUTRA, '2026-10-10'),
    admission_form_history: [ficha(FILIAL, '2026-09-20', { arquivada_em: '2026-09-10T12:00:00Z', transferida_em: '2026-09-10' })],
  }, '2026-09'), 'insuficiente', 'entrou depois de sair: datas contraditórias')
})

test('nome do arquivo não leva dado pessoal', () => {
  assert.equal(nomeSeguro('2026-09', 'ef_0a1b2c3d-0000-4000-8000-000000000001'), 'espelho_ponto_2026-09_0a1b2c3d.pdf')
})
