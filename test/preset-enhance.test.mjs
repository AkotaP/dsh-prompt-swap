import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { createPresetEnhanceProbe } from '../lib/preset-enhance.js'

function stateFile (name, value) {
  const home = join(process.cwd(), '.tmp', `${name}-${process.pid}-${Date.now()}`)
  mkdirSync(join(home, 'preset-enhance'), { recursive: true })
  const file = join(home, 'preset-enhance', 'state.json')
  writeFileSync(file, JSON.stringify(value))
  return { home, file }
}

const STATE = {
  selectedPresetId: 'p1',
  defaultPresetId: 'p1',
  modeDefaultPresets: { ptc: 'p1' },
  presets: [
    {
      id: 'p1',
      preset: {
        dsh_system_prompt_sections: {
          ptc: {
            'tools:sdk': { mode: 'custom', template: '自定义' },
            'tool:read': { mode: 'disabled' },
          },
        },
      },
    },
  ],
}

test('custom 与 disabled 段落被判为接管，其余段落不跳过', () => {
  const { home } = stateFile('pe', STATE)
  const probe = createPresetEnhanceProbe({ dshHome: home })
  assert.equal(probe.tookOver('ptc', 'tools:sdk', 's1'), true)
  assert.equal(probe.tookOver('ptc', 'tool:read', 's1'), true)
  assert.equal(probe.tookOver('ptc', 'tool:bash', 's1'), false)
  assert.equal(probe.tookOver('standard', 'tools:sdk', 's1'), false)
  rmSync(home, { recursive: true, force: true })
})

test('整篇模板覆盖时该模式所有段落都被接管', () => {
  const { home } = stateFile('pe-template', {
    selectedPresetId: 'p1',
    presets: [{ id: 'p1', preset: { dsh_system_prompt_templates: { ptc: '整篇' } } }],
  })
  const probe = createPresetEnhanceProbe({ dshHome: home })
  assert.equal(probe.tookOver('ptc', 'harness:identity', 's1'), true)
  assert.equal(probe.tookOver('standard', 'harness:identity', 's1'), false)
  rmSync(home, { recursive: true, force: true })
})

test('状态文件不存在时一律不跳过', () => {
  const probe = createPresetEnhanceProbe({ dshHome: join(process.cwd(), '.tmp', 'no-such-home-' + Date.now()) })
  assert.equal(probe.tookOver('ptc', 'tools:sdk', 's1'), false)
  assert.equal(probe.available(), false)
})

test('会话绑定优先于模式默认', () => {
  const { home } = stateFile('pe-session', {
    selectedPresetId: 'p1',
    modeDefaultPresets: { ptc: 'p1' },
    bindings: { s9: { enabled: true, presetId: 'p2' } },
    presets: [
      { id: 'p1', preset: { dsh_system_prompt_sections: { ptc: { 'tools:sdk': { mode: 'custom', template: 'x' } } } } },
      { id: 'p2', preset: { dsh_system_prompt_sections: { ptc: { 'tool:read': { mode: 'disabled' } } } } },
    ],
  })
  const probe = createPresetEnhanceProbe({ dshHome: home })
  assert.equal(probe.tookOver('ptc', 'tools:sdk', 's9'), false)
  assert.equal(probe.tookOver('ptc', 'tool:read', 's9'), true)
  rmSync(home, { recursive: true, force: true })
})
