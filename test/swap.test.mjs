import assert from 'node:assert/strict'
import test from 'node:test'
import { blockHash, splitBlocks } from '../lib/chunk.js'
import { swapSection } from '../lib/swap.js'

const SDK = "## Writing code for run_code\n\n`run_code` takes two required arguments: `code` and `description`.\n\nProgram-only SDK bindings:\n\n```ts\ntype JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }\n\ndeclare class Image { private constructor(); readonly attachmentId: string; }\ndeclare function inspect(...values: unknown[]): void;\n\ninterface ToolArgsMap {\n  /** Read a file from disk. */\n  read: {\n    /** Absolute path to read. */\n    file_path: string;\n    /** Line offset to start from. */\n    offset?: number;\n  };\n  /** Run a shell command. */\n  bash: {\n    /** The command to execute. */\n    command: string;\n  };\n}\n\ninterface ToolOutputMap {\n  read: { content: string };\n}\n\ntype ToolName = keyof ToolOutputMap\n```"
const blocks = splitBlocks(SDK)
const byKey = new Map(blocks.map(block => [block.key, block]))

function entryWith (key, text, strategy = 'replace') {
  return { strategy, blockRule: 'jsdoc', blocks: [{ key, sourceHash: blockHash(byKey.get(key)), text }] }
}

test('指纹一致时替换块正文', () => {
  const result = swapSection(SDK, entryWith('tool:read/desc', '从磁盘读取文件。'))
  assert.equal(result.changed, true)
  assert.equal(result.hit, 1)
  assert.ok(result.text.includes('/** 从磁盘读取文件。 */'))
  assert.ok(!result.text.includes('/** Read a file from disk. */'))
  assert.ok(result.text.includes('interface ToolArgsMap'))
})

test('指纹不一致时回退原文并计未命中', () => {
  const entry = entryWith('tool:read/desc', '不应出现')
  entry.blocks[0].sourceHash = '0000000000000000'
  const result = swapSection(SDK, entry)
  assert.equal(result.changed, false)
  assert.equal(result.hit, 0)
  assert.equal(result.missed, 1)
  assert.deepEqual(result.misses, [{
    key: 'tool:read/desc',
    reason: 'drift',
    declaredHash: '0000000000000000',
    currentHash: blockHash(byKey.get('tool:read/desc')),
  }])
  assert.equal(result.text, SDK)
})

test('空译文视为未配置，不计未命中；缺失与超长仍回退', () => {
  const entry = {
    strategy: 'replace',
    blocks: [
      { key: 'tool:missing/desc', sourceHash: 'x', text: 'x' },
      { key: 'tool:read/desc', sourceHash: blockHash(byKey.get('tool:read/desc')), text: '   ' },
      { key: 'tool:read/param:offset', sourceHash: blockHash(byKey.get('tool:read/param:offset')), text: 'x'.repeat(400) },
    ],
  }
  const result = swapSection(SDK, entry)
  assert.equal(result.changed, false)
  assert.equal(result.missed, 1, '只有真正的漂移/超长算未命中')
  assert.equal(result.absent, 1, '原文里没有的块按「不适用」单独计数')
  assert.deepEqual(result.misses.map(item => item.reason), ['absent', 'too-long'])
  assert.equal(result.declaredChars, byKey.get('tool:read/param:offset').content.length)
})

test('缺席块不影响覆盖率与状态', () => {
  const entry = {
    strategy: 'replace',
    blocks: [
      { key: 'tool:read/desc', sourceHash: blockHash(byKey.get('tool:read/desc')), text: '读取。' },
      { key: 'tool:does-not-exist/desc', sourceHash: 'x', text: '不存在。' },
    ],
  }
  const result = swapSection(SDK, entry)
  assert.equal(result.hit, 1)
  assert.equal(result.missed, 0)
  assert.equal(result.absent, 1)
  assert.equal(result.hitChars, result.declaredChars)
})

