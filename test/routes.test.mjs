import assert from 'node:assert/strict'
import { mkdirSync, rmSync } from 'node:fs'
import { Readable } from 'node:stream'
import { join } from 'node:path'
import test from 'node:test'
import { describeBlocks } from '../lib/swap.js'
import { comparisonMarkdown, mergeBlocks, registerRoutes } from '../lib/routes.js'
import { createStatus } from '../lib/status.js'
import { createStore } from '../lib/storage.js'

function tempDir (name) {
  const dir = join(process.cwd(), '.tmp', `${name}-${process.pid}-${Date.now()}`)
  mkdirSync(join(dir, 'packs'), { recursive: true })
  return dir
}

/** 造一个能捕获路由注册的 webServer。 */
function harness (dir, lastSections = new Map(), registry, prompt, readSources) {
  let route
  const ctx = {
    get: (name) => {
      if (name === 'webServer') return { register: (value) => { route = value; return () => {} } }
      if (name === 'agentPresets') return registry
      if (name === 'systemPrompt') return prompt
      return undefined
    },
  }
  const store = createStore(dir)
  store.refresh()
  const status = createStatus(dir, { debounceMs: 1, threshold: 0.6 })
  const sessions = new Map([['s1', 'ptc']])
  const dispose = registerRoutes(ctx, { store, status, sessions, warn: () => {}, lastSections, readSources, describeBlocks })
  return { route, dispose, store, status }
}

/** 造一个最小的请求对象（GET 无体、PUT 有体）。 */
function request (url, method = 'GET', payload, address = '127.0.0.1') {
  const base = Readable.from(payload === undefined ? [] : [Buffer.from(JSON.stringify(payload))])
  base.socket = { remoteAddress: address }
  base.headers = { host: '127.0.0.1:8903' }
  base.method = method
  base.url = url
  return base
}

/** 造一个记录响应的对象。 */
function response () {
  const out = { status: 0, headers: {}, body: '', writeHead (status, headers) { this.status = status; this.headers = headers }, end (body) { this.body = body === undefined ? '' : body } }
  return out
}

const PACK = {
  schemaVersion: 1,
  id: 'zh-ptc',
  kind: 'localize',
  label: 'PTC 中文',
  presets: ['ptc'],
  entries: { 'tools:sdk': { strategy: 'merge', blockRule: 'jsdoc', blocks: [{ key: 'tool:read/desc', sourceHash: 'abc', text: '读取。' }] } },
}

