/**
 * 宿主只读/读写路由：`/dsh-prompt-swap/*`。
 *
 * 面板与 AI 都通过这里读写替换包。路由只允许 loopback 访问，返回统一 JSON 外壳，
 * 不返回任何宿主原文之外的隐私内容。
 */

import { blockHash, shortHash, splitBlocks } from './chunk.js'
import { packApplies } from './storage.js'
import { describeBlocks, rejectReason } from './swap.js'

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

/**
 * 实时对照一个包与预览原文：返回未命中块和预览里为空、但包内有声明的段落。
 * 只读，不改正文、不计统计；规则与 swapSection 一致。
 */
export function liveMisses (pack, sections, defaultRule = 'jsdoc') {
  const blocks = []
  const emptySections = []
  for (const [name, entry] of Object.entries(pack.entries ?? {})) {
    const declaredList = Array.isArray(entry?.blocks) ? entry.blocks : []
    if (declaredList.length === 0) continue
    const sourceText = sections.get(name)
    if (sourceText === undefined) continue
    if (sourceText.trim().length === 0) {
      emptySections.push(name)
      continue
    }
    const rule = entry.blockRule ?? defaultRule
    const byKey = new Map(splitBlocks(sourceText, { rule }).map(block => [block.key, block]))
    for (const declared of declaredList) {
      if (declared === null || typeof declared !== 'object' || typeof declared.key !== 'string') continue
      if (typeof declared.text !== 'string' || declared.text.trim().length === 0) continue
      const block = byKey.get(declared.key)
      if (block === undefined) continue
      const hash = blockHash(block)
      const variants = Array.isArray(declared.variants) ? declared.variants : []
      const variant = declared.sourceHash === hash ? undefined : variants.find(item => item.sourceHash === hash)
      if (declared.sourceHash !== hash && variant === undefined) {
        blocks.push({ section: name, key: declared.key, reason: 'drift', declaredHash: declared.sourceHash ?? '', currentHash: hash })
        continue
      }
      const text = variant === undefined ? declared.text : (typeof variant.text === 'string' ? variant.text : '')
      const reason = rejectReason(block, text)
      if (reason !== undefined) {
        blocks.push({
          section: name,
          key: declared.key,
          reason,
          declaredHash: variant === undefined ? (declared.sourceHash ?? '') : variant.sourceHash,
          currentHash: hash,
        })
      }
    }
  }
  return { blocks, emptySections }
}

