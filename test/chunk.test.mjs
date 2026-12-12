import assert from 'node:assert/strict'
import test from 'node:test'
import { blockHash, renderBlock, splitBlocks } from '../lib/chunk.js'

const SDK = "## Writing code for run_code\n\n`run_code` takes two required arguments: `code` and `description`.\n\nProgram-only SDK bindings:\n\n```ts\ntype JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }\n\ndeclare class Image { private constructor(); readonly attachmentId: string; }\ndeclare function inspect(...values: unknown[]): void;\n\ninterface ToolArgsMap {\n  /** Read a file from disk. */\n  read: {\n    /** Absolute path to read. */\n    file_path: string;\n    /** Line offset to start from. */\n    offset?: number;\n  };\n  /** Run a shell command. */\n  bash: {\n    /** The command to execute. */\n    command: string;\n  };\n}\n\ninterface ToolOutputMap {\n  read: { content: string };\n}\n\ntype ToolName = keyof ToolOutputMap\n```"

test('tools:sdk 按 JSDoc 切成 intro + 工具说明 + 参数说明', () => {
  const blocks = splitBlocks(SDK)
  assert.deepEqual(blocks.map(block => block.key), [
    'intro',
    'tool:read/desc',
    'tool:read/param:file_path',
    'tool:read/param:offset',
    'tool:bash/desc',
    'tool:bash/param:command',
  ])
  assert.equal(blocks[1].content, 'Read a file from disk.')
  assert.equal(blocks[1].indent, '  ')
})

test('输出字段的注释使用稳定的 output 块键', () => {
  const text = [
    'interface ToolArgsMap {',
    '  /** 执行命令。 */',
    '  bash: {',
    '    /** 命令。 */',
    '    command: string;',
    '  };',
    '}',
    '',
    'interface ToolOutputMap {',
    '  /** 执行结果。 */',
    '  bash: {',
    '    /** 退出码。 */',
    '    exitCode: number;',
    '  };',
    '}',
  ].join('\n')
  assert.deepEqual(splitBlocks(text).map(block => block.key), [
    'intro',
    'tool:bash/desc',
    'tool:bash/param:command',
    'tool:bash/output',
    'tool:bash/output:exitCode',
  ])
})

test('没有 JSDoc 的段落退化为整段一块', () => {
  const blocks = splitBlocks('Current working directory: "E:/x".')
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].key, 'whole')
  assert.equal(blocks[0].content, 'Current working directory: "E:/x".')
})

test('whole 规则对任何文本只返回一块', () => {
  const blocks = splitBlocks(SDK, { rule: 'whole' })
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].key, 'whole')
})

test('块指纹只跟正文有关，跟缩进无关', () => {
  const a = splitBlocks('interface ToolArgsMap {\n  /** Same text. */\n  read: {};\n}')
  const b = splitBlocks('interface ToolArgsMap {\n    /** Same text. */\n  read: {};\n}')
  assert.equal(blockHash(a[0]), blockHash(b[0]))
})

test('多行 JSDoc 保留 ` * ` 前缀渲染', () => {
  const text = 'interface ToolArgsMap {\n  /**\n   * Hello.\n   * World.\n   */\n  read: {};\n}'
  const block = splitBlocks(text).find(item => item.key === 'tool:read/desc')
  assert.equal(block.multiline, true)
  const rendered = renderBlock(block, '你好。', 'replace')
  assert.equal(rendered, '/**\n   * 你好。\n   */')
})

test('append 保留原注释并追加译文', () => {
  const blocks = splitBlocks(SDK)
  const block = blocks.find(item => item.key === 'tool:read/desc')
  const rendered = renderBlock(block, '读取文件。', 'append')
  assert.ok(rendered.startsWith('/** Read a file from disk. */'))
  assert.ok(rendered.includes('\n  /** 读取文件。 */'))
})
