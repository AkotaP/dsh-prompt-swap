import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { blockHash } from '../lib/chunk.js'
import { splitBlocks } from '../lib/chunk.js'
import { apply, PREVIEW } from '../lib/index.js'

const SDK = "## Writing code for run_code\n\n`run_code` takes two required arguments: `code` and `description`.\n\nProgram-only SDK bindings:\n\n```ts\ntype JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }\n\ndeclare class Image { private constructor(); readonly attachmentId: string; }\ndeclare function inspect(...values: unknown[]): void;\n\ninterface ToolArgsMap {\n  /** Read a file from disk. */\n  read: {\n    /** Absolute path to read. */\n    file_path: string;\n    /** Line offset to start from. */\n    offset?: number;\n  };\n  /** Run a shell command. */\n  bash: {\n    /** The command to execute. */\n    command: string;\n  };\n}\n\ninterface ToolOutputMap {\n  read: { content: string };\n}\n\ntype ToolName = keyof ToolOutputMap\n```"

/** 造一个够用的 cordis 上下文桩。 */
function stubContext (services = {}) {
  const listeners = []
  const effects = []
  const registered = []
  return {
    listeners,
    registered,
    logger: { warn () {} },
    on (event, handler) {
      listeners.push({ event, handler })
      return () => {}
    },
    effect (execute) {
      const dispose = execute()
      effects.push(dispose)
      return dispose
    },
    get (name) {
      return services[name]
    },
    inject (deps, callback) {
      callback(this)
    },
    skills: {
      register (registration) {
        registered.push(registration)
        return () => {}
      },
    },
  }
}

function tempDir (name) {
  const dir = join(process.cwd(), '.tmp', `${name}-${process.pid}-${Date.now()}`)
  mkdirSync(join(dir, 'packs'), { recursive: true })
  return dir
}

