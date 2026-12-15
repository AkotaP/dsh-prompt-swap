import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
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

/** 挂载插件并拿到 webServer 路由，便于通过接口读取内存状态。 */
function mounted (dir, services = {}) {
  let route
  const ctx = stubContext(Object.assign({}, services, {
    webServer: { register: (value) => { route = value; return () => {} } },
  }))
  apply(ctx, { dataDir: dir })
  return { ctx, route: () => route }
}

async function getJson (route, url) {
  const req = Readable.from([])
  req.socket = { remoteAddress: '127.0.0.1' }
  req.headers = { host: '127.0.0.1:8903' }
  req.method = 'GET'
  req.url = url
  const res = { status: 0, body: '', writeHead (status) { this.status = status }, end (body) { this.body = body ?? '' } }
  await route.handler(req, res)
  return { status: res.status, value: JSON.parse(res.body).value }
}

test('按绑定包改写段落，未绑定的预设保持原文', async () => {
  const dir = tempDir('host')
  writeFileSync(join(dir, 'packs', 'zh-ptc.json'), JSON.stringify(packFor('tool:read/desc', '从磁盘读取文件。')))
  writeFileSync(join(dir, 'bindings.json'), JSON.stringify({ active: 'zh-ptc' }))
  const { ctx, route } = mounted(dir)
  const assemble = ctx.listeners.find(item => item.event === 'system-prompt/assemble').handler

  const sections = () => [{ name: 'tools:sdk', order: 5000, text: SDK }, { name: 'tool:read', order: 1100, text: 'Read a file.' }]
  const out = await assemble({ sections: sections() }, { session: { id: 's1', header: { agentPreset: 'ptc' } } }, async () => ({ sections: sections() }))
  assert.ok(out.sections[0].text.includes('/** 从磁盘读取文件。 */'))
  assert.equal(out.sections[1].text, 'Read a file.')

  const plain = await assemble({ sections: sections() }, { session: { id: 's2', header: { agentPreset: 'standard' } } }, async () => ({ sections: sections() }))
  assert.equal(plain.sections[0].text, SDK)

  const sessionState = await getJson(route(), '/dsh-prompt-swap/status?session=s1')
  assert.equal(sessionState.value.packId, 'zh-ptc')
  assert.equal(sessionState.value.hit, 1)
  assert.equal(sessionState.value.mode, 'ptc')
  const modeState = await getJson(route(), '/dsh-prompt-swap/status?mode=ptc')
  assert.equal(modeState.value.hit, 1)
  assert.deepEqual(modeState.value.missedBlocks, [])
  assert.equal(existsSync(join(dir, 'status.json')), false, '状态只在内存，不落盘')
  rmSync(dir, { recursive: true, force: true })
})

test('组装后不再把原文写到磁盘', async () => {
  const dir = tempDir('nocache')
  mkdirSync(join(dir, 'cache'), { recursive: true })
  writeFileSync(join(dir, 'cache', 'stale.json'), '{"sections":{}}')
  writeFileSync(join(dir, 'status.json'), '{"schemaVersion":4,"modes":{},"sessions":{}}')
  const ctx = stubContext()
  apply(ctx, { dataDir: dir })
  const assemble = ctx.listeners.find(item => item.event === 'system-prompt/assemble').handler
  await assemble({ sections: [{ name: 'tools:sdk', order: 5000, text: SDK }] }, { session: { id: 's1', header: { agentPreset: 'ptc' } } }, async () => ({ sections: [{ name: 'tools:sdk', order: 5000, text: SDK }] }))
  assert.equal(readdirSync(dir).includes('cache'), false, '旧的原文缓存目录会被清掉')
  assert.equal(existsSync(join(dir, 'status.json')), false, '旧的状态文件会被清掉，且不再生成')
  rmSync(dir, { recursive: true, force: true })
})

