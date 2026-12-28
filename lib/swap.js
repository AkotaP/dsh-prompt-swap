/**
 * 按替换包改写一个段落。
 *
 * 只改包里声明过的块；指纹不一致、块不存在、替换文本为空或异常长时保留原文，
 * 并计入未命中。函数本身不抛异常，调用方仍需在最外层兜底。
 */

import { blockHash, renderBlock, shortHash, splitBlocks } from './chunk.js'

const STRATEGIES = new Set(['replace', 'merge', 'append'])

/** 分块结果缓存：同一段落在文本未变时不必重新切块。 */
const cache = new Map()
const CACHE_LIMIT = 32

/** 编译 match 正则并缓存；无效正则返回 null，未声明返回 undefined。 */
const matchCache = new Map()
const MATCH_CACHE_LIMIT = 64
function compileMatch (match) {
  const value = typeof match === 'string' ? { pattern: match } : match
  if (value === null || typeof value !== 'object' || typeof value.pattern !== 'string' || value.pattern.length === 0) return undefined
  const flags = typeof value.flags === 'string' ? value.flags.replace(/[gy]/g, '') : ''
  const key = `${flags}\u0000${value.pattern}`
  if (matchCache.has(key)) return matchCache.get(key)
  let regex
  try {
    regex = new RegExp(value.pattern, flags)
  } catch {
    regex = null
  }
  matchCache.set(key, regex)
  if (matchCache.size > MATCH_CACHE_LIMIT) matchCache.delete(matchCache.keys().next().value)
  return regex
}

/**
 * 渲染译文模板：`{{0}}` 是整块原文，`{{1}}` 等是数字捕获组，`{{name}}` 是命名捕获组。
 * 数字组越界返回 undefined（视为模板错误）；未命中命名组的占位符原样保留（可能是宿主插值变量）。
 */
export function renderTemplate (text, match) {
  let failed = false
  const out = text.replace(/\{\{([^{}]*)\}\}/g, (whole, token) => {
    if (/^\d+$/.test(token)) {
      const index = Number(token)
      if (index < match.length && match[index] !== undefined) return match[index]
      failed = true
      return whole
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(token) && match.groups !== undefined && Object.hasOwn(match.groups, token)) {
      return match.groups[token] ?? ''
    }
    return whole
  })
  return failed ? undefined : out
}

/**
 * 判断一个声明块是否命中当前原文块：主指纹 → 变体指纹 → match 整段正则。
 * @returns {{ hash: string, hit: boolean, matchedBy: '' | 'hash' | 'variant' | 'pattern', text: string, declaredHash: string, reason?: string }}
 */
export function resolveBlock (block, declared) {
  const hash = blockHash(block)
  const body = typeof declared.text === 'string' ? declared.text : ''
  if (declared.sourceHash === hash) {
    return { hash, hit: true, matchedBy: 'hash', text: body, declaredHash: declared.sourceHash }
  }
  const variants = Array.isArray(declared.variants) ? declared.variants : []
  const variant = variants.find(item => item !== null && typeof item === 'object' && item.sourceHash === hash)
  if (variant !== undefined) {
    return { hash, hit: true, matchedBy: 'variant', text: typeof variant.text === 'string' ? variant.text : '', declaredHash: variant.sourceHash }
  }
  const declaredHash = typeof declared.sourceHash === 'string' ? declared.sourceHash : ''
  if (declared.match !== undefined && declared.match !== null) {
    const regex = compileMatch(declared.match)
    if (regex === null) return { hash, hit: false, matchedBy: '', text: '', declaredHash, reason: 'invalid-match' }
    if (regex !== undefined) {
      const match = regex.exec(block.content)
      if (match !== null && match.index === 0 && match[0].length === block.content.length) {
        const rendered = renderTemplate(body, match)
        if (rendered === undefined) return { hash, hit: false, matchedBy: '', text: '', declaredHash, reason: 'template' }
        return { hash, hit: true, matchedBy: 'pattern', text: rendered, declaredHash }
      }
    }
  }
  return { hash, hit: false, matchedBy: '', text: '', declaredHash, reason: 'drift' }
}

/** 取一个段落的块清单（带缓存）。 */
export function blocksOf (text, rule) {
  const key = `${rule}\u0000${shortHash(text)}\u0000${text.length}`
  const cached = cache.get(key)
  if (cached !== undefined) {
    cache.delete(key)
    cache.set(key, cached)
    return cached
  }
  const blocks = splitBlocks(text, { rule })
  cache.set(key, blocks)
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value)
  return blocks
}

