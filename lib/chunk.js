/**
 * 系统提示词段落的分块与指纹。
 *
 * 分块规则对任意段落通用：
 * - `whole`：整段只有一块，用于没有内部结构的小段落。
 * - `intro`：段落里第一个 JSDoc 之前的散段落。
 * - `tool:<工具名>/desc`、`tool:<工具名>/param:<参数名>`：`tools:sdk` 这类 SDK 段落里的 JSDoc 注释。
 * - `raw:<序号>`：无法归入以上类别的 JSDoc 块。
 *
 * 块指纹 = 块正文（去掉注释符号与行首缩进、首尾空白）的 sha256 前 16 位。
 */

import { createHash } from 'node:crypto'

/** 计算短指纹：sha256 的十六进制前 16 位。 */
export function shortHash (text) {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)
}

const JSDOC_SOURCE = '\\/\\*\\*[\\s\\S]*?\\*\\/'

/** 去掉注释包装后的正文。 */
function innerContent (raw) {
  const open = raw.indexOf('/**') + 3
  const close = raw.lastIndexOf('*/')
  const body = close > open ? raw.slice(open, close) : ''
  return body
    .split('\n')
    .map(line => line.replace(/^\s*\*? ?/, ''))
    .join('\n')
    .trim()
}

/** 把段落拆成行信息：内容、缩进、以及该行所处的 interface / 所属工具状态。 */
function scanLines (text) {
  const lines = []
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1)
  let block
  let currentTool
  for (let index = 0; index < starts.length; index++) {
    const start = starts[index]
    const end = index + 1 < starts.length ? starts[index + 1] - 1 : text.length
    const line = text.slice(start, end)
    const trimmed = line.trim()
    let lead = 0
    while (line[lead] === ' ') lead++
    const key = keyOf(trimmed)
    if (/^interface\s+ToolArgsMap\b/.test(trimmed)) {
      block = 'args'
      currentTool = undefined
    } else if (/^interface\s+ToolOutputMap\b/.test(trimmed)) {
      block = 'output'
      currentTool = undefined
    } else if (block !== undefined && lead === 0 && trimmed.startsWith('}')) {
      block = undefined
      currentTool = undefined
    } else if (block !== undefined && lead === 2 && key !== undefined) {
      currentTool = key
    }
    lines.push({ start, end, trimmed, indent: lead, key, block, tool: currentTool })
  }
  return { lines, starts, length: text.length }
}

/** 解析 `name:` / `name?:` / `"name":` 形式的键，返回键名。 */
function keyOf (line) {
  const quoted = /^"([^"]+)"\s*\??\s*:/.exec(line)
  if (quoted !== null) return quoted[1]
  const bare = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*\??\s*:/.exec(line)
  return bare === null ? undefined : bare[1]
}

/** 判断该行是否注释内部的行（以 `*` 开头），用于跳过块后的续行。 */
function isCommentLine (trimmed) {
  return trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')
}

/** 从某行开始向后找第一条代码行。 */
function followingCodeLine (lines, from) {
  for (let i = from; i < lines.length; i++) {
    const trimmed = lines[i].trimmed
    if (trimmed.length === 0) continue
    if (isCommentLine(trimmed)) continue
    return i
  }
  return -1
}

/** 构造普通（非注释）块。 */
function plainBlock (text, start, end) {
  const slice = text.slice(start, end)
  return {
    key: 'whole',
    kind: 'plain',
    start,
    end,
    content: slice.trim(),
    raw: slice,
    indent: '',
    multiline: slice.includes('\n'),
  }
}

/**
 * 把一个段落切成块。
 * @param {string} text - 段落正文。
 * @param {{ rule?: 'jsdoc' | 'whole', limit?: number }} [options] - 分块规则；`limit` 限制块数，超出时整段退化为一块。
 * @returns {{ key: string, kind: 'jsdoc' | 'plain', start: number, end: number, content: string, raw: string, indent: string, multiline: boolean }[]}
 */
