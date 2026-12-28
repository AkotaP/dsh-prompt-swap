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
/** 模拟一次预览组装：优先用测试给的 systemPrompt 桩，否则从 lastSections / sessionSources 拼。 */
function fakePreview (lastSections, sessionSources, prompt) {
  return async (sessionId, mode) => {
    if (prompt !== undefined && typeof prompt.assemble === 'function') {
      const assembly = await prompt.assemble({ scope: {} })
      return {
        scope: 'preset',
        sections: (assembly.sections ?? []).map(section => ({
          name: section.name,
          order: section.order,
          retire: section.retire === true,
          text: typeof section.text === 'string' ? section.text : '',
        })),
      }
    }
    const own = typeof sessionId === 'string' && sessionId.length > 0 ? sessionSources.get(sessionId)?.get(mode) : undefined
    const map = own ?? lastSections.get(mode) ?? new Map()
    return {
      scope: own !== undefined ? 'agent' : 'preset',
      sections: [...map].map(([name, text], index) => ({ name, order: index, retire: false, text })),
    }
  }
}

function harness (dir, lastSections = new Map(), registry, prompt, readSources, sessionSources = new Map(), previewOf) {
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
  const status = createStatus({ threshold: 0.6 })
  const sessions = new Map([['s1', 'ptc']])
  const dispose = registerRoutes(ctx, { store, status, sessions, warn: () => {}, previewOf: previewOf ?? fakePreview(lastSections, sessionSources, prompt), lastSections, sessionSources, readSources, describeBlocks })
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

test('预览里没有这个段落时返回 404', async () => {
  const dir = tempDir('section-missing')
  const sections = new Map([['ptc', new Map([['tools:sdk', 'interface ToolArgsMap {\n  /** Read a file. */\n  read: {}\n}']])]])
  const { route, store, dispose } = harness(dir, sections)
  store.savePack('zh-ptc', { ...PACK, entries: {} })
  const res = response()
  await route.handler(request('/dsh-prompt-swap/section?mode=ptc&name=unknown%3Asection'), res)
  assert.equal(res.status, 404)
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
test('原文按会话隔离：别的会话的组装不覆盖本会话', async () => {
  const dir = tempDir('sources-session')
  const mine = new Map([['tools:sdk', 'interface ToolArgsMap {\n  /** 我的原文。 */\n  read: {}\n}']])
  const theirs = new Map([['tools:sdk', 'interface ToolArgsMap {\n  /** 别人的原文。 */\n  read: {}\n}']])
  const sessionSources = new Map([
    ['s1', new Map([['ptc', mine]])],
    ['s2', new Map([['ptc', theirs]])],
  ])
  const { route, dispose } = harness(dir, new Map([['ptc', theirs]]), undefined, undefined, undefined, sessionSources)

  const own = response()
  await route.handler(request('/dsh-prompt-swap/section?mode=ptc&name=tools:sdk&session=s1'), own)
  const ownBlock = JSON.parse(own.body).value.blocks.find(item => item.key === 'tool:read/desc')
  assert.ok(ownBlock.content.includes('我的原文'), '会话 s1 拿到自己的原文')

  const other = response()
  await route.handler(request('/dsh-prompt-swap/section?mode=ptc&name=tools:sdk&session=s2'), other)
  const otherBlock = JSON.parse(other.body).value.blocks.find(item => item.key === 'tool:read/desc')
  assert.ok(otherBlock.content.includes('别人的原文'))

  const anonymous = response()
  await route.handler(request('/dsh-prompt-swap/section?mode=ptc&name=tools:sdk'), anonymous)
  assert.ok(JSON.parse(anonymous.body).value.blocks.some(item => item.content.includes('别人的原文')), '不带会话时退回预设维度')
  dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('/missed 返回状态里记录的未命中块详情', async () => {
  const dir = tempDir('missed-status')
  const { route, store, status, dispose } = harness(dir)
  store.savePack('zh-ptc', PACK)
  store.setActive('zh-ptc')
  status.recordRun('ptc', 'zh-ptc', {
    hit: 223,
    missed: 1,
    absent: 27,
    hitChars: 978,
    declaredChars: 1000,
    missedBlocks: [{ section: 'tools:sdk', key: 'tool:glob/param:pattern', reason: 'drift', declaredHash: '29f9f01645c59b5d', currentHash: '6e323c05b6b7ad01' }],
  }, 's1')
  const res = response()
  await route.handler(request('/dsh-prompt-swap/missed?session=s1'), res)
  assert.equal(res.status, 200)
  const value = JSON.parse(res.body).value
  assert.equal(value.source, 'status')
  assert.equal(value.blocks.length, 1)
  assert.equal(value.blocks[0].section, 'tools:sdk')
  assert.equal(value.blocks[0].key, 'tool:glob/param:pattern')
  assert.equal(value.blocks[0].currentHash, '6e323c05b6b7ad01')
  dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('/missed 在旧状态缺块详情时实时对照预览原文', async () => {
  const dir = tempDir('missed-live')
  const source = "interface ToolArgsMap {\n  /** Read a file. */\n  read: {}\n}"
  const sections = new Map([['tools:sdk', source]])
  const pack = {
    schemaVersion: 1,
    id: 'zh-ptc',
    presets: ['ptc'],
    entries: { 'tools:sdk': { strategy: 'replace', blockRule: 'jsdoc', blocks: [{ key: 'tool:read/desc', sourceHash: '0000000000000000', text: '读取。' }] } },
  }
  const { route, store, status, dispose } = harness(dir, new Map([['ptc', sections]]))
  store.savePack('zh-ptc', pack)
  store.setActive('zh-ptc')
  status.recordRun('ptc', 'zh-ptc', { hit: 0, missed: 1, absent: 0, hitChars: 0, declaredChars: 100 }, 's1')
  const res = response()
  await route.handler(request('/dsh-prompt-swap/missed?session=s1'), res)
  const value = JSON.parse(res.body).value
  assert.equal(value.source, 'live')
  assert.equal(value.blocks.length, 1)
  assert.equal(value.blocks[0].section, 'tools:sdk')
  assert.equal(value.blocks[0].key, 'tool:read/desc')
  assert.equal(value.blocks[0].reason, 'drift')
  assert.equal(value.blocks[0].declaredHash, '0000000000000000')
  assert.equal(value.blocks[0].currentHash, describeBlocks(source, 'jsdoc').find(item => item.key === 'tool:read/desc').hash)
  dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('/missed 实时对照时报告预览空段落', async () => {
  const dir = tempDir('missed-empty')
  const sections = new Map([['tools:sdk', '']])
  const pack = {
    schemaVersion: 1,
    id: 'zh-ptc',
    presets: ['ptc'],
    entries: { 'tools:sdk': { strategy: 'replace', blockRule: 'jsdoc', blocks: [{ key: 'tool:read/desc', sourceHash: '0000000000000000', text: '读取。' }] } },
  }
  const { route, store, status, dispose } = harness(dir, new Map([['ptc', sections]]))
  store.savePack('zh-ptc', pack)
  store.setActive('zh-ptc')
  status.recordRun('ptc', 'zh-ptc', { hit: 0, missed: 1, absent: 0, hitChars: 0, declaredChars: 100 }, 's1')
  const res = response()
  await route.handler(request('/dsh-prompt-swap/missed?session=s1'), res)
  const value = JSON.parse(res.body).value
  assert.equal(value.source, 'live')
  assert.deepEqual(value.blocks, [])
  assert.deepEqual(value.emptySections, ['tools:sdk'])
  dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('导出在预览段落为空时给出提示，并带上状态里的未命中摘要', async () => {
  const dir = tempDir('export-empty')
  const sections = new Map([['tools:sdk', '']])
  const { route, store, status, dispose } = harness(dir, new Map([['ptc', sections]]))
  store.savePack('zh-ptc', PACK)
  status.recordRun('ptc', 'zh-ptc', {
    hit: 0,
    missed: 1,
    absent: 0,
    hitChars: 0,
    declaredChars: 100,
    missedBlocks: [{ section: 'tools:sdk', key: 'tool:read/desc', reason: 'drift', declaredHash: 'abc', currentHash: 'def' }],
  }, 's1')
  const res = response()
  await route.handler(request('/dsh-prompt-swap/export?id=zh-ptc&mode=ptc&session=s1'), res)
  assert.equal(res.status, 200)
  assert.ok(res.body.includes('预览组装返回空段落'), res.body)
  assert.ok(res.body.includes('逐块列出'), res.body)
  assert.ok(res.body.includes('最近一轮真实统计'), res.body)
  assert.ok(res.body.includes('tool:read/desc'), res.body)
  assert.ok(res.body.includes('def'), res.body)
  dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('/section 标注当前预览预设是否在包生效范围内', async () => {
  const dir = tempDir('section-applies')
  const source = "interface ToolArgsMap {\n  /** Read a file. */\n  read: {}\n}"
  const table = new Map([['tools:sdk', source]])
  const sections = new Map([['chat', table], ['ptc', table]])
  const { route, store, dispose } = harness(dir, sections)
  store.savePack('zh-ptc', PACK)
  store.setActive('zh-ptc')

  const chat = response()
  await route.handler(request('/dsh-prompt-swap/section?mode=chat&name=tools%3Asdk'), chat)
  assert.equal(JSON.parse(chat.body).value.applies, false)
  const ptc = response()
  await route.handler(request('/dsh-prompt-swap/section?mode=ptc&name=tools%3Asdk'), ptc)
  assert.equal(JSON.parse(ptc.body).value.applies, true)
  dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('对照 Markdown 对未生效预设不报未命中', () => {
  const source = "interface ToolArgsMap {\n  /** Read a file. */\n  read: {}\n}"
  const markdown = comparisonMarkdown({ ...PACK, presets: ['ptc'] }, 'chat', new Map([['tools:sdk', source]]))
  assert.ok(markdown.includes('不对预设'), markdown)
  assert.ok(markdown.includes('未生效'), markdown)
  assert.ok(!markdown.includes('未命中'), markdown)
})

test('导出对未生效预设给出提示而不标未命中', async () => {
  const dir = tempDir('export-not-applied')
  const source = "interface ToolArgsMap {\n  /** Read a file. */\n  read: {}\n}"
  const table = new Map([['tools:sdk', source]])
  const sections = new Map([['chat', table], ['ptc', table]])
  const { route, store, dispose } = harness(dir, sections)
  store.savePack('zh-ptc', PACK)
  const res = response()
  await route.handler(request('/dsh-prompt-swap/export?id=zh-ptc&mode=chat'), res)
  assert.equal(res.status, 200)
  assert.ok(res.body.includes('不对预设'), res.body)
  assert.ok(res.body.includes('未生效'), res.body)
  assert.ok(!res.body.includes('状态：未命中'), res.body)
  dispose()
  rmSync(dir, { recursive: true, force: true })
})


test('块详情按正则整段匹配判定命中并渲染模板', async () => {
  const dir = tempDir('pattern-hit')
  const source = '## MCP resource servers\n\nUse list_mcp_resources, list_mcp_resource_templates, or read_mcp_resource with one of these names as the server argument: ["unityMCP"].'
  const sections = new Map([['mcp-resource-servers', source]])
  const { route, store, dispose } = harness(dir, new Map([['ptc', sections]]))
  store.savePack('zh-ptc', {
    schemaVersion: 1,
    id: 'zh-ptc',
    presets: ['ptc'],
    entries: {
      'mcp-resource-servers': {
        strategy: 'replace',
        blockRule: 'whole',
        blocks: [{
          key: 'whole',
          sourceHash: '0000000000000000',
          match: { pattern: '^## MCP resource servers\\n\\nUse list_mcp_resources, list_mcp_resource_templates, or read_mcp_resource with one of these names as the server argument: (\\[.*\\])\\.$' },
          text: '## MCP 资源服务器\n\n使用 list_mcp_resources、list_mcp_resource_templates 或 read_mcp_resource，并将下列名称之一作为 server 参数：{{1}}。',
        }],
      },
    },
  })
  store.setActive('zh-ptc')
  const res = response()
  await route.handler(request('/dsh-prompt-swap/section?mode=ptc&name=mcp-resource-servers'), res)
  const value = JSON.parse(res.body).value
  const block = value.blocks.find(item => item.key === 'whole')
  assert.equal(block.hit, true)
  assert.equal(block.matchedBy, 'pattern')
  assert.ok(block.text.includes('server 参数：["unityMCP"]。'), block.text)
  dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('对照 Markdown 标注正则命中与实际译文', () => {
  const pack = {
    id: 'zh-ptc',
    entries: {
      x: {
        strategy: 'replace',
        blockRule: 'whole',
        blocks: [{ key: 'whole', sourceHash: '0000000000000000', match: { pattern: '(?<word>[a-z]+)-(?<num>\\d+)' }, text: '{{word}}→{{num}}' }],
      },
    },
  }
  const markdown = comparisonMarkdown(pack, 'ptc', new Map([['x', 'abc-123']]))
  assert.ok(markdown.includes('命中（正则）'), markdown)
  assert.ok(markdown.includes('实际生效：abc→123'), markdown)
  assert.ok(markdown.includes('正则匹配：'), markdown)
})