function packFor (key, text, strategy = 'replace') {
  const block = splitBlocks(SDK).find(item => item.key === key)
  return {
    schemaVersion: 1,
    id: 'zh-ptc',
    kind: 'localize',
    label: 'PTC 中文',
    presets: ['ptc'],
    entries: { 'tools:sdk': { strategy, blockRule: 'jsdoc', blocks: [{ key, sourceHash: blockHash(block), text }] } },
  }
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

test('按绑定包改写段落，未绑定的预设保持原文', async () => {
  const dir = tempDir('host')
  writeFileSync(join(dir, 'packs', 'zh-ptc.json'), JSON.stringify(packFor('tool:read/desc', '从磁盘读取文件。')))
  writeFileSync(join(dir, 'bindings.json'), JSON.stringify({ active: 'zh-ptc' }))
  const ctx = stubContext()
  apply(ctx, { dataDir: dir, statusDebounceMs: 1 })
  const assemble = ctx.listeners.find(item => item.event === 'system-prompt/assemble').handler

  const sections = () => [{ name: 'tools:sdk', order: 5000, text: SDK }, { name: 'tool:read', order: 1100, text: 'Read a file.' }]
  const out = await assemble({ sections: sections() }, { session: { id: 's1', header: { agentPreset: 'ptc' } } }, async () => ({ sections: sections() }))
  assert.ok(out.sections[0].text.includes('/** 从磁盘读取文件。 */'))
  assert.equal(out.sections[1].text, 'Read a file.')

  const plain = await assemble({ sections: sections() }, { session: { id: 's2', header: { agentPreset: 'standard' } } }, async () => ({ sections: sections() }))
  assert.equal(plain.sections[0].text, SDK)

  await wait(40)
  const status = JSON.parse(readFileSync(join(dir, 'status.json'), 'utf8'))
  assert.equal(status.modes.ptc.lastRun.packId, 'zh-ptc')
  assert.equal(status.modes.ptc.lastRun.hit, 1)
  assert.equal(status.modes.ptc.sections, undefined, '段落原文不再写进状态文件')
  rmSync(dir, { recursive: true, force: true })
})

test('组装后不再把原文写到磁盘', async () => {
  const dir = tempDir('nocache')
  mkdirSync(join(dir, 'cache'), { recursive: true })
  writeFileSync(join(dir, 'cache', 'stale.json'), '{"sections":{}}')
  const ctx = stubContext()
  apply(ctx, { dataDir: dir, statusDebounceMs: 1 })
  const assemble = ctx.listeners.find(item => item.event === 'system-prompt/assemble').handler
  await assemble({ sections: [{ name: 'tools:sdk', order: 5000, text: SDK }] }, { session: { id: 's1', header: { agentPreset: 'ptc' } } }, async () => ({ sections: [{ name: 'tools:sdk', order: 5000, text: SDK }] }))
  assert.equal(readdirSync(dir).includes('cache'), false, '旧的原文缓存目录会被清掉')
  rmSync(dir, { recursive: true, force: true })
})

test('预览组装保持原文且不计入统计', async () => {
  const dir = tempDir('preview')
  writeFileSync(join(dir, 'packs', 'zh-ptc.json'), JSON.stringify(packFor('tool:read/desc', '从磁盘读取文件。')))
  writeFileSync(join(dir, 'bindings.json'), JSON.stringify({ active: 'zh-ptc' }))
  const ctx = stubContext()
  apply(ctx, { dataDir: dir, statusDebounceMs: 1 })
  const assemble = ctx.listeners.find(item => item.event === 'system-prompt/assemble').handler
  const sections = () => [{ name: 'tools:sdk', order: 5000, text: SDK }]
  const out = await assemble({ sections: sections() }, { session: { id: 's1', header: { agentPreset: 'ptc' } }, [PREVIEW]: true }, async () => ({ sections: sections() }))
  assert.equal(out.sections[0].text, SDK, '预览不替换正文')
  await wait(40)
  assert.equal(existsSync(join(dir, 'status.json')), false, '预览连统计文件都不写')
  rmSync(dir, { recursive: true, force: true })
})

test('预设未绑定包时整轮不改写，状态为 none', async () => {
  const dir = tempDir('none')
  const ctx = stubContext()
  apply(ctx, { dataDir: dir, statusDebounceMs: 1 })
  const assemble = ctx.listeners.find(item => item.event === 'system-prompt/assemble').handler
  const out = await assemble({ sections: [{ name: 'tools:sdk', order: 5000, text: SDK }] }, { session: { id: 's1', header: {} } }, async () => ({ sections: [{ name: 'tools:sdk', order: 5000, text: SDK }] }))
  assert.equal(out.sections[0].text, SDK)
  rmSync(dir, { recursive: true, force: true })
})

test('替换失败不会向上抛错', async () => {
  const dir = tempDir('boom')
  writeFileSync(join(dir, 'packs', 'zh-ptc.json'), JSON.stringify(packFor('tool:read/desc', 'x')))
  writeFileSync(join(dir, 'bindings.json'), JSON.stringify({ active: 'zh-ptc' }))
  const ctx = stubContext()
  apply(ctx, { dataDir: dir, statusDebounceMs: 1 })
  const assemble = ctx.listeners.find(item => item.event === 'system-prompt/assemble').handler
  const broken = { sections: [{ name: 'tools:sdk', order: 5000, get text () { throw new Error('boom') }, set text (_) {} }] }
  const out = await assemble(broken, { session: { id: 's1', header: { agentPreset: 'ptc' } } }, async () => broken)
  assert.equal(out, broken)
  rmSync(dir, { recursive: true, force: true })
})

test('skill 从包内读取并剥离 frontmatter 后注册', () => {
  const dir = tempDir('skill')
  const ctx = stubContext()
  apply(ctx, { dataDir: dir, statusDebounceMs: 1 })
  assert.equal(ctx.registered.length, 1)
  assert.equal(ctx.registered[0].name, 'dsh-prompt-swap')
  assert.ok(ctx.registered[0].description.includes('替换'))
  assert.ok(ctx.registered[0].content.startsWith('# 提示词替换'))
  assert.ok(!ctx.registered[0].content.includes('---'))
  rmSync(dir, { recursive: true, force: true })
})