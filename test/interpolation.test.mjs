import assert from 'node:assert/strict'
import test from 'node:test'
import { interpolationProblem } from '../lib/index.js'

const vars = { model: 'm', provider: 'p' }

test('允许使用宿主已注册的变量', () => {
  assert.equal(interpolationProblem('当前模型：{{model}}，提供方：{{provider}}。', vars), undefined)
  assert.equal(interpolationProblem('没有变量的一段话。', vars), undefined)
})

test('未知变量与格式错误会被拒绝', () => {
  assert.equal(interpolationProblem('模型 {{unknown_var}}', vars), 'unknown:unknown_var')
  assert.equal(interpolationProblem('坏引用 {{a b}}', vars), 'malformed')
  assert.equal(interpolationProblem('坏引用 {{}}', vars), 'malformed')
})

test('没有闭合括号的 {{ 当作普通文本', () => {
  assert.equal(interpolationProblem('这里有个 {{ 但没闭合', vars), undefined)
})