test('同一段落的不同原文变体各自带译文', () => {
  const block = byKey.get('tool:read/desc')
  const entry = {
    strategy: 'replace',
    blocks: [{
      key: 'tool:read/desc',
      sourceHash: '0000000000000000',
      text: '主译文。',
      variants: [{ sourceHash: blockHash(block), text: '变体译文。' }],
    }],
  }
  const result = swapSection(SDK, entry)
  assert.equal(result.hit, 1)
  assert.equal(result.missed, 0)
  assert.ok(result.text.includes('/** 变体译文。 */'))
})

test('段落为空时所有块视为不适用，不计未命中', () => {
  const entry = { strategy: 'replace', blocks: [
    { key: 'whole', sourceHash: 'whatever', text: '开启计划模式后的中文说明。' },
  ] }
  const result = swapSection('', entry)
  assert.equal(result.changed, false)
  assert.equal(result.hit, 0)
  assert.equal(result.missed, 0)
  assert.equal(result.absent, 1)
})

test('全部块都为空时不算未命中，覆盖率视为完整', () => {
  const entry = {
    strategy: 'replace',
    blocks: [
      { key: 'tool:read/desc', sourceHash: blockHash(byKey.get('tool:read/desc')), text: '' },
      { key: 'tool:bash/desc', sourceHash: '0000000000000000', text: '  ' },
    ],
  }
  const result = swapSection(SDK, entry)
  assert.equal(result.changed, false)
  assert.equal(result.hit, 0)
  assert.equal(result.missed, 0)
  assert.equal(result.declaredChars, 0)
})

test('同一段落的多个块一起替换，互不破坏偏移', () => {
  const entry = {
    strategy: 'replace',
    blocks: [
      { key: 'tool:read/param:file_path', sourceHash: blockHash(byKey.get('tool:read/param:file_path')), text: '绝对路径。' },
      { key: 'tool:read/param:offset', sourceHash: blockHash(byKey.get('tool:read/param:offset')), text: '起始行偏移。' },
    ],
  }
  const result = swapSection(SDK, entry)
  assert.equal(result.hit, 2)
  assert.ok(result.text.includes('/** 绝对路径。 */\n    file_path: string;'))
  assert.ok(result.text.includes('/** 起始行偏移。 */\n    offset?: number;'))
})

test('覆盖率只统计包里声明且找到的块', () => {
  const entry = {
    strategy: 'replace',
    blocks: [
      { key: 'tool:read/desc', sourceHash: blockHash(byKey.get('tool:read/desc')), text: '读取。' },
      { key: 'tool:bash/desc', sourceHash: '0000000000000000', text: '执行。' },
    ],
  }
  const result = swapSection(SDK, entry)
  assert.equal(result.hitChars, byKey.get('tool:read/desc').content.length)
  assert.equal(result.declaredChars, result.hitChars + byKey.get('tool:bash/desc').content.length)
  assert.ok(result.hitChars < result.declaredChars)
})

test('新 PTC 格式的纯文本工具说明与参数注释一起替换', () => {
  const text = [
    '## Preamble',
    '',
    'Available `run_code` tool `read`:',
    '',
    'Read a file.',
    '```ts',
    'tools.read: (args: {',
    '  /** Path. */',
    '  path: string;',
    '}) => Promise<string>',
    '```',
  ].join('\n')
  const blocks = new Map(splitBlocks(text).map(block => [block.key, block]))
  const entry = {
    strategy: 'merge',
    blockRule: 'jsdoc',
    blocks: [
      { key: 'tool:read/desc', sourceHash: blockHash(blocks.get('tool:read/desc')), text: '读取文件。' },
      { key: 'tool:read/param:path', sourceHash: blockHash(blocks.get('tool:read/param:path')), text: '路径。' },
    ],
  }
  const result = swapSection(text, entry)
  assert.equal(result.hit, 2)
  assert.equal(result.missed, 0)
  assert.ok(result.text.includes('Available `run_code` tool `read`:\n\n读取文件。\n```ts'))
  assert.ok(result.text.includes('/** 路径。 */\n  path: string;'))
})
