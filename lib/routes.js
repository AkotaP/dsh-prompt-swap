/**
 * 宿主只读/读写路由：`/dsh-prompt-swap/*`。
 *
 * 面板与 AI 都通过这里读写替换包。路由只允许 loopback 访问，返回统一 JSON 外壳，
 * 不返回任何宿主原文之外的隐私内容。
 */

import { blockHash, splitBlocks } from './chunk.js'

const PREFIX = '/dsh-prompt-swap'
const MAX_BODY = 8 * 1024 * 1024

/** 写 JSON 响应。 */
function json (res, code, body) {
  const text = JSON.stringify(body)
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  })
  res.end(text)
}

/** 写文本响应。 */
function text (res, code, body, type = 'text/markdown; charset=utf-8') {
  const buffer = Buffer.from(body, 'utf8')
  res.writeHead(code, {
    'content-type': type,
    'content-length': buffer.length,
    'cache-control': 'no-store',
  })
  res.end(buffer)
}

/** 成功外壳。 */
function ok (res, value) {
  json(res, 200, { ok: true, value })
}

/** 失败外壳。 */
function fail (res, code, message) {
  json(res, code, { ok: false, error: { code, message } })
}

/** 只接受 loopback 请求。 */
function isLoopback (req) {
  const address = req.socket?.remoteAddress ?? ''
  if (!(address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1')) return false
  const host = String(req.headers?.host ?? '')
  const name = host.replace(/:\d+$/, '').replace(/^\[/, '').replace(/\]$/, '')
  return name === '127.0.0.1' || name === '::1' || name === 'localhost'
}

/** 读请求体。 */
async function body (req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  if (raw.trim().length === 0) return {}
  return JSON.parse(raw)
}

/** 原文块：带完整正文，预览只用于列表。 */
function sourceBlocks (sourceText, rule) {
  return splitBlocks(sourceText, { rule }).map(block => ({
    key: block.key,
    hash: blockHash(block),
    length: block.content.length,
    preview: block.content.slice(0, 40),
    content: block.content,
  }))
}

/** 把包与原文块合并成面板需要的块列表。 */
function mergeBlocks (packEntry, sourceText, rule) {
  if (sourceText === undefined) return []
  const source = sourceBlocks(sourceText, packEntry?.blockRule ?? rule)
  const declared = new Map((packEntry?.blocks ?? []).map(block => [block.key, block]))
  const seen = new Set()
  const merged = source.map(block => {
    seen.add(block.key)
    const packBlock = declared.get(block.key)
    const variants = Array.isArray(packBlock?.variants) ? packBlock.variants : []
    const variant = variants.find(item => item.sourceHash === block.hash)
    const matched = packBlock !== undefined && (packBlock.sourceHash === block.hash || variant !== undefined)
    return {
      key: block.key,
      hash: block.hash,
      length: block.length,
      preview: block.preview,
      content: block.content,
      text: matched ? (packBlock.sourceHash === block.hash ? packBlock.text : variant.text) : (packBlock?.text ?? ''),
      sourceHash: packBlock?.sourceHash ?? '',
      hit: matched,
      matchedBy: matched ? (packBlock.sourceHash === block.hash ? 'hash' : 'variant') : '',
      variants: variants.map(item => ({ sourceHash: item.sourceHash, text: item.text ?? '' })),
    }
  })
  for (const block of declared.values()) {
    if (seen.has(block.key)) continue
    const variants = Array.isArray(block.variants) ? block.variants : []
    merged.push({
      key: block.key,
      hash: '',
      length: 0,
      preview: '(原文中不存在)',
      content: '',
      text: block.text,
      sourceHash: block.sourceHash,
      hit: false,
      matchedBy: '',
      variants: variants.map(item => ({ sourceHash: item.sourceHash, text: item.text ?? '' })),
    })
  }
  return merged
}

/** 导出对照 Markdown：逐块给出块键、指纹、命中状态、完整原文与现有译文。 */
function comparisonMarkdown (pack, mode, sections) {
  const lines = [
    `# 提示词替换对照：${pack.id}`,
    '',
    `- 预设：\`${mode || '(空)'}\``,
    `- 生成时间：${new Date().toISOString()}`,
    '',
    '每节一个块：块键、指纹、命中状态、原文、现有译文。原文取自最近一轮真实组装的段落。',
    '',
  ]
  for (const [name, entry] of Object.entries(pack.entries)) {
    const sourceText = sections.get(name)
    lines.push(`## ${name}`, '')
    if (sourceText === undefined) {
      lines.push('（该预设本轮没有出现这个段落；先发一轮请求再导出。）', '')
      continue
    }
    const rule = entry.blockRule ?? 'jsdoc'
    const source = splitBlocks(sourceText, { rule })
    const byKey = new Map(source.map(block => [block.key, block]))
    const declared = new Map((entry.blocks ?? []).map(block => [block.key, block]))
    for (const block of entry.blocks ?? []) {
      const origin = byKey.get(block.key)
      const originHash = origin === undefined ? '' : blockHash(origin)
      const originEmpty = origin !== undefined && origin.content.trim().length === 0
      const variants = Array.isArray(block.variants) ? block.variants : []
      const variant = origin === undefined ? undefined : variants.find(item => item.sourceHash === originHash)
      const hit = !originEmpty && origin !== undefined && (block.sourceHash === originHash || variant !== undefined)
      const how = hit ? (block.sourceHash === originHash ? '主指纹' : '变体') : ''
      // 「不适用」不扣覆盖率：原文里没有这个块、或段落本身是空段落时，宿主会原样保留。
      const state = origin === undefined
        ? '不适用（原文中不存在，不计未命中）'
        : originEmpty
          ? '不适用（当前为空段落，不计未命中）'
          : hit ? `命中（${how}）` : '未命中'
      const effective = origin === undefined || originEmpty || !hit
        ? '（不替换，保留原文）'
        : (block.sourceHash === originHash ? (block.text || '（空，保留原文）') : (variant.text || '（空，保留原文）'))
      lines.push(`### \`${block.key}\``, '')
      lines.push(`- 指纹：\`${origin === undefined ? '(原文中不存在)' : originHash}\``)
      lines.push(`- 状态：${state}（包内指纹 \`${block.sourceHash || '(空)'}\`）`)
      lines.push(`- 实际生效：${effective}`)
      for (const item of variants) {
        const used = origin !== undefined && !originEmpty && item.sourceHash === originHash && block.sourceHash !== originHash
        lines.push(`- 变体：\`${item.sourceHash}\` ${used ? '（命中当前原文）' : '（其他状态）'}`)
      }
      lines.push('', '原文：', '', '```', origin === undefined ? '(原文中不存在)' : origin.content, '```', '')
      lines.push('包内主译文：', '', '```', block.text || '(空)', '```', '')
    }
    for (const origin of source) {
      if (declared.has(origin.key)) continue
      lines.push(`### \`${origin.key}\``, '')
      lines.push('- 状态：包内未声明', '', '原文：', '', '```', origin.content, '```', '')
    }
  }
  return lines.join('\n')
}

/**
 * 注册路由。
 * @param {import('@deepseek-ai/cordis').Context} ctx - 宿主上下文。
 * @param {{ store: ReturnType<typeof import('./storage.js').createStore>, status: object, sessions: Map<string, string>, warn: (message: string) => void }} deps - 依赖。
 * @returns {(() => void) | undefined} 注销函数；没有 webServer 时返回 undefined。
 */
export function registerRoutes (ctx, deps) {
  const server = ctx.get('webServer')
  if (server === undefined || server === null || typeof server.register !== 'function') return undefined
  const { store, status, sessions, warn } = deps

  /** 会话 id 或 mode 参数 → 预设名。 */
  function modeOf (url) {
    const session = url.searchParams.get('session')
    if (session !== null && sessions.has(session)) return sessions.get(session)
    return url.searchParams.get('mode') ?? ''
  }

  async function route (req, res) {
    if (!isLoopback(req)) return fail(res, 403, '只允许本机访问')
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (!url.pathname.startsWith(PREFIX)) return fail(res, 404, '未知路径')
    const rest = url.pathname.slice(PREFIX.length) || '/'
    const method = req.method ?? 'GET'

    try {
      if (rest === '/health' && method === 'GET') {
        return ok(res, { loaded: true, root: store.root, packs: store.listPacks().length })
      }
      if (rest === '/status' && method === 'GET') {
        // 带会话时只看这个会话自己最近一轮的结果：预设是共享的，借全局 lastRun 会被别的会话带偏。
        const session = url.searchParams.get('session') ?? ''
        if (session.length > 0) return ok(res, status.stateOfSession(session, sessions.get(session) ?? ''))
        return ok(res, status.stateOf(url.searchParams.get('mode') ?? ''))
      }
      if (rest === '/presets' && method === 'GET') {
        const mode = modeOf(url)
        const registry = ctx.get('agentPresets')
        let presets = []
        let unavailable
        if (registry === undefined || registry === null || typeof registry.remoteExportList !== 'function') {
          unavailable = 'agentPresets 服务不可用，可手填预设名'
        } else {
          try {
            const roster = await registry.remoteExportList()
            const rows = Array.isArray(roster?.presets) ? roster.presets : []
            presets = rows.map(row => ({
              id: row.id,
              name: typeof row.name === 'string' ? row.name : '',
              description: typeof row.description === 'string' ? row.description : '',
              isDefault: row.isDefault === true,
              broken: typeof row.broken === 'string' ? row.broken : '',
            }))
          } catch (error) {
            unavailable = `读取预设失败: ${error instanceof Error ? error.message : String(error)}`
          }
        }
        store.refresh()
        return ok(res, { presets, active: store.getActive(), mode, unavailable })
      }
      if (rest === '/packs' && method === 'GET') {
        store.refresh()
        return ok(res, { packs: store.listPacks(), active: store.getActive() })
      }
      if (rest === '/pack' && method === 'GET') {
        store.refresh()
        const id = url.searchParams.get('id') ?? ''
        const pack = store.pack(id)
        if (pack === undefined) return fail(res, 404, `替换包不存在: ${id}`)
        return ok(res, pack)
      }
      if (rest === '/pack' && method === 'PUT') {
        const id = url.searchParams.get('id') ?? ''
        const value = await body(req)
        const pack = store.savePack(id, value)
        return ok(res, pack)
      }
      if (rest === '/rename' && method === 'POST') {
        const value = await body(req)
        const from = typeof value.from === 'string' ? value.from : ''
        const to = typeof value.to === 'string' ? value.to.trim() : ''
        if (to.length === 0) return fail(res, 400, '新替换包 id 不能为空')
        store.refresh()
        const pack = store.renamePack(from, to)
        return ok(res, { from, to, pack })
      }
      if (rest === '/pack' && method === 'DELETE') {
        const id = url.searchParams.get('id') ?? ''
        store.deletePack(id)
        return ok(res, { deleted: id })
      }
      if (rest === '/active' && method === 'POST') {
        const value = await body(req)
        const packId = typeof value.packId === 'string' && value.packId.trim().length > 0 ? value.packId.trim() : null
        store.refresh()
        if (packId !== null && store.pack(packId) === undefined) return fail(res, 404, `替换包不存在: ${packId}`)
        store.setActive(packId)
        return ok(res, { active: store.getActive() })
      }
      if (rest === '/probe' && method === 'POST') {
        const value = await body(req)
        const mode = typeof value.mode === 'string' ? value.mode : ''
        const registry = ctx.get('agentPresets')
        const prompt = ctx.get('systemPrompt')
        if (registry === undefined || registry === null || typeof registry.acquireScope !== 'function'
          || prompt === undefined || prompt === null || typeof prompt.assemble !== 'function') {
          return fail(res, 501, '宿主没有暴露可主动探测的接口')
        }
        let lease
        try {
          lease = await registry.acquireScope(mode.length > 0 ? mode : undefined)
          const assembly = await prompt.assemble({ scope: lease.key })
          let named = 0
          let withText = 0
          for (const section of assembly.sections) {
            if (section.retire === true) continue
            named += 1
            if (typeof section.text === 'string' && section.text.length > 0) {
              status.recordSection(mode, section, deps.blockRule ?? 'jsdoc')
              withText += 1
            } else {
              status.recordSectionName(mode, section.name, section.order)
            }
          }
          return ok(res, { mode, sections: named, withText })
        } catch (error) {
          return fail(res, 400, `探测失败: ${error instanceof Error ? error.message : String(error)}`)
        } finally {
          if (lease !== undefined && lease !== null && typeof lease[Symbol.asyncDispose] === 'function') {
            try { await lease[Symbol.asyncDispose]() } catch { /* 释放租约失败不影响结果 */ }
          }
        }
      }
      if (rest === '/sections' && method === 'GET') {
        const mode = modeOf(url)
        const sections = status.sectionsOf(mode)
        return ok(res, {
          mode,
          sections: Object.entries(sections).map(([name, entry]) => ({
            name,
            order: entry.order,
            length: entry.length,
            hash: entry.hash,
            blocks: entry.blocks.length,
            lastSeen: entry.lastSeen,
          })),
        })
      }
      if (rest === '/section' && method === 'GET') {
        const mode = modeOf(url)
        const name = url.searchParams.get('name') ?? ''
        const entry = status.sectionsOf(mode)[name]
        const sourceText = deps.lastSections?.get(mode)?.get(name) ?? deps.readSources?.(mode)?.get(name)
        if (entry === undefined && sourceText === undefined) return fail(res, 404, `段落不存在: ${name}`)
        store.refresh()
        const packId = store.getActive()
        const pack = store.pack(packId ?? '')
        const packEntry = pack?.entries[name]
        return ok(res, {
          mode,
          packId: packId ?? null,
          name,
          status: entry ?? null,
          sourceAvailable: sourceText !== undefined,
          blocks: sourceText !== undefined && packEntry !== undefined
            ? mergeBlocks(packEntry, sourceText, deps.blockRule ?? 'jsdoc')
            : sourceText !== undefined
              ? sourceBlocks(sourceText, deps.blockRule ?? 'jsdoc').map(block => ({ ...block, text: '', sourceHash: '', hit: false }))
              : (entry === undefined ? [] : entry.blocks.map(block => ({ ...block, text: '', sourceHash: '', hit: false }))),
        })
      }
      if (rest === '/export' && method === 'GET') {
        store.refresh()
        const id = url.searchParams.get('id') ?? store.getActive() ?? ''
        const pack = store.pack(id)
        if (pack === undefined) return fail(res, 404, `包不存在: ${id}`)
        const mode = modeOf(url)
        if (url.searchParams.get('format') === 'json') {
          return text(res, 200, JSON.stringify(pack, null, 2), 'application/json; charset=utf-8')
        }
        const source = deps.lastSections?.get(mode) ?? deps.readSources?.(mode) ?? new Map()
        return text(res, 200, comparisonMarkdown(pack, mode, source))
      }
      return fail(res, 404, `未知路径: ${rest}`)
    } catch (error) {
      warn(`prompt-swap: 路由 ${rest} 失败: ${String(error)}`)
      return fail(res, 400, error instanceof Error ? error.message : String(error))
    }
  }

  return server.register({
    kind: 'prefix',
    path: PREFIX,
    auth: 'anonymous',
    handler: (req, res) => {
      return route(req, res).catch(error => {
        try {
          fail(res, 500, error instanceof Error ? error.message : String(error))
        } catch {
          // 响应已经写出时不重复写。
        }
      })
    },
  })
}

export { mergeBlocks, comparisonMarkdown }
