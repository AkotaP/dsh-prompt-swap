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


test('正则匹配：整段匹配不同服务器列表并还原捕获组', () => {
  const textFor = names => '## MCP resource servers\n\nUse list_mcp_resources, list_mcp_resource_templates, or read_mcp_resource with one of these names as the server argument: ' + JSON.stringify(names) + '.'
  const entry = {
    strategy: 'replace',
    blockRule: 'jsdoc',
    blocks: [{
      key: 'whole',
      sourceHash: '0000000000000000',
      match: { pattern: '^## MCP resource servers\\n\\nUse list_mcp_resources, list_mcp_resource_templates, or read_mcp_resource with one of these names as the server argument: (\\[.*\\])\\.$', flags: 's' },
      text: '## MCP 资源服务器\n\n使用 list_mcp_resources、list_mcp_resource_templates 或 read_mcp_resource，并将下列名称之一作为 server 参数：{{1}}。',
    }],
  }
  for (const names of [['unityMCP'], ['chrome-devtools', 'unityMCP']]) {
    const result = swapSection(textFor(names), entry)
    assert.equal(result.hit, 1)
    assert.equal(result.missed, 0)
    assert.ok(result.text.includes('server 参数：' + JSON.stringify(names) + '。'), result.text)
  }
})

test('正则匹配：命名捕获组与整块引用', () => {
  const entry = {
    strategy: 'replace',
    blockRule: 'whole',
    blocks: [{
      key: 'whole',
      sourceHash: '0000000000000000',
      match: { pattern: '(?<word>[a-z]+)-(?<num>\\d+)' },
      text: '{{word}}→{{num}}；原文 {{0}}',
    }],
  }
  const result = swapSection('abc-123', entry)
  assert.equal(result.hit, 1)
  assert.equal(result.text, 'abc→123；原文 abc-123')
})

test('正则不匹配算漂移，模板错误与非法正则单独报错', () => {
  const base = { strategy: 'replace', blockRule: 'jsdoc' }
  const drift = swapSection('hello world', { ...base, blocks: [{ key: 'whole', sourceHash: '0000000000000000', match: { pattern: '^hello$' }, text: '你好' }] })
  assert.equal(drift.missed, 1)
  assert.equal(drift.misses[0].reason, 'drift')
  assert.equal(drift.text, 'hello world')
  const template = swapSection('hello', { ...base, blocks: [{ key: 'whole', sourceHash: '0000000000000000', match: { pattern: 'hello' }, text: '你好 {{2}}' }] })
  assert.equal(template.misses[0].reason, 'template')
  const invalid = swapSection('hello', { ...base, blocks: [{ key: 'whole', sourceHash: '0000000000000000', match: { pattern: '(' }, text: '你好' }] })
  assert.equal(invalid.misses[0].reason, 'invalid-match')
})

test('主指纹与变体优先于正则匹配', () => {
  const hash = blockHash(splitBlocks('hello', { rule: 'whole' })[0])
  const entry = {
    strategy: 'replace',
    blockRule: 'whole',
    blocks: [{ key: 'whole', sourceHash: hash, match: { pattern: 'hello' }, text: '字面 {{1}}' }],
  }
  const result = swapSection('hello', entry)
  assert.equal(result.hit, 1)
  assert.equal(result.text, '字面 {{1}}', '主指纹命中时不渲染模板')
})
