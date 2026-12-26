/**
 * 系统提示词段落的分块与指纹。
 *
 * 分块规则对任意段落通用：
 * - `whole`：整段只有一块，用于没有内部结构的小段落。
 * - `intro`：段落里第一个 JSDoc 之前的散段落。
 * - `tool:<工具名>/desc`、`tool:<工具名>/param:<路径>`、`tool:<工具名>/output:<路径>`：
 *   `tools:sdk` 这类 SDK 段落里的工具说明（纯文本或 JSDoc）与字段注释；嵌套字段用
 *   `父字段.子字段` 形式的结构路径，不依赖出现位置。同时兼容旧
 *   `interface ToolArgsMap` 格式和 DSH 0.4 的 `Available \`run_code\` tool \`<名>\`` 格式。
 * - `raw:<序号>`：极少数无法归入以上类别的 JSDoc 块兜底。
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

/** 新格式工具绑定行里的工具名：`tools.name: (` 或 `tools["exotic.name"]: (`。 */
function bindingName (trimmed) {
  const dotted = /^tools\.([A-Za-z_$][A-Za-z0-9_$]*):\s*\(/.exec(trimmed)
  if (dotted !== null) return dotted[1]
  const bracketed = /^tools\[("(?:\\.|[^"\\])*")\]:\s*\(/.exec(trimmed)
  if (bracketed === null) return undefined
  try {
    return JSON.parse(bracketed[1])
  } catch {
    return undefined
  }
}

/** 工具签名里 `) => Promise<` 之后若跨行打开对象，则接下来的注释归属输出字段。 */
function promisePhase (trimmed) {
  const marker = ') => Promise<'
  const at = trimmed.indexOf(marker)
  if (at === -1) return undefined
  const rest = trimmed.slice(at + marker.length)
  if (!rest.startsWith('{')) return 'done'
  return rest.includes('}>') ? 'done' : 'output'
}

/** 把段落拆成行信息：内容、缩进、以及该行所处的分块上下文。 */
function scanLines (text) {
  const lines = []
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1)
  let legacyBlock
  let legacyTool
  let newTool
  let newPhase
  let inNewFence = false
  let firstToolHeading
  let argsStack = []
  let outputStack = []
  for (let index = 0; index < starts.length; index++) {
    const start = starts[index]
    const end = index + 1 < starts.length ? starts[index + 1] - 1 : text.length
    const line = text.slice(start, end)
    const trimmed = line.trim()
    let lead = 0
    while (line[lead] === ' ') lead++
    const key = keyOf(trimmed)

    // 旧格式：interface ToolArgsMap / ToolOutputMap。
    let legacyHere = false
    if (/^interface\s+ToolArgsMap\b/.test(trimmed)) {
      legacyBlock = 'args'
      legacyTool = undefined
      legacyHere = true
    } else if (/^interface\s+ToolOutputMap\b/.test(trimmed)) {
      legacyBlock = 'output'
      legacyTool = undefined
      legacyHere = true
    } else if (legacyBlock !== undefined && lead === 0 && trimmed.startsWith('}')) {
      legacyBlock = undefined
      legacyTool = undefined
      legacyHere = true
    } else if (legacyBlock !== undefined && lead === 2 && key !== undefined) {
      legacyTool = key
      legacyHere = true
    } else if (legacyBlock !== undefined) {
      legacyHere = true
    }

    // 新格式：`Available \`run_code\` tool \`name\`:` + 说明 + 每个工具单独的签名代码块。
    let newHere = false
    let heading = false
    if (newTool === undefined) {
      const match = /^Available `run_code` tool `((?:\\.|[^`])+)`:$/.exec(trimmed)
      if (match !== null) {
        newTool = match[1].replace(/\\`/g, '`')
        newPhase = 'desc'
        if (firstToolHeading === undefined) firstToolHeading = start
        newHere = true
        heading = true
      }
    }
    if (!newHere && newTool !== undefined) {
      newHere = true
      if (!inNewFence && /^```ts(?:\s|$)/.test(trimmed)) {
        inNewFence = true
        newPhase = 'args'
        argsStack = []
        outputStack = []
      } else if (inNewFence && trimmed === '```') {
        inNewFence = false
        newTool = undefined
        newPhase = undefined
        argsStack = []
        outputStack = []
        newHere = false
      } else if (inNewFence) {
        const binding = bindingName(trimmed)
        if (binding !== undefined) {
          newTool = binding
          newPhase = promisePhase(trimmed) ?? 'args'
        } else if (newPhase === 'args' && lead === 0) {
          const next = promisePhase(trimmed)
          if (next !== undefined) newPhase = next
        } else if (newPhase === 'output' && lead === 0 && (trimmed === '}>' || trimmed.startsWith('}>'))) {
          newPhase = 'done'
        }
      }
    }

    let path
    if (inNewFence && newTool !== undefined && key !== undefined && (newPhase === 'args' || newPhase === 'output')) {
      const stack = newPhase === 'args' ? argsStack : outputStack
      while (stack.length > 0 && stack[stack.length - 1].indent >= lead) stack.pop()
      path = [...stack.map(entry => entry.key), key].join('.')
      stack.push({ indent: lead, key })
    }

    const info = { start, end, trimmed, indent: lead, key, path, format: undefined, block: undefined, tool: undefined }
    if (legacyBlock !== undefined || legacyHere) {
      info.format = 'legacy'
      info.block = legacyBlock
      info.tool = legacyTool
    } else if (newHere) {
      info.format = 'new'
      info.tool = newTool
      if (heading) info.block = undefined
      else if (newPhase === 'desc') info.block = 'desc'
      else if (inNewFence && (newPhase === 'args' || newPhase === 'output')) info.block = newPhase
    }
    lines.push(info)
  }
  return { lines, starts, length: text.length, firstToolHeading }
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
  const { lines, firstToolHeading } = scanLines(text)
  const pattern = new RegExp(JSDOC_SOURCE, 'g')
  const matches = []
  let match
  while ((match = pattern.exec(text)) !== null) {
    matches.push({ start: match.index, end: match.index + match[0].length, raw: match[0] })
    if (matches.length > limit) return [plainBlock(text, 0, text.length)]
  }
  if (matches.length === 0) return [plainBlock(text, 0, text.length)]

  const blocks = []
  const introEnd = firstToolHeading !== undefined ? firstToolHeading : matches[0].start
  if (introEnd > 0 && text.slice(0, introEnd).trim().length > 0) {
    const intro = plainBlock(text, 0, introEnd)
    intro.key = 'intro'
    blocks.push(intro)
  }

  // 新格式的工具说明是独立段落（纯文本），归为 tool:<名>/desc 块。
  const descriptions = new Map()
  for (const line of lines) {
    if (line.format !== 'new' || line.block !== 'desc' || line.tool === undefined || line.trimmed.length === 0) continue
    const range = descriptions.get(line.tool)
    if (range === undefined) descriptions.set(line.tool, { start: line.start, end: line.end })
    else range.end = line.end
  }
  for (const [tool, range] of descriptions) {
    const description = plainBlock(text, range.start, range.end)
    description.key = `tool:${tool}/desc`
    blocks.push(description)
  }

  let rawIndex = 0
  const used = new Set()
  for (const item of matches) {
    const endLine = lineIndexAt(lines, item.end - 1)
    const codeLine = followingCodeLine(lines, endLine + 1)
    const code = codeLine === -1 ? undefined : lines[codeLine]
    const base = commentKey(code) ?? `raw:${rawIndex++}`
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
  blocks.sort((a, b) => a.start - b.start)
  return blocks
}

/** 注释之后的代码行决定块键：旧格式按 interface 缩进，新格式按每个工具的签名归属。 */
function commentKey (code) {
  if (code === undefined) return undefined
  if (code.format === 'legacy') {
    if (code.block === 'args' && code.indent === 2 && code.key !== undefined) return `tool:${code.key}/desc`
    if (code.block === 'args' && code.indent === 4 && code.key !== undefined && code.tool !== undefined) return `tool:${code.tool}/param:${code.key}`
    if (code.block === 'output' && code.indent === 2 && code.key !== undefined) return `tool:${code.key}/output`
    if (code.block === 'output' && code.indent === 4 && code.key !== undefined && code.tool !== undefined) return `tool:${code.tool}/output:${code.key}`
    return undefined
  }
  if (code.format === 'new' && code.tool !== undefined && code.path !== undefined) {
    if (code.block === 'args') return `tool:${code.tool}/param:${code.path}`
    if (code.block === 'output') return `tool:${code.tool}/output:${code.path}`
  }
  return undefined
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
    const at = block.raw.indexOf(block.content)
    if (at === -1) return text
    return `${block.raw.slice(0, at)}${text}${block.raw.slice(at + block.content.length)}`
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