export function splitBlocks (text, options = {}) {
  const rule = options.rule ?? 'jsdoc'
  const limit = options.limit ?? 4000
  if (rule === 'whole' || typeof text !== 'string' || text.length === 0) {
    return [plainBlock(text, 0, text.length)]
  }
  const { lines } = scanLines(text)
  const pattern = new RegExp(JSDOC_SOURCE, 'g')
  const matches = []
  let match
  while ((match = pattern.exec(text)) !== null) {
    matches.push({ start: match.index, end: match.index + match[0].length, raw: match[0] })
    if (matches.length > limit) return [plainBlock(text, 0, text.length)]
  }
  if (matches.length === 0) return [plainBlock(text, 0, text.length)]

  const blocks = []
  if (matches[0].start > 0 && text.slice(0, matches[0].start).trim().length > 0) {
    const intro = plainBlock(text, 0, matches[0].start)
    intro.key = 'intro'
    blocks.push(intro)
  }

  let rawIndex = 0
  const used = new Set()
  for (const item of matches) {
    const endLine = lineIndexAt(lines, item.end - 1)
    const codeLine = followingCodeLine(lines, endLine + 1)
    const code = codeLine === -1 ? undefined : lines[codeLine]
    let base
    if (code !== undefined && code.block === 'args' && code.indent === 2 && code.key !== undefined) {
      base = `tool:${code.key}/desc`
    } else if (code !== undefined && code.block === 'args' && code.indent === 4 && code.key !== undefined && code.tool !== undefined) {
      base = `tool:${code.tool}/param:${code.key}`
    } else if (code !== undefined && code.block === 'output' && code.indent === 2 && code.key !== undefined) {
      base = `tool:${code.key}/output`
    } else if (code !== undefined && code.block === 'output' && code.indent === 4 && code.key !== undefined && code.tool !== undefined) {
      base = `tool:${code.tool}/output:${code.key}`
    } else {
      base = `raw:${rawIndex++}`
    }
    let key = base
    let suffix = 2
    while (used.has(key)) key = `${base}~${suffix++}`
    used.add(key)
    const startLine = lineIndexAt(lines, item.start)
    const indent = ' '.repeat(lines[startLine].indent)
    blocks.push({
      key,
      kind: 'jsdoc',
      start: item.start,
      end: item.end,
      content: innerContent(item.raw),
      raw: item.raw,
      indent,
      multiline: item.raw.includes('\n'),
    })
  }
  return blocks
}

/** 二分查找字符位置所在的行下标。 */
function lineIndexAt (lines, position) {
  let low = 0
  let high = lines.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (lines[middle].start <= position) low = middle
    else high = middle - 1
  }
  return low
}

/** 块的指纹。 */
export function blockHash (block) {
  return shortHash(block.content)
}

/**
 * 把一个块的正文渲染回段落的文本片段。
 * @param {ReturnType<typeof splitBlocks>[number]} block - 目标块。
 * @param {string} text - 替换后的正文。
 * @param {'replace' | 'merge' | 'append'} strategy - 替换策略。
 * @returns {string} 用于替换 `[block.start, block.end)` 的原始文本。
 */
export function renderBlock (block, text, strategy) {
  if (block.kind === 'plain') {
    if (strategy === 'append') return block.raw.length === 0 ? text : `${block.raw}\n\n${text}`
    return text
  }
  if (strategy === 'append') return `${block.raw}\n${block.indent}/** ${oneLine(text)} */`
  const merged = strategy === 'merge' ? mergeTags(block.content, text) : text
  return block.multiline ? renderMultiline(block.indent, merged) : `/** ${oneLine(merged)} */`
}

/** `merge` 策略保留原注释里的 `@tag` 行。 */
function mergeTags (original, text) {
  const tags = original.split('\n').filter(line => /^\s*@/.test(line))
  if (tags.length === 0) return text
  return `${text}\n${tags.join('\n')}`
}

/** 单行注释正文：把换行压成空格。 */
function oneLine (text) {
  return text.replace(/\s+/g, ' ').trim()
}

/** 多行注释正文：按行加 ` * ` 前缀。 */
function renderMultiline (indent, text) {
  const body = text.split('\n')
    .map(line => `${indent} * ${line}`.replace(/\s+$/, ''))
    .join('\n')
  return `/**\n${body}\n${indent} */`
}
