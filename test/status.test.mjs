import assert from 'node:assert/strict'
import test from 'node:test'
import { createStatus } from '../lib/status.js'

/** 造一轮统计。 */
function run (hitChars, missed) {
  return { hit: 1, missed, absent: 0, hitChars, declaredChars: 100 }
}

test('按会话记录：别的会话的结果不影响本会话', () => {
  const status = createStatus()
  status.recordRun('ptc', 'ptc', run(100, 0), 's1')
  status.recordRun('ptc', 'ptc', run(40, 3), 's2')

  assert.equal(status.stateOfSession('s1').state, 'ok')
  assert.equal(status.stateOfSession('s1').missed, 0)
  assert.equal(status.stateOfSession('s2').state, 'error', '覆盖率 40% 低于阈值')
  assert.equal(status.stateOf('ptc').state, 'error', '预设维度仍是最后一条')
})

test('没有记录的会话按未绑定处理，不借别的会话结果', () => {
  const status = createStatus()
  status.recordRun('ptc', 'ptc', run(100, 0), 's1')
  const unknown = status.stateOfSession('s9', 'ptc')
  assert.equal(unknown.stale, true, '没有本会话记录时标记为上一轮结果')
  assert.equal(unknown.mode, 'ptc', 'mode 仍回填，便于面板显示当前预设')
  assert.equal(unknown.state, 'ok', '数值借预设维度显示')

  const fresh = status.stateOfSession('s9', 'standard')
  assert.equal(fresh.state, 'none', '预设也没有记录时就是未绑定')
  assert.notEqual(fresh.stale, true)
})

test('会话记录只在内存中，按上限淘汰最旧', () => {
  const status = createStatus()
  status.recordRun('ptc', 'ptc', run(100, 0), 's1')
  assert.equal(status.stateOfSession('s1').state, 'ok')

  for (let i = 0; i < 70; i += 1) status.recordRun('ptc', 'ptc', run(100, 0), `bulk-${i}`)
  const sessions = Object.keys(status.snapshot().sessions)
  assert.ok(sessions.length <= 64, '会话记录不超过上限')
  assert.ok(sessions.includes('bulk-69'), '最新的会话仍在')
  assert.equal(status.snapshot().schemaVersion, undefined, '状态不再带落盘 schema 版本')
})

test('未命中块详情随会话记录留在内存中', () => {
  const status = createStatus()
  status.recordRun('ptc', 'ptc', {
    hit: 10,
    missed: 1,
    absent: 2,
    hitChars: 100,
    declaredChars: 150,
    missedBlocks: [{ section: 'tools:sdk', key: 'tool:glob/param:pattern', reason: 'drift', declaredHash: '29f9f01645c59b5d', currentHash: '6e323c05b6b7ad01' }],
  }, 's1')
  const state = status.stateOfSession('s1')
  assert.equal(state.missedBlocks.length, 1)
  assert.equal(state.missedBlocks[0].section, 'tools:sdk')
  assert.equal(state.missedBlocks[0].key, 'tool:glob/param:pattern')
  assert.equal(state.missedBlocks[0].declaredHash, '29f9f01645c59b5d')
  assert.equal(state.missedBlocks[0].currentHash, '6e323c05b6b7ad01')
  assert.equal(status.snapshot().sessions.s1.missedBlocks[0].reason, 'drift')
})

test('未记录块级详情时返回空数组', () => {
  const status = createStatus()
  status.recordRun('ptc', 'ptc', run(100, 0), 's1')
  assert.deepEqual(status.stateOfSession('s1').missedBlocks, [])
  assert.deepEqual(status.stateOfSession('s2', 'ptc').missedBlocks, [])
  assert.deepEqual(status.stateOf('ptc').missedBlocks, [])
})
