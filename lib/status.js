/**
 * status.json：段落清单、块指纹与最近一轮命中结果。
 *
 * 文件由插件写入、外部只读；写入去抖并原子改名，避免 AI 读到半截 JSON。
 * 每个预设还会在 `modes.<mode>.lastRun` 里保留自己最近一轮的结果，供状态路由按会话取值。
 */

import { join } from 'node:path'
import { shortHash } from './chunk.js'
import { describeBlocks } from './swap.js'
import { nowIso, readJson, writeJsonAtomic } from './util.js'

const SCHEMA_VERSION = 2
/** 每个会话最多留一条状态，超出时按更新时间淘汰。 */
const SESSION_LIMIT = 64

/**
 * 创建状态记录器。
 * @param {string} root - 数据目录。
 * @param {{ debounceMs?: number, threshold?: number }} [options] - 写入去抖与覆盖率阈值。
 */
export function createStatus (root, options = {}) {
  const file = join(root, 'status.json')
  const debounceMs = options.debounceMs ?? 500
  const threshold = options.threshold ?? 0.6
  const loaded = readJson(file)
  const data = loaded !== undefined && typeof loaded === 'object' && loaded !== null && loaded.modes !== undefined
    ? loaded
    : { schemaVersion: SCHEMA_VERSION, updatedAt: nowIso(), modes: {}, sessions: {}, lastRun: null }
  data.schemaVersion = SCHEMA_VERSION
  if (typeof data.modes !== 'object' || data.modes === null) data.modes = {}
  if (typeof data.sessions !== 'object' || data.sessions === null) data.sessions = {}
  let timer

  /** 计划一次落盘。 */
  function schedule () {
    if (timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      flush()
    }, debounceMs)
    if (typeof timer.unref === 'function') timer.unref()
  }

  /** 立即落盘。 */
  function flush () {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    data.updatedAt = nowIso()
    try {
      writeJsonAtomic(file, data)
    } catch {
      // 落盘失败不影响请求；下一轮会重试。
    }
  }

  /** 记录一个预设看到的一个段落。 */
  function recordSection (mode, section, rule) {
    const bucket = (data.modes[mode] ??= { sections: {} })
    bucket.sections ??= {}
    const blocks = describeBlocks(section.text, rule)
    const entry = {
      order: section.order,
      length: section.text.length,
      hash: shortHash(section.text),
      lastSeen: nowIso(),
      blocks,
    }
    bucket.sections[section.name] = entry
    return entry
  }

  /** 只记录段落名（主动探测时正文可能为空），已存在的条目不动。 */
  function recordSectionName (mode, name, order) {
    const bucket = (data.modes[mode] ??= { sections: {} })
    bucket.sections ??= {}
    if (bucket.sections[name] !== undefined) return bucket.sections[name]
    const entry = { order, length: 0, hash: '', lastSeen: nowIso(), blocks: [] }
    bucket.sections[name] = entry
    return entry
  }

  /**
   * 记录一轮替换结果。
   * @param {string} mode - 预设名。
   * @param {string | null} packId - 起效包。
   * @param {{ hit: number, missed: number, absent?: number, hitChars: number, declaredChars: number }} run - 本轮统计。
   * @param {string} [sessionId] - 会话 id；面板与状态点按会话取值，避免别的会话的一轮结果污染当前会话。
   */
  function recordRun (mode, packId, run, sessionId) {
    const bucket = (data.modes[mode] ??= { sections: {} })
    const declared = run.declaredChars
    const coverage = declared > 0 ? run.hitChars / declared : (run.missed > 0 ? 0 : 1)
    const lastRun = {
      mode,
      packId: packId ?? null,
      hit: run.hit,
      missed: run.missed,
      absent: run.absent ?? 0,
      coverage: Math.round(coverage * 1000) / 1000,
      updatedAt: nowIso(),
    }
    bucket.lastRun = lastRun
    data.lastRun = lastRun
    if (typeof sessionId === 'string' && sessionId.length > 0) {
      data.sessions[sessionId] = {
        mode,
        packId: lastRun.packId,
        hit: lastRun.hit,
        missed: lastRun.missed,
        absent: lastRun.absent,
        coverage: lastRun.coverage,
        updatedAt: lastRun.updatedAt,
      }
      const ids = Object.keys(data.sessions)
      if (ids.length > SESSION_LIMIT) {
        ids.sort((a, b) => String(data.sessions[a].updatedAt).localeCompare(String(data.sessions[b].updatedAt)))
        for (const id of ids.slice(0, ids.length - SESSION_LIMIT)) delete data.sessions[id]
      }
    }
    schedule()
    return lastRun
  }

  /** 由一条记录算出状态：none / ok / warn / error。 */
  function stateFrom (lastRun) {
    if (lastRun === undefined || lastRun === null || !lastRun.packId) {
      return { mode: lastRun?.mode ?? '', packId: lastRun?.packId ?? null, state: 'none', coverage: 0, hit: 0, missed: 0, absent: 0, updatedAt: lastRun?.updatedAt ?? data.updatedAt }
    }
    const state = lastRun.missed === 0 ? 'ok' : (lastRun.coverage >= threshold ? 'warn' : 'error')
    return {
      mode: lastRun.mode ?? '',
      packId: lastRun.packId,
      state,
      coverage: lastRun.coverage,
      hit: lastRun.hit,
      missed: lastRun.missed,
      absent: lastRun.absent ?? 0,
      updatedAt: lastRun.updatedAt,
    }
  }

  /** 某个预设的最近一轮状态（不区分会话，面板未绑定会话时用）。 */
  function stateOf (mode) {
    return Object.assign(stateFrom(data.modes[mode]?.lastRun), { mode })
  }

  /**
   * 某个会话自己的最近一轮状态。
   * 还没有本会话记录时（刚重载、刚开新会话），数值借预设维度显示，但打上 stale：
   * 客户端只在非 stale 时给 View 标签染色，免得别的会话的一轮漂移把标签染黄。
   */
  function stateOfSession (sessionId, mode) {
    const entry = data.sessions[sessionId]
    if (entry !== undefined) return Object.assign(stateFrom(entry), { sessionId, mode: entry.mode ?? mode ?? '' })
    const fallback = stateFrom(data.modes[mode]?.lastRun)
    return Object.assign(fallback, { mode: mode ?? fallback.mode, sessionId, stale: fallback.state !== 'none' })
  }

  /** 读出某个预设记录的段落清单。 */
  function sectionsOf (mode) {
    return data.modes[mode]?.sections ?? {}
  }

  /** 全量状态（只读快照）。 */
  function snapshot () {
    return data
  }

  return { file, recordSection, recordSectionName, recordRun, stateOf, stateOfSession, sectionsOf, snapshot, flush, threshold }
}