/** 导出对照 Markdown：逐块给出块键、指纹、命中状态、完整原文与现有译文。 */
function comparisonMarkdown (pack, mode, sections, options = {}) {
  // 未声明 presets 的包（旧格式或直接调用的对象）按可生效处理，避免误报。
  const applies = !Array.isArray(pack.presets) || packApplies(pack, mode)
  const lines = [
    `# 提示词替换对照：${pack.id}`,
    '',
    `- 预设：\`${mode || '(空)'}\``,
    `- 生成时间：${new Date().toISOString()}`,
    '',
    '逐块列出：块键、指纹、命中状态、原文、现有译文（一个段落可以有多个块，tools:sdk 通常有 200 个以上）。原文取自预览组装。',
    '',
  ]
  if (!applies) {
    lines.push(`> 注意：该替换包不对预设 \`${mode || '(空)'}\` 生效（presets：${JSON.stringify(pack.presets ?? [])}），本预设下不会替换正文；下面的逐块对照仅用于编辑参考。`, '')
  }
  const runState = options.status
  if (runState !== undefined && runState !== null && ((runState.missed ?? 0) > 0 || (Array.isArray(runState.missedBlocks) && runState.missedBlocks.length > 0))) {
    const missedBlocks = Array.isArray(runState.missedBlocks) ? runState.missedBlocks : []
    lines.push(`> 最近一轮真实统计：命中 ${runState.hit ?? 0}，未命中 ${runState.missed ?? 0}，不适用 ${runState.absent ?? 0}，覆盖率 ${runState.coverage ?? 0}。`)
    if (missedBlocks.length === 0) {
      lines.push('> 未命中块详情：本轮统计没有记录块级详情；请用下方的逐块对照，或调用 `/dsh-prompt-swap/missed` 查看实时结果。')
    } else {
      lines.push('> 未命中块：')
      for (const item of missedBlocks) {
        lines.push(`> - \`${item.section}\` › \`${item.key}\`（${item.reason}；包内指纹 \`${item.declaredHash || '(空)'}\`，当前指纹 \`${item.currentHash || '(未知)'}\`）`)
      }
    }
    lines.push('')
  }
  for (const [name, entry] of Object.entries(pack.entries)) {
    const sourceText = sections.get(name)
    lines.push(`## ${name}`, '')
    if (sourceText === undefined) {
      lines.push('（该预设本轮没有出现这个段落；先发一轮请求再导出。）', '')
      continue
    }
    if (sourceText.trim().length === 0 && Array.isArray(entry.blocks) && entry.blocks.length > 0) {
      lines.push('> 注意：预览组装返回空段落。动态段落（如 `tools:sdk`、`tools:ptc-only`）在预览里可能没有正文，下面的「不适用」不代表真实请求里没有漂移；请以 `/status`、`/missed` 或面板为准。', '')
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
          : !applies
            ? '未生效（该替换包不对本预设生效，不计入统计）'
            : hit ? `命中（${how}）` : '未命中'
      const effective = !applies || origin === undefined || originEmpty || !hit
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

  /** 会话当前预设：优先问实时 agent 的会话投影，其次问最近一轮记录，最后用 URL 的 mode 参数。 */
  function modeOf (url) {
    const session = url.searchParams.get('session')
    if (session !== null && session.length > 0) {
      const agents = ctx.get('agents')
      const agent = agents !== undefined && agents !== null && typeof agents.get === 'function' ? agents.get(session) : undefined
      if (agent !== undefined && agent !== null && agent.session !== undefined && agent.session !== null) {
        const registry = ctx.get('agentPresets')
        if (registry !== undefined && registry !== null && typeof registry.presetForSession === 'function') {
          try {
            const preset = registry.presetForSession(agent.session)
            if (typeof preset === 'string' && preset.length > 0) return preset
          } catch {
            // 读投影失败时退回最近一轮记录与 URL 参数。
          }
        }
        const header = agent.session.header?.agentPreset
        if (typeof header === 'string' && header.length > 0) return header
      }
    }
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
        if (session.length > 0) return ok(res, status.stateOfSession(session, modeOf(url)))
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
        try {
          const preview = await deps.previewOf('', mode)
          const live = preview.sections.filter(section => !section.retire)
          return ok(res, { mode, scope: preview.scope, sections: live.length, withText: live.filter(section => section.text.length > 0).length })
        } catch (error) {
          return fail(res, 400, `探测失败: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      if (rest === '/sections' && method === 'GET') {
        const mode = modeOf(url)
        const session = url.searchParams.get('session') ?? ''
        const rule = deps.blockRule ?? 'jsdoc'
        const preview = await deps.previewOf(session, mode)
        const now = new Date().toISOString()
        return ok(res, {
          mode,
          scope: preview.scope,
          sections: preview.sections.filter(section => !section.retire).map(section => ({
            name: section.name,
            order: section.order,
            length: section.text.length,
            hash: shortHash(section.text),
            blocks: describeBlocks(section.text, rule).length,
            lastSeen: now,
          })),
        })
      }
      if (rest === '/section' && method === 'GET') {
        const session = url.searchParams.get('session') ?? ''
        const mode = modeOf(url)
        const name = url.searchParams.get('name') ?? ''
        const rule = deps.blockRule ?? 'jsdoc'
        const preview = await deps.previewOf(session, mode)
        const found = preview.sections.find(section => section.name === name)
        if (found === undefined) return fail(res, 404, `段落不存在: ${name}`)
        store.refresh()
        const packId = store.getActive()
        const pack = store.pack(packId ?? '')
        const packEntry = pack?.entries[name]
        const sourceText = found.text
        return ok(res, {
          mode,
          scope: preview.scope,
          packId: packId ?? null,
          applies: pack !== undefined && packApplies(pack, mode),
          name,
          status: {
            order: found.order,
            length: sourceText.length,
            hash: shortHash(sourceText),
            lastSeen: new Date().toISOString(),
            blocks: describeBlocks(sourceText, rule),
          },
          sourceAvailable: true,
          blocks: packEntry !== undefined
            ? mergeBlocks(packEntry, sourceText, rule)
            : sourceBlocks(sourceText, rule).map(block => ({ ...block, text: '', sourceHash: '', hit: false })),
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
        const session = url.searchParams.get('session') ?? ''
        const preview = await deps.previewOf(session, mode)
        const source = new Map(preview.sections.filter(section => !section.retire).map(section => [section.name, section.text]))
        const runState = session.length > 0 ? status.stateOfSession(session, mode) : status.stateOf(mode)
        return text(res, 200, comparisonMarkdown(pack, mode, source, { status: runState }))
      }
      if (rest === '/missed' && method === 'GET') {
        const session = url.searchParams.get('session') ?? ''
        const mode = modeOf(url)
        store.refresh()
        const state = session.length > 0 ? status.stateOfSession(session, mode) : status.stateOf(mode)
        const packId = state.packId ?? store.getActive()
        const pack = store.pack(packId ?? '')
        const recorded = Array.isArray(state.missedBlocks) ? state.missedBlocks : []
        let blocks = recorded
        let source = 'status'
        let emptySections = []
        if (blocks.length === 0 && pack !== undefined && ((state.missed ?? 0) > 0 || state.stale === true)) {
          try {
            const preview = await deps.previewOf(session, mode)
            const map = new Map(preview.sections.filter(section => !section.retire).map(section => [section.name, section.text]))
            const live = liveMisses(pack, map, deps.blockRule ?? 'jsdoc')
            blocks = live.blocks
            emptySections = live.emptySections
            source = 'live'
          } catch (error) {
            warn(`prompt-swap: 实时定位未命中失败: ${String(error)}`)
          }
        }
        return ok(res, {
          sessionId: session,
          mode,
          packId: packId ?? null,
          state: state.state,
          hit: state.hit ?? 0,
          missed: state.missed ?? 0,
          absent: state.absent ?? 0,
          coverage: state.coverage ?? 0,
          updatedAt: state.updatedAt ?? null,
          stale: state.stale === true,
          source,
          blocks,
          emptySections,
        })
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
