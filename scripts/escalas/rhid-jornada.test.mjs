// Marcações do dia para o BDT Escalas. Só dados sintéticos.
// Uso: node --test scripts/escalas/rhid-jornada.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { jornadaDoDia, juntarJornadas, moverMadrugada } from '../../src/lib/rhid-jornada.ts'

const D = '20261221'
const bat = (hhmm, extra = {}, dia = D) => ({ _typeClassification: 'N', dateTimeStr: `${dia}${hhmm}`, ...extra })
const dia = (lista, extra = {}) => jornadaDoDia({ dateTimeStr: `${D}0000`, listAfdtManutencao: lista, ...extra })

test('quatro batidas viram minutos, em ordem e sem repetição', () => {
  const j = dia([bat('1302'), bat('0904'), bat('1400'), bat('1826'), bat('0904')])
  assert.deepEqual(j, { data: '2026-12-21', ok: true, batidas: [544, 782, 840, 1106], justificado_dia: false, sem_almoco: false })
})
test('saída depois da meia-noite passa de 1440', () => {
  assert.deepEqual(dia([bat('1800'), bat('0030', {}, '20261222')]).batidas, [1080, 1470])
})
test('batida incluída à mão conta; ignorada não conta', () => {
  assert.deepEqual(dia([bat('0800', { _typeRegister: 'I' }), bat('0900', { _typeClassification: 'Z' })]).batidas, [480])
})
test('falta do RHiD: sem batida e sem justificativa', () => {
  const j = dia([bat('0800', { _typeClassification: 'F' }), bat('1700', { _typeClassification: 'F' })])
  assert.equal(j.ok, true); assert.deepEqual(j.batidas, []); assert.equal(j.justificado_dia, false)
})
test('dia justificado; justificado só em parte com falta no resto não cobre', () => {
  const J = { _typeClassification: 'J', abreviationJustification: 'Atestado' }
  assert.equal(dia([bat('0800', J), bat('1700', J)]).justificado_dia, true)
  assert.equal(dia([bat('0800', J), bat('1700', { _typeClassification: 'F' })]).justificado_dia, false)
})
test('folga do horário contratual não justifica; folga lançada à mão, sim', () => {
  assert.equal(dia([], { folga: true }).justificado_dia, false)
  assert.equal(dia([], { folga: true, idAfdChangeFolga: 9 }).justificado_dia, true)
  assert.equal(dia([bat('0800'), bat('1700')], { folga: true, idAfdChangeFolga: 9 }).justificado_dia, false)
})
test('optou por não almoçar e intervalo pré-assinalado só dispensam o intervalo', () => {
  const j = dia([bat('0800'), bat('1200', { _typeClassification: 'J', abreviationJustification: 'Não almoçou' }), bat('1700')])
  assert.equal(j.sem_almoco, true); assert.equal(j.justificado_dia, false)
  assert.deepEqual(dia([bat('0800'), bat('1200', { _typeRegister: 'P' }), bat('1700')]), { ...j, batidas: [480, 1020] })
})
test('erro do RHiD ou marcação ilegível é falha, nunca falta', () => {
  assert.equal(dia([], { error: 'x' }).ok, false)
  assert.equal(dia('?').ok, false)
  assert.equal(dia([{ _typeClassification: 'N', dateTimeStr: null }]).ok, false)
  assert.equal(jornadaDoDia({}), null)
})
test('dois cadastros: junta batidas; dia ausente ou com erro não é ok', () => {
  const a = dia([bat('0800'), bat('1700')]); const parado = dia([bat('0800', { _typeClassification: 'F' })])
  assert.deepEqual(juntarJornadas('2026-12-21', [[parado], [a]]).batidas, [480, 1020])
  assert.equal(juntarJornadas('2026-12-20', [[a]]).ok, false)
  assert.equal(juntarJornadas('2026-12-21', [[a], [dia([], { error: 'x' })]]).ok, false)
})
test('dia que o RHiD não apurou é falha, nunca falta', () => {
  assert.equal(dia(null, { arquivadoSemApuracao: true }).ok, false)
  assert.equal(dia([], { periodoEmAberto: true }).ok, false)
})
test('cadastro que não veio: sem batida é falha; com batida em outro, vale', () => {
  const vazio = dia([]); const a = dia([bat('0800'), bat('1700')])
  assert.equal(juntarJornadas('2026-12-21', [[vazio], []]).ok, false)
  assert.equal(juntarJornadas('2026-12-21', [[vazio], [vazio]]).ok, true)
  assert.equal(juntarJornadas('2026-12-21', [[], [a]]).ok, true)
  assert.equal(juntarJornadas('2026-12-21', []).ok, false)
})
test('folga retirada não justifica; compensação lançada à mão, sim', () => {
  assert.equal(dia([bat('0800', { _typeClassification: 'F' })], { folga: false, idAfdChangeFolga: 9 }).justificado_dia, false)
  assert.equal(dia([], { compensado: true, idAfdChangeCompensacao: 9 }).justificado_dia, true)
  assert.equal(dia([], { compensado: true }).justificado_dia, false)
})
const J = (data, batidas, ok = true) => ({ data, ok, batidas, justificado_dia: false, sem_almoco: false })
test('saída depois da meia-noite volta para o dia em que o turno começou', () => {
  const r = moverMadrugada([J('2026-12-18', [905, 1149, 1237]), J('2026-12-19', [24, 908, 1129, 1194, 1416]), J('2026-12-20', [])])
  assert.deepEqual(r.map(d => d.data), ['2026-12-18', '2026-12-19'])
  assert.deepEqual(r.map(d => d.batidas), [[905, 1149, 1237, 1464], [908, 1129, 1194, 1416]])
})
test('madrugada: não duplica, 4h já é do próprio dia, e quem só saiu de madrugada fica sem batida', () => {
  assert.deepEqual(moverMadrugada([J('a', [1080, 1453]), J('b', [13, 240])])[0].batidas, [1080, 1453])
  assert.deepEqual(moverMadrugada([J('a', [240, 600]), J('b', [])])[0].batidas, [240, 600])
  assert.deepEqual(moverMadrugada([J('a', [13]), J('b', [])])[0].batidas, [])
})
test('dia seguinte ilegível só invalida jornada sem par', () => {
  assert.equal(moverMadrugada([J('a', [905, 1149, 1237]), J('b', [], false)])[0].ok, false)
  assert.equal(moverMadrugada([J('a', [905, 1237]), J('b', [], false)])[0].ok, true)
  assert.equal(moverMadrugada([J('a', [], false), J('b', [])])[0].ok, false)
})
test('saída de madrugada não anula a folga lançada no dia', () => {
  const folga = { folga: true, idAfdChangeFolga: 9 }
  const sabado = dia([bat('0013')], folga)
  assert.equal(sabado.justificado_dia, true)
  assert.equal(dia([bat('0013'), bat('0900'), bat('1700')], folga).justificado_dia, false)
  assert.deepEqual(moverMadrugada([sabado, J('b', [])])[0], { ...sabado, batidas: [] })
})