test('预览组装保持原文且不计入统计', async () => {
  const dir = tempDir('preview')
  writeFileSync(join(dir, 'packs', 'zh-ptc.json'), JSON.stringify(packFor('tool:read/desc', '从磁盘读取文件。')))
  writeFileSync(join(dir, 'bindings.json'), JSON.stringify({ active: 'zh-ptc' }))
  const { ctx, route } = mounted(dir)
  const assemble = ctx.listeners.find(item => item.event === 'system-prompt/assemble').handler
  const sections = () => [{ name: 'tools:sdk', order: 5000, text: SDK }]
  const out = await assemble({ sections: sections() }, { session: { id: 's1', header: { agentPreset: 'ptc' } }, [PREVIEW]: true }, async () => ({ sections: sections() }))
  assert.equal(out.sections[0].text, SDK, '预览不替换正文')
  const state = await getJson(route(), '/dsh-prompt-swap/status?session=s1')
  assert.equal(state.value.state, 'none', '预览不计入统计')
  assert.equal(existsSync(join(dir, 'status.json')), false, '预览不写状态文件')
  rmSync(dir, { recursive: true, force: true })
})

test('预设未绑定包时整轮不改写，状态为 none', async () => {
  const dir = tempDir('none')
  writeFileSync(join(dir, 'packs', 'zh-ptc.json'), JSON.stringify(packFor('tool:read/desc', '从磁盘读取文件。')))
  writeFileSync(join(dir, 'bindings.json'), JSON.stringify({ active: 'zh-ptc' }))
  const { ctx, route } = mounted(dir)
  const assemble = ctx.listeners.find(item => item.event === 'system-prompt/assemble').handler
  const out = await assemble({ sections: [{ name: 'tools:sdk', order: 5000, text: SDK }] }, { session: { id: 's1', header: { agentPreset: 'chat' } } }, async () => ({ sections: [{ name: 'tools:sdk', order: 5000, text: SDK }] }))
  assert.equal(out.sections[0].text, SDK, 'chat 预设不在包生效范围，正文保持原样')
  const state = await getJson(route(), '/dsh-prompt-swap/status?session=s1')
  assert.equal(state.value.state, 'none')
  assert.equal(state.value.mode, 'chat')
  assert.equal(state.value.missed, 0)
  rmSync(dir, { recursive: true, force: true })
})

test('替换失败不会向上抛错', async () => {
  const dir = tempDir('boom')
  writeFileSync(join(dir, 'packs', 'zh-ptc.json'), JSON.stringify(packFor('tool:read/desc', 'x')))
  writeFileSync(join(dir, 'bindings.json'), JSON.stringify({ active: 'zh-ptc' }))
  const ctx = stubContext()
  apply(ctx, { dataDir: dir })
  const assemble = ctx.listeners.find(item => item.event === 'system-prompt/assemble').handler
  const broken = { sections: [{ name: 'tools:sdk', order: 5000, get text () { throw new Error('boom') }, set text (_) {} }] }
  const out = await assemble(broken, { session: { id: 's1', header: { agentPreset: 'ptc' } } }, async () => broken)
  assert.equal(out, broken)
  rmSync(dir, { recursive: true, force: true })
})

test('skill 从包内读取并剥离 frontmatter 后注册', () => {
  const dir = tempDir('skill')
  const ctx = stubContext()
  apply(ctx, { dataDir: dir })
  assert.equal(ctx.registered.length, 1)
  assert.equal(ctx.registered[0].name, 'dsh-prompt-swap')
  assert.ok(ctx.registered[0].description.includes('替换'))
  assert.ok(ctx.registered[0].content.startsWith('# 提示词替换'))
  assert.ok(!ctx.registered[0].content.includes('---'))
  rmSync(dir, { recursive: true, force: true })
})

