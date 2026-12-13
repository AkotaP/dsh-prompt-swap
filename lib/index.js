/**
 * dsh-prompt-swap 宿主半：在系统提示词正文发出前，按替换包改写段落。
 *
 * 挂载点是公开的 `system-prompt/assemble` waterfall。先 `await next()` 拿到其它
 * 监听器处理后的最终文本，再逐块比对指纹并改写；任何异常只记录、不冒泡，
 * 保证整轮请求不会因为替换失败而中断。
 */

import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { shortHash } from './chunk.js'
import { createPresetEnhanceProbe } from './preset-enhance.js'
import { registerRoutes } from './routes.js'
import { createStatus } from './status.js'
import { createStore, packApplies } from './storage.js'
import { swapSection } from './swap.js'
import { resolveDshHome } from './util.js'

export const name = 'prompt-swap'

/**
 * 预览组装的标记：面板与导出读原文时使用。
 * 带着它的组装只用于展示——不替换正文，也不计入命中统计。
 */
export const PREVIEW = Symbol.for('dsh-prompt-swap:preview-assembly')

/** `systemPrompt` 是挂载点；`skills` 用来注册随插件分发的说明文件。 */
export const inject = ['systemPrompt', 'skills']

/** 统计替换结果。 */
function emptyRun () {
  return { hit: 0, missed: 0, absent: 0, hitChars: 0, declaredChars: 0 }
}

/**
 * 检查替换后的段落是否会让宿主的变量插值抛错。
 * 允许使用宿主已注册的变量（例如 `{{model}}`、`{{provider}}`）；未知或格式错误的引用返回原因。
 */
export function interpolationProblem (text, variables) {
  const GROUP = /^\{\{([^{}]*)\}\}/
  const NAME = /^[a-z][a-z0-9_]*$/
  for (let at = text.indexOf('{{'); at >= 0; at = text.indexOf('{{', at + 2)) {
    const rest = text.slice(at)
    const match = GROUP.exec(rest)
    if (match === null) {
      if (text.indexOf('}}', at + 2) >= 0) return 'malformed'
      continue
    }
    if (!NAME.test(match[1])) return 'malformed'
    if (!Object.hasOwn(variables ?? {}, match[1])) return 'unknown:' + match[1]
  }
  return undefined
}

/** 读取插件自带的 skill 说明，剥离 frontmatter。 */
function readSkill (url, logger) {
  let text
  try {
    text = readFileSync(fileURLToPath(url), 'utf8')
  } catch (error) {
    logger?.warn?.(`prompt-swap: 读取 skill 失败: ${String(error)}`)
    return undefined
  }
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (match === null) return undefined
  const meta = {}
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z-]+):\s*(.*)$/.exec(line)
    if (pair !== null) meta[pair[1]] = pair[2].trim()
  }
  const content = text.slice(match[0].length).trim()
  if (typeof meta.name !== 'string' || typeof meta.description !== 'string' || content.length === 0) return undefined
  // runtime 层来源：停用插件即消失，不与 $DSH_HOME/skills 里的副本争同名的优先级。
  return { name: meta.name, description: meta.description, content, source: 'runtime' }
}

/**
 * 插件入口。
 * @param {import('@deepseek-ai/cordis').Context} ctx - 宿主上下文。
 * @param {{ dataDir?: string, coverageThreshold?: number, blockRule?: 'jsdoc' | 'whole', statusDebounceMs?: number, skipPresetEnhance?: boolean }} [config] - 插件配置。
 */
