/**
 * dsh-prompt-swap 宿主半：在系统提示词正文发出前，按替换包改写段落。
 *
 * 挂载点是公开的 `system-prompt/assemble` waterfall。先 `await next()` 拿到其它
 * 监听器处理后的最终文本，再逐块比对指纹并改写；任何异常只记录、不冒泡，
 * 保证整轮请求不会因为替换失败而中断。
 */

import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { shortHash } from './chunk.js'
import { createPresetEnhanceProbe } from './preset-enhance.js'
import { registerRoutes } from './routes.js'
import { createStatus } from './status.js'
import { createStore, packApplies } from './storage.js'
import { describeBlocks, swapSection } from './swap.js'
import { isRecord, readJson, resolveDshHome, writeJsonAtomic } from './util.js'

export const name = 'prompt-swap'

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
  /** 预设 → 本轮真实组装的段落原文，供对照导出使用（只保留最近几个预设）。 */
  const lastSections = new Map()
  /** 原文缓存：进程重启或热重载后，面板与导出仍能拿到完整原文。 */
  const cacheDir = join(root, 'cache')
  const cacheSignature = new Map()
  const cacheKey = mode => createHash('sha256').update(mode, 'utf8').digest('hex').slice(0, 16) + '.json'

  /** 把一轮组装的原文写进缓存（内容不变时不重复写）。 */
  function persistSources (mode, sections) {
    try {
      const payload = { mode, sections: Object.fromEntries(sections) }
      const text = JSON.stringify(payload)
      if (cacheSignature.get(mode) === text) return
      cacheSignature.set(mode, text)
      mkdirSync(cacheDir, { recursive: true })
      writeJsonAtomic(join(cacheDir, cacheKey(mode)), payload)
      const files = readdirSync(cacheDir).filter(name => name.endsWith('.json'))
      if (files.length > 16) {
        files.map(name => ({ name, at: statSync(join(cacheDir, name)).mtimeMs }))
          .sort((a, b) => a.at - b.at)
          .slice(0, files.length - 16)
          .forEach(item => rmSync(join(cacheDir, item.name), { force: true }))
      }
    } catch {
      // 缓存失败不影响替换流程。
    }
  }

  /** 读回某个预设缓存的原文。 */
  function readSources (mode) {
    try {
      const payload = readJson(join(cacheDir, cacheKey(mode)))
      if (isRecord(payload) && payload.mode === mode && isRecord(payload.sections)) {
        return new Map(Object.entries(payload.sections))
      }
    } catch {
      // 读不到就当没有缓存。
    }
    return undefined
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

  /** 记录该预设本轮看到的全部段落，并返回要改写的条目。 */
  function recordSections (mode, sections) {
    for (const section of sections) {
      try {
        status.recordSection(mode, section, blockRule)
      } catch (error) {
        warn(`prompt-swap: 记录段落 ${section.name} 失败: ${String(error)}`)
      }
    }
  }

  /** 按包改写一轮组装结果。 */
  function applyPack (assembly, mode, sessionId) {
    store.refresh()
    for (const error of store.errors()) warn(`prompt-swap: ${error}`)
    lastSections.delete(mode)
    const snapshot = new Map(assembly.sections.map(section => [section.name, section.text]))
    lastSections.set(mode, snapshot)
    persistSources(mode, snapshot)
    while (lastSections.size > 4) lastSections.delete(lastSections.keys().next().value)
    recordSections(mode, assembly.sections)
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
      const dispose = registerRoutes(scoped, { store, status, sessions, warn, lastSections, readSources, describeBlocks, blockRule })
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