test('漂移块连同定位信息记录在内存状态里', async () => {
  const dir = tempDir('missed-blocks')
  const pack = packFor('tool:read/desc', '从磁盘读取文件。')
  pack.entries['tools:sdk'].blocks[0].sourceHash = '0000000000000000'
  writeFileSync(join(dir, 'packs', 'zh-ptc.json'), JSON.stringify(pack))
  writeFileSync(join(dir, 'bindings.json'), JSON.stringify({ active: 'zh-ptc' }))
  const { ctx, route } = mounted(dir)
  const assemble = ctx.listeners.find(item => item.event === 'system-prompt/assemble').handler
  const sections = () => [{ name: 'tools:sdk', order: 5000, text: SDK }]
  await assemble({ sections: sections() }, { session: { id: 's1', header: { agentPreset: 'ptc' } } }, async () => ({ sections: sections() }))
  const state = await getJson(route(), '/dsh-prompt-swap/status?session=s1')
  assert.equal(state.value.missed, 1)
  const block = state.value.missedBlocks[0]
  assert.equal(block.section, 'tools:sdk')
  assert.equal(block.key, 'tool:read/desc')
  assert.equal(block.reason, 'drift')
  assert.equal(block.declaredHash, '0000000000000000')
  assert.equal(block.currentHash, blockHash(splitBlocks(SDK).find(item => item.key === 'tool:read/desc')))
  const missed = await getJson(route(), '/dsh-prompt-swap/missed?session=s1')
  assert.equal(missed.value.source, 'status')
  assert.equal(missed.value.blocks[0].key, 'tool:read/desc')
  assert.equal(existsSync(join(dir, 'status.json')), false, '不再生成状态文件')
  rmSync(dir, { recursive: true, force: true })
})

test('会话中途切换预设后按当前预设判断，不误用创建时的 header', async () => {
  const dir = tempDir('preset-switch')
  writeFileSync(join(dir, 'packs', 'zh-ptc.json'), JSON.stringify(packFor('tool:read/desc', '从磁盘读取文件。')))
  writeFileSync(join(dir, 'bindings.json'), JSON.stringify({ active: 'zh-ptc' }))
  const session = { id: 's1', header: { agentPreset: 'ptc' } }
  const agent = { id: 's1', session }
  const { ctx, route } = mounted(dir, {
    agents: { get: (id) => id === 's1' ? agent : undefined },
    agentPresets: { presetForSession: (value) => value === session ? 'chat' : null },
  })
  const assemble = ctx.listeners.find(item => item.event === 'system-prompt/assemble').handler
  const sections = () => [{ name: 'tools:sdk', order: 5000, text: SDK }]
  const out = await assemble({ sections: sections() }, { session }, async () => ({ sections: sections() }))
  assert.equal(out.sections[0].text, SDK, '当前预设是 chat，不应用 ptc 包')
  const state = await getJson(route(), '/dsh-prompt-swap/status?session=s1')
  assert.equal(state.value.mode, 'chat')
  assert.equal(state.value.state, 'none')
  const presets = await getJson(route(), '/dsh-prompt-swap/presets?session=s1')
  assert.equal(presets.value.mode, 'chat', '预设查询也读当前预设')
  rmSync(dir, { recursive: true, force: true })
})

test('预览组装带上真实轮次的工具步上下文，恢复 tools:sdk 段落', async () => {
  const dir = tempDir('preview-step')
  const agent = { id: 's1', session: { id: 's1', header: { agentPreset: 'ptc' } } }
  const seen = []
  const { ctx, route } = mounted(dir, {
    systemPrompt: {
      async assemble (context) {
        seen.push(context)
        return { sections: [{ name: 'tools:sdk', order: 5000, text: SDK }] }
      },
    },
    agents: { get: (id) => id === 's1' ? agent : undefined },
  })
  const assemble = ctx.listeners.find(item => item.event === 'system-prompt/assemble').handler
  const fakeStep = { declarations: [] }
  await assemble({ sections: [{ name: 'harness:identity', order: 0, text: 'hi' }] }, { session: agent.session, toolStep: fakeStep }, async () => ({ sections: [{ name: 'harness:identity', order: 0, text: 'hi' }] }))

  const result = await getJson(route(), '/dsh-prompt-swap/sections?session=s1&mode=ptc')
  assert.equal(result.status, 200)
  const previewCall = seen.find(item => item[PREVIEW] === true)
  assert.ok(previewCall !== undefined, '预览组装被调用')
  assert.equal(previewCall.toolStep, fakeStep, '预览复用真实轮次的 toolStep')
  assert.equal(previewCall.agent, agent)
  assert.equal(previewCall.session, agent.session)
  assert.equal(previewCall.scope, agent)
  assert.equal(result.value.sections[0].length, SDK.length, 'tools:sdk 不再被预览组装为空')
  rmSync(dir, { recursive: true, force: true })
})
