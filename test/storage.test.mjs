import assert from 'node:assert/strict'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { createStore, normalizePack, packApplies } from '../lib/storage.js'

function tempDir (name) {
  const dir = join(process.cwd(), '.tmp', `${name}-${process.pid}-${Date.now()}`)
  mkdirSync(join(dir, 'packs'), { recursive: true })
  return dir
}

const PACK = {
  schemaVersion: 1,
  id: 'zh-ptc',
  kind: 'localize',
  label: 'PTC 中文',
  dshVersion: '0.2.3-alpha.4',
  presets: ['ptc'],
  entries: { 'tools:sdk': { strategy: 'merge', blockRule: 'jsdoc', blocks: [{ key: 'tool:read/desc', sourceHash: 'abc', text: '读取。' }] } },
}

test('包保存后能读回，同一时间只有一个起效包', () => {
  const dir = tempDir('store')
  const store = createStore(dir)
  store.refresh()
  store.savePack('zh-ptc', PACK)
  store.savePack('zh-std', { ...PACK, id: 'zh-std', presets: ['standard'] })
  assert.equal(store.getActive(), null)
  store.setActive('zh-ptc')
  const store2 = createStore(dir)
  store2.refresh()
  assert.deepEqual(store2.listPacks().map(pack => pack.id), ['zh-ptc', 'zh-std'])
  assert.equal(store2.getActive(), 'zh-ptc')
  assert.deepEqual(store2.pack('zh-ptc').presets, ['ptc'])
  assert.equal(packApplies(store2.pack('zh-ptc'), 'ptc'), true)
  assert.equal(packApplies(store2.pack('zh-ptc'), 'standard'), false)
  store2.setActive('zh-std')
  assert.equal(store2.getActive(), 'zh-std')
  store2.setActive(null)
  assert.equal(store2.getActive(), null)
  rmSync(dir, { recursive: true, force: true })
})

test('删除起效包会同时停用', () => {
  const dir = tempDir('delete')
  const store = createStore(dir)
  store.savePack('zh-ptc', PACK)
  store.setActive('zh-ptc')
  store.deletePack('zh-ptc')
  assert.equal(store.pack('zh-ptc'), undefined)
  assert.equal(store.getActive(), null)
  rmSync(dir, { recursive: true, force: true })
})

test('改名会改写包 id 并把起效指针一起指过去', () => {
  const dir = tempDir('rename')
  const store = createStore(dir)
  store.savePack('zh-ptc', PACK)
  store.setActive('zh-ptc')
  const renamed = store.renamePack('zh-ptc', 'zh-ptc-v2')
  assert.equal(renamed.id, 'zh-ptc-v2')
  assert.equal(store.pack('zh-ptc'), undefined)
  assert.ok(store.pack('zh-ptc-v2'))
  assert.equal(store.getActive(), 'zh-ptc-v2')
  assert.throws(() => store.renamePack('zh-ptc-v2', 'zh-ptc-v2'))
  rmSync(dir, { recursive: true, force: true })
})

test('结构不合法的包被拒绝，且不影响其它包', () => {
  assert.ok(normalizePack('x', { entries: {} }).pack)
  assert.ok(normalizePack('x', { entries: 'nope' }).error)
  assert.ok(normalizePack('x', null).error)
  assert.throws(() => {
    const store = createStore(tempDir('bad'))
    store.refresh()
    store.savePack('bad', { entries: 1 })
  })
})
test('保存包时保留变体并丢掉空变体', () => {
  const normalized = normalizePack('zh-ptc', {
    entries: {
      'tools:sdk': {
        strategy: 'replace',
        blocks: [{
          key: 'tool:read/desc',
          sourceHash: 'aaaa',
          text: '主译文。',
          variants: [
            { sourceHash: 'bbbb', text: '变体译文。' },
            { sourceHash: '', text: '没有指纹，丢弃' },
            { sourceHash: 'cccc', text: '' },
          ],
        }],
      },
    },
  })
  assert.equal(normalized.error, undefined)
  const block = normalized.pack.entries['tools:sdk'].blocks[0]
  assert.deepEqual(block.variants, [{ sourceHash: 'bbbb', text: '变体译文。' }])
  assert.equal(block.sourceHash, 'aaaa', '主指纹不受变体影响')
})

test('起效包保存后能从磁盘读回变体', () => {
  const dir = tempDir('variants')
  const store = createStore(dir)
  store.refresh()
  store.savePack('zh-variant', {
    schemaVersion: 1,
    id: 'zh-variant',
    presets: ['ptc'],
    entries: {
      'plan:status': {
        strategy: 'replace',
        blockRule: 'whole',
        blocks: [{ key: 'whole', sourceHash: 'on', text: '计划模式已开启。', variants: [{ sourceHash: 'off', text: '计划模式已关闭。' }] }],
      },
    },
  })
  const reloaded = createStore(dir)
  reloaded.refresh()
  const block = reloaded.pack('zh-variant').entries['plan:status'].blocks[0]
  assert.deepEqual(block.variants, [{ sourceHash: 'off', text: '计划模式已关闭。' }])
  rmSync(dir, { recursive: true, force: true })
})


test('保存包时保留并校验 match 正则', () => {
  const ok = normalizePack('zh-ptc', {
    entries: {
      'mcp-resource-servers': {
        strategy: 'replace',
        blockRule: 'whole',
        blocks: [{ key: 'whole', sourceHash: '', match: { pattern: '^a(.*)$', flags: 'gs' }, text: '译文 {{1}}' }],
      },
      other: { blocks: [{ key: 'whole', sourceHash: 'x', match: 'abc', text: 'y' }] },
    },
  })
  assert.equal(ok.error, undefined)
  assert.deepEqual(ok.pack.entries['mcp-resource-servers'].blocks[0].match, { pattern: '^a(.*)$', flags: 's' })
  assert.deepEqual(ok.pack.entries.other.blocks[0].match, { pattern: 'abc' })
  const bad = normalizePack('zh-ptc', { entries: { s: { blocks: [{ key: 'whole', sourceHash: '', match: { pattern: '(' }, text: 'y' }] } } })
  assert.ok(bad.error && bad.error.includes('正则无效'))
  const empty = normalizePack('zh-ptc', { entries: { s: { blocks: [{ key: 'whole', sourceHash: '', match: { pattern: '' }, text: 'y' }] } } })
  assert.ok(empty.error)
})