/** 清空缓存（测试与卸载时用）。 */
export function clearBlockCache () {
  cache.clear()
  matchCache.clear()
}

/**
 * 判断一个块是否允许替换。
 * @param {{ content: string }} block - 原文块。
 * @param {unknown} text - 包内声明的替换正文。
 * @returns {string | undefined} 拒绝原因；允许时返回 undefined。
 */
export function rejectReason (block, text) {
  const floor = Math.max(block.content.length, 16)
  if (text.length > floor * 3) return 'too-long'
  return undefined
}

/**
 * 把一个条目的块应用到段落正文。
 * @param {string} text - 段落原文。
 * @param {{ strategy?: string, blockRule?: string, blocks?: { key: string, sourceHash?: string, text?: string }[] }} entry - 包内条目。
 * @param {{ rule?: string }} [options] - 默认分块规则。
 * @returns {{ text: string, changed: boolean, hit: number, missed: number, hitChars: number, declaredChars: number, misses: { key: string, reason: string, declaredHash?: string, currentHash?: string }[] }}
 */
export function swapSection (text, entry, options = {}) {
  const declaredList = Array.isArray(entry.blocks) ? entry.blocks : []
  // 段落当前为空（例如 plan 模式未开启、MCP 没有资源服务器）：
  // 所有块都视为「不适用」，不替换也不计未命中，这样包里可以预先存着另一状态下的译文。
  if (text.trim().length === 0) {
    return {
      text,
      changed: false,
      hit: 0,
      missed: 0,
      absent: declaredList.length,
      hitChars: 0,
      declaredChars: 0,
      misses: declaredList.map(block => ({ key: block.key, reason: 'absent' })),
    }
  }
  const strategy = STRATEGIES.has(entry.strategy) ? entry.strategy : 'replace'
  const rule = entry.blockRule ?? options.rule ?? 'jsdoc'
  const blocks = blocksOf(text, rule)
  const byKey = new Map(blocks.map(block => [block.key, block]))
  const edits = []
  const misses = []
  let hit = 0
  let hitChars = 0
  let declaredChars = 0
  let absent = 0
  for (const declared of declaredList) {
    if (declared === null || typeof declared !== 'object' || typeof declared.key !== 'string') continue
    // 译文留空 = 这一块还没配置，按「不做事」处理：不替换、也不计入未命中。
    if (typeof declared.text !== 'string' || declared.text.trim().length === 0) continue
    const block = byKey.get(declared.key)
    if (block === undefined) {
      // 这一段在本轮组装里没有这个块（例如该会话没开对应能力）：
      // 属于「不适用」，不是漂移，不计入未命中，也不拉低覆盖率。
      absent += 1
      misses.push({ key: declared.key, reason: 'absent' })
      continue
    }
    declaredChars += block.content.length
    const resolved = resolveBlock(block, declared)
    if (!resolved.hit) {
      misses.push({ key: declared.key, reason: resolved.reason, declaredHash: resolved.declaredHash, currentHash: resolved.hash })
      continue
    }
    const text = resolved.text
    const reason = rejectReason(block, text)
    if (reason !== undefined) {
      misses.push({ key: declared.key, reason, declaredHash: resolved.declaredHash, currentHash: resolved.hash })
      continue
    }
    edits.push({ start: block.start, end: block.end, replacement: renderBlock(block, text, strategy) })
    hit += 1
    hitChars += block.content.length
  }
  if (edits.length === 0) {
    return { text, changed: false, hit, missed: misses.length - absent, absent, hitChars, declaredChars, misses }
  }
  edits.sort((a, b) => b.start - a.start)
  let out = text
  for (const edit of edits) out = out.slice(0, edit.start) + edit.replacement + out.slice(edit.end)
  return { text: out, changed: true, hit, missed: misses.length - absent, absent, hitChars, declaredChars, misses }
}

/** 统计一个段落的块清单（供 status.json 使用）。 */
export function describeBlocks (text, rule) {
  return blocksOf(text, rule).map(block => ({
    key: block.key,
    hash: blockHash(block),
    length: block.content.length,
    preview: block.content.slice(0, 40),
  }))
}