export function apply (ctx, config = {}) {
  const root = typeof config.dataDir === 'string' && config.dataDir.length > 0
    ? config.dataDir
    : join(resolveDshHome(), 'dsh-prompt-swap')
  const blockRule = config.blockRule === 'whole' ? 'whole' : 'jsdoc'
  const store = createStore(root)
  const status = createStatus(root, {
    debounceMs: typeof config.statusDebounceMs === 'number' ? config.statusDebounceMs : 500,
    threshold: typeof config.coverageThreshold === 'number' ? config.coverageThreshold : 0.6,
  })
  const dshHome = resolveDshHome()
  const probe = createPresetEnhanceProbe({
    dshHome,
    presetEnhanceState: config.presetEnhanceState,
  })
  /** 会话 id → 该会话所属预设，供状态路由按会话取值。 */
  const sessions = new Map()
  // 原文不再落盘：面板与导出现在都是实时组装（见 readPreview），
  // 磁盘上只留替换包、绑定与每会话统计。
  /** 旧版本留下的原文缓存目录，启动时清掉。 */
  const legacyCacheDir = join(root, 'cache')
  try {
    rmSync(legacyCacheDir, { recursive: true, force: true })
  } catch {
    // 清理失败不影响运行，只是留着旧文件。
  }
  const warned = new Set()

  /** 同一类告警只打一次，避免每轮刷屏。 */
  function warn (message) {
    if (warned.has(message)) return
    warned.add(message)
    if (warned.size > 200) warned.clear()
    try {
      ctx.logger?.warn?.(message)
    } catch {
      // 记录日志失败不影响请求。
    }
  }

  store.refresh()
  for (const error of store.errors()) warn(`prompt-swap: ${error}`)

  const previewCache = new Map()
  const PREVIEW_TTL_MS = 1500

  /** 组装一次当前会话（拿不到会话就按预设）的提示词，返回未替换的段落原文。 */
  async function readPreview (sessionId, mode, signal) {
    // 可选服务一律用 ctx.get：直接读 ctx.xxx 会被 cordis 判为「未声明注入」。
    const prompt = ctx.get('systemPrompt')
    if (prompt === undefined || prompt === null || typeof prompt.assemble !== 'function') {
      throw new Error('宿主没有暴露可组装的 systemPrompt 服务')
    }
    const agents = ctx.get('agents')
    const presets = ctx.get('agentPresets')
    const agent = typeof sessionId === 'string' && sessionId.length > 0 ? agents?.get(sessionId) : undefined
    let lease
    try {
      let scope = agent
      if (scope === undefined && typeof presets?.acquireScope === 'function') {
        lease = await presets.acquireScope(mode.length > 0 ? mode : undefined)
        scope = lease.key
      }
      const assembly = await prompt.assemble({ agent, scope, [PREVIEW]: true, ...(signal ? { signal } : {}) })
      const sections = Array.isArray(assembly?.sections) ? assembly.sections : []
      return {
        scope: agent !== undefined ? 'agent' : 'preset',
        sections: sections.map(section => ({
          name: section.name,
          order: section.order,
          retire: section.retire === true,
          text: typeof section.text === 'string' ? section.text : '',
        })),
      }
    } finally {
      if (lease !== undefined && typeof lease[Symbol.asyncDispose] === 'function') {
        try { await lease[Symbol.asyncDispose]() } catch { /* 释放租约失败不影响结果 */ }
      }
    }
  }

  /** 预览结果的短缓存：面板一次渲染会连打好几个请求，1.5 秒内复用同一次组装。 */
  async function previewOf (sessionId, mode, signal) {
    const key = `${typeof sessionId === 'string' ? sessionId : ''}\u0000${typeof mode === 'string' ? mode : ''}`
    const cached = previewCache.get(key)
    if (cached !== undefined && Date.now() - cached.at < PREVIEW_TTL_MS) return cached.value
    const value = await readPreview(sessionId, mode, signal)
    previewCache.set(key, { at: Date.now(), value })
    if (previewCache.size > 32) previewCache.delete(previewCache.keys().next().value)
    return value
  }

  /** 按包改写一轮组装结果。 */
  function applyPack (assembly, mode, sessionId) {
    store.refresh()
    for (const error of store.errors()) warn(`prompt-swap: ${error}`)
    const activeId = store.getActive()
    if (activeId === null) {
      status.recordRun(mode, null, emptyRun(), sessionId)
      return
    }
    const pack = store.pack(activeId)
    if (pack === undefined) {
      warn(`prompt-swap: 起效的替换包 ${activeId} 不存在，本轮使用原文`)
      status.recordRun(mode, null, emptyRun(), sessionId)
      return
    }
    if (!packApplies(pack, mode)) {
      status.recordRun(mode, null, emptyRun(), sessionId)
      return
    }
    const run = emptyRun()
    for (const section of assembly.sections) {
      const entry = pack.entries[section.name]
      if (entry === undefined) continue
      if (config.skipPresetEnhance !== false && probe.tookOver(mode, section.name, sessionId)) continue
      const before = section.text
      let result
      try {
        result = swapSection(before, entry, { rule: blockRule })
      } catch (error) {
        warn(`prompt-swap: 段落 ${section.name} 替换失败，保留原文: ${String(error)}`)
        run.missed += entry.blocks.length
        continue
      }
      run.hit += result.hit
      run.missed += result.missed
      run.absent += result.absent
      run.hitChars += result.hitChars
      run.declaredChars += result.declaredChars
      if (result.changed && section.interpolate !== false) {
        const problem = interpolationProblem(result.text, assembly.variables)
        if (problem !== undefined) {
          // 未知变量或格式错误会让宿主的变量插值抛错，宁可整段回退。
          warn(`prompt-swap: 段落 ${section.name} 的替换文本有插值问题（${problem}），本轮回退原文`)
          continue
        }
      }
      if (result.changed) section.text = result.text
    }
    status.recordRun(mode, activeId, run, sessionId)
  }

  ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    const out = await next()
    // 面板与导出触发的预览组装：保持原文，不替换，也不记统计。
    if (context?.[PREVIEW] === true) return out
    try {
      const mode = context?.session?.header?.agentPreset ?? ''
      if (context?.session?.id !== undefined) sessions.set(context.session.id, mode)
      applyPack(out, mode, context?.session?.id)
    } catch (error) {
      warn(`prompt-swap: 本轮替换整体失败，保持原文: ${String(error)}`)
    }
    return out
  }, { prepend: true })

  // 随插件注册的 skill：停用插件即消失，不往 $DSH_HOME/skills 写副本。
  const skill = readSkill(new URL('../skill/SKILL.md', import.meta.url), ctx.logger)
  if (skill !== undefined) {
    ctx.effect(() => ctx.skills.register(skill), 'prompt-swap: skill')
  } else {
    warn('prompt-swap: 未找到 skill/SKILL.md，本次不注册 skill')
  }

  // webServer 是可选能力：等它可用再注册路由，缺它的 profile 里插件仍能替换正文。
  ctx.inject(['webServer'], (scoped) => {
    scoped.effect(() => {
      const dispose = registerRoutes(scoped, { store, status, sessions, warn, previewOf, blockRule })
      return () => {
        dispose?.()
        status.flush()
      }
    }, 'prompt-swap: routes')
  })

  ctx.effect(() => () => {
    status.flush()
  }, 'prompt-swap: status flush')
}

/** 供测试与外部复用。 */
export { shortHash }