test('health 与 status 返回 JSON 外壳', async () => {
  const dir = tempDir('routes')
  const { route, dispose } = harness(dir)
  assert.equal(route.kind, 'prefix')
  assert.equal(route.path, '/dsh-prompt-swap')
  assert.equal(route.auth, 'anonymous')

  const health = response()
  await route.handler(request('/dsh-prompt-swap/health'), health)
  assert.equal(health.status, 200)
  assert.equal(JSON.parse(health.body).ok, true)

  const status = response()
  await route.handler(request('/dsh-prompt-swap/status?session=s1'), status)
  assert.equal(status.status, 200)
  assert.equal(JSON.parse(status.body).value.mode, 'ptc')
  dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('非 loopback 请求一律 403', async () => {
  const dir = tempDir('forbidden')
  const { route, dispose } = harness(dir)
  const res = response()
  await route.handler(request('/dsh-prompt-swap/health', 'GET', undefined, '10.0.0.8'), res)
  assert.equal(res.status, 403)
  dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('PUT 导入包、GET 读回、DELETE 删除并停用', async () => {
  const dir = tempDir('crud')
  const { route, dispose } = harness(dir)
  const put = response()
  await route.handler(request('/dsh-prompt-swap/pack?id=zh-ptc', 'PUT', PACK), put)
  assert.equal(put.status, 200)

  const get = response()
  await route.handler(request('/dsh-prompt-swap/pack?id=zh-ptc'), get)
  assert.equal(JSON.parse(get.body).value.id, 'zh-ptc')

  const bind = response()
  await route.handler(request('/dsh-prompt-swap/active', 'POST', { packId: 'zh-ptc' }), bind)
  assert.equal(JSON.parse(bind.body).value.active, 'zh-ptc')

  const del = response()
  await route.handler(request('/dsh-prompt-swap/pack?id=zh-ptc', 'DELETE'), del)
  assert.equal(del.status, 200)

  const list = response()
  await route.handler(request('/dsh-prompt-swap/packs'), list)
  assert.equal(JSON.parse(list.body).value.active, null)

  const after = response()
  await route.handler(request('/dsh-prompt-swap/pack?id=zh-ptc'), after)
  assert.equal(after.status, 404)
  dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('POST /rename 改名并改写绑定', async () => {
  const dir = tempDir('rename-route')
  const { route, store, dispose } = harness(dir)
  store.savePack('zh-ptc', PACK)
  store.setActive('zh-ptc')
  const res = response()
  await route.handler(request('/dsh-prompt-swap/rename', 'POST', { from: 'zh-ptc', to: 'zh-ptc-v2' }), res)
  assert.equal(res.status, 200)
  assert.equal(JSON.parse(res.body).value.to, 'zh-ptc-v2')
  const packs = response()
  await route.handler(request('/dsh-prompt-swap/packs'), packs)
  const value = JSON.parse(packs.body).value
  assert.deepEqual(value.packs.map(pack => pack.id), ['zh-ptc-v2'])
  assert.equal(value.active, 'zh-ptc-v2')
  dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('POST /probe 主动探测段落名，不覆盖已有正文', async () => {
  const dir = tempDir('probe')
  const registry = { async acquireScope () { return { key: {}, async [Symbol.asyncDispose] () {} } } }
  const prompt = { async assemble () { return { sections: [
    { name: 'harness:identity', order: -1000, text: 'Hello' },
    { name: 'tools:sdk', order: 5000, text: '' },
  ] } } }
  const { route, dispose } = harness(dir, new Map(), registry, prompt)
  const res = response()
  await route.handler(request('/dsh-prompt-swap/probe', 'POST', { mode: 'ptc' }), res)
  assert.equal(res.status, 200)
  const value = JSON.parse(res.body).value
  assert.equal(value.sections, 2)
  assert.equal(value.withText, 1)

  const list = response()
  await route.handler(request('/dsh-prompt-swap/sections?mode=ptc'), list)
  assert.deepEqual(JSON.parse(list.body).value.sections.map(section => section.name), ['harness:identity', 'tools:sdk'])
  dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('section 返回段落块，包内没有条目时用原文块', async () => {
  const dir = tempDir('section')
  const sections = new Map([['ptc', new Map([
    ['tools:sdk', 'interface ToolArgsMap {\n  /** Read a file. */\n  read: {}\n}'],
  ])]])
  const { route, store, dispose } = harness(dir, sections)
  store.savePack('zh-ptc', { ...PACK, entries: { 'tools:sdk': { strategy: 'replace', blockRule: 'jsdoc', blocks: [] } } })
  const res = response()
  await route.handler(request('/dsh-prompt-swap/section?mode=ptc&name=tools%3Asdk'), res)
  assert.equal(res.status, 200)
  const value = JSON.parse(res.body).value
  assert.equal(value.sourceAvailable, true)
  assert.ok(value.blocks.length >= 2)
  dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('section 在没有实时原文时回退到缓存', async () => {
  const dir = tempDir('section-cache')
  const source = 'interface ToolArgsMap {\n  /** Read a file from disk. */\n  read: {}\n}'
  const readSources = (mode) => mode === 'ptc' ? new Map([['tools:sdk', source]]) : undefined
  const { route, store, dispose } = harness(dir, new Map(), undefined, undefined, readSources)
  store.savePack('zh-ptc', { ...PACK, entries: {} })
  const res = response()
  await route.handler(request('/dsh-prompt-swap/section?mode=ptc&name=tools%3Asdk'), res)
  assert.equal(res.status, 200)
  const value = JSON.parse(res.body).value
  assert.equal(value.sourceAvailable, true)
  assert.ok(value.blocks.length >= 2)
  assert.ok(value.blocks[0].content.length > 0)
  dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('presets 路由列出全部预设、默认标记与当前绑定', async () => {
  const dir = tempDir('presets')
  const registry = {
    remoteExportList: async () => ({
      presets: [
        { id: 'standard', name: '标准', isDefault: false },
        { id: 'ptc', name: 'PTC', description: 'code mode', isDefault: true },
      ],
    }),
  }
  const { route, store, dispose } = harness(dir, new Map(), registry)
  store.setActive('zh-ptc')
  const res = response()
  await route.handler(request('/dsh-prompt-swap/presets?session=s1'), res)
  assert.equal(res.status, 200)
  const value = JSON.parse(res.body).value
  assert.deepEqual(value.presets.map(row => row.id), ['standard', 'ptc'])
  assert.equal(value.presets[1].isDefault, true)
  assert.equal(value.presets[1].description, 'code mode')
  assert.equal(value.mode, 'ptc')
  assert.equal(value.active, 'zh-ptc')
  assert.equal(value.unavailable, undefined)
  dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('没有 agentPresets 服务时返回空清单并说明原因', async () => {
  const dir = tempDir('presets-none')
  const { route, dispose } = harness(dir)
  const res = response()
  await route.handler(request('/dsh-prompt-swap/presets'), res)
  const value = JSON.parse(res.body).value
  assert.deepEqual(value.presets, [])
  assert.ok(typeof value.unavailable === 'string' && value.unavailable.length > 0)
  dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('导出 Markdown 时带上块键与命中状态', async () => {
  const dir = tempDir('export')
  const sections = new Map([['tools:sdk', 'interface ToolArgsMap {\n  /** Read a file. */\n  read: {}\n}']])
  const { route, store, dispose } = harness(dir, new Map([['ptc', sections]]))
  store.savePack('zh-ptc', PACK)
  const res = response()
  await route.handler(request('/dsh-prompt-swap/export?id=zh-ptc&mode=ptc'), res)
  assert.equal(res.status, 200)
  assert.ok(res.body.includes('tool:read/desc'))
  assert.ok(res.body.includes('未命中'))
  assert.ok(res.body.includes('包内主译文'))
  dispose()
  rmSync(dir, { recursive: true, force: true })
})
test('块详情按变体指纹判定命中', async () => {
  const dir = tempDir('variant-hit')
  const source = "interface ToolArgsMap {\n  /** Read a file. */\n  read: {}\n}"
  const hash = describeBlocks(source, 'jsdoc').find(item => item.key === 'tool:read/desc').hash
  const sections = new Map([['tools:sdk', source]])
  const { route, store, dispose } = harness(dir, new Map([['ptc', sections]]))
  store.savePack('zh-ptc', {
    schemaVersion: 1,
    id: 'zh-ptc',
    presets: ['ptc'],
    entries: {
      'tools:sdk': {
        strategy: 'replace',
        blockRule: 'jsdoc',
        blocks: [{
          key: 'tool:read/desc',
          sourceHash: '0000000000000000',
          text: '旧状态译文。',
          variants: [{ sourceHash: hash, text: '变体译文。' }],
        }],
      },
    },
  })
  store.setActive('zh-ptc')
  const res = response()
  await route.handler(request('/dsh-prompt-swap/section?mode=ptc&name=tools:sdk'), res)
  const value = JSON.parse(res.body).value
  const block = value.blocks.find(item => item.key === 'tool:read/desc')
  assert.equal(block.hit, true, '变体指纹对上当前原文就算命中')
  assert.equal(block.matchedBy, 'variant')
  assert.equal(block.text, '变体译文。')
  assert.deepEqual(block.variants.map(item => item.sourceHash), [hash])
  dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('mergeBlocks：变体与主指纹都不符时仍算未命中', () => {
  const source = "interface ToolArgsMap {\n  /** Read a file. */\n  read: {}\n}"
  const merged = mergeBlocks({
    strategy: 'replace',
    blockRule: 'jsdoc',
    blocks: [{ key: 'tool:read/desc', sourceHash: 'ffffffffffffffff', text: '旧译文。', variants: [{ sourceHash: 'eeeeeeeeeeeeeeee', text: '另一个状态。' }] }],
  }, source, 'jsdoc')
  const block = merged.find(item => item.key === 'tool:read/desc')
  assert.equal(block.hit, false)
  assert.equal(block.matchedBy, '')
  assert.equal(block.text, '旧译文。')
  assert.equal(block.variants.length, 1)
})

test('对照 Markdown 标注变体命中', () => {
  const source = "interface ToolArgsMap {\n  /** Read a file. */\n  read: {}\n}"
  const hash = describeBlocks(source, 'jsdoc').find(item => item.key === 'tool:read/desc').hash
  const pack = {
    id: 'zh-ptc',
    entries: {
      'tools:sdk': {
        strategy: 'replace',
        blockRule: 'jsdoc',
        blocks: [{ key: 'tool:read/desc', sourceHash: 'ffffffffffffffff', text: '旧译文。', variants: [{ sourceHash: hash, text: '变体译文。' }] }],
      },
    },
  }
  const markdown = comparisonMarkdown(pack, 'ptc', new Map([['tools:sdk', source]]))
  assert.ok(markdown.includes('命中（变体）'), markdown)
  assert.ok(markdown.includes('实际生效：变体译文。'), markdown)
  assert.ok(markdown.includes('变体：\u0060' + hash + '\u0060'))
})
test('status 带会话时只看该会话自己的记录', async () => {
  const dir = tempDir('status-session-route')
  const { route, status, dispose } = harness(dir)
  status.recordRun('ptc', 'ptc', { hit: 1, missed: 0, absent: 0, hitChars: 10, declaredChars: 10 }, 's1')
  const mine = response()
  await route.handler(request('/dsh-prompt-swap/status?session=s1'), mine)
  const value = JSON.parse(mine.body).value
  assert.equal(value.state, 'ok')
  assert.equal(value.sessionId, 's1')

  const other = response()
  await route.handler(request('/dsh-prompt-swap/status?session=s2'), other)
  const stale = JSON.parse(other.body).value
  assert.equal(stale.state, 'none', '别的会话拿不到 s1 的 ok')
  dispose()
  rmSync(dir, { recursive: true, force: true })
})