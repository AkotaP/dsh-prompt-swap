import assert from 'node:assert/strict'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { createStatus } from '../lib/status.js'

function tempDir (name) {
  const dir = join(process.cwd(), '.tmp', `${name}-${process.pid}-${Date.now()}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

/** 造一轮统计。 */
function run (hitChars, missed) {
  return { hit: 1, missed, absent: 0, hitChars, declaredChars: 100 }
}

test('按会话记录：别的会话的结果不影响本会话', () => {
  const dir = tempDir('status-session')
  const status = createStatus(dir, { debounceMs: 1 })
  status.recordRun('ptc', 'ptc', run(100, 0), 's1')
  status.recordRun('ptc', 'ptc', run(40, 3), 's2')

  assert.equal(status.stateOfSession('s1').state, 'ok')
  assert.equal(status.stateOfSession('s1').missed, 0)
  assert.equal(status.stateOfSession('s2').state, 'error', '覆盖率 40% 低于阈值')
  assert.equal(status.stateOf('ptc').state, 'error', '预设维度仍是最后一条')
  rmSync(dir, { recursive: true, force: true })
})

test('没有记录的会话按未绑定处理，不借别的会话结果', () => {
  const dir = tempDir('status-empty')
  const status = createStatus(dir, { debounceMs: 1 })
  status.recordRun('ptc', 'ptc', run(100, 0), 's1')
  const unknown = status.stateOfSession('s9', 'ptc')
  assert.equal(unknown.stale, true, '没有本会话记录时标记为上一轮结果')
  assert.equal(unknown.mode, 'ptc', 'mode 仍回填，便于面板显示当前预设')
  assert.equal(unknown.state, 'ok', '数值借预设维度显示')

  const fresh = status.stateOfSession('s9', 'standard')
  assert.equal(fresh.state, 'none', '预设也没有记录时就是未绑定')
  assert.notEqual(fresh.stale, true)
  rmSync(dir, { recursive: true, force: true })
})

test('会话状态落盘后能读回，且按上限淘汰最旧', () => {
  const dir = tempDir('status-persist')
  const first = createStatus(dir, { debounceMs: 1 })
  first.recordRun('ptc', 'ptc', run(100, 0), 's1')
  first.flush()

  const second = createStatus(dir, { debounceMs: 1 })
  assert.equal(second.stateOfSession('s1').state, 'ok')

  for (let i = 0; i < 70; i += 1) second.recordRun('ptc', 'ptc', run(100, 0), `bulk-${i}`)
  const sessions = Object.keys(second.snapshot().sessions)
  assert.ok(sessions.length <= 64, '会话记录不超过上限')
  assert.ok(sessions.includes('bulk-69'), '最新的会话仍在')
  rmSync(dir, { recursive: true, force: true })
})