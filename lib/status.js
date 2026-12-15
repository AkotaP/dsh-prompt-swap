/**
 * 最近一轮的命中统计（只在内存中）。
 *
 * 每个会话一条 `sessions.<id>`，外加预设维度最后一条 `modes.<mode>.lastRun`。
 * 状态不落盘：DSH 重启或插件重载后从空开始，下一轮真实请求到达后恢复。
 * 原文不在这里——面板与导出实时组装（见 index.js 的 readPreview）。
 */

import { nowIso } from './util.js'

/** 每个会话最多留一条状态，超出时按更新时间淘汰。 */
const SESSION_LIMIT = 64
/** 每轮最多记录这么多条未命中块详情，避免异常时占太多内存。 */
const MISSED_BLOCKS_LIMIT = 100

/** 归一化未命中块详情：只保留块级定位需要的字段。 */
function normalizeMissedBlocks (value) {
  if (!Array.isArray(value)) return []
  return value.slice(0, MISSED_BLOCKS_LIMIT).map(item => ({
    section: typeof item?.section === 'string' ? item.section : '',
    key: typeof item?.key === 'string' ? item.key : '',
    reason: typeof item?.reason === 'string' ? item.reason : 'drift',
    declaredHash: typeof item?.declaredHash === 'string' ? item.declaredHash : '',
    currentHash: typeof item?.currentHash === 'string' ? item.currentHash : '',
  }))
}

/**
 * 创建状态记录器。
 * @param {{ threshold?: number }} [options] - 覆盖率阈值。
 */
export function createStatus (options = {}) {
  const threshold = options.threshold ?? 0.6
  const data = { updatedAt: nowIso(), modes: {}, sessions: {}, lastRun: null }

  /**
   * 记录一轮替换结果。
   * @param {string} mode - 预设名。
   * @param {string | null} packId - 起效包。
   * @param {{ hit: number, missed: number, absent?: number, hitChars: number, declaredChars: number, missedBlocks?: unknown[] }} run - 本轮统计。
   * @param {string} [sessionId] - 会话 id；面板与状态点按会话取值，避免别的会话的一轮结果污染当前会话。
   */
  function recordRun (mode, packId, run, sessionId) {
    const bucket = (data.modes[mode] ??= {})
    const declared = run.declaredChars
    const coverage = declared > 0 ? run.hitChars / declared : (run.missed > 0 ? 0 : 1)
    const missedBlocks = normalizeMissedBlocks(run.missedBlocks)
    const lastRun = {
      mode,
      packId: packId ?? null,
      hit: run.hit,
      missed: run.missed,
      absent: run.absent ?? 0,
      coverage: Math.round(coverage * 1000) / 1000,
      updatedAt: nowIso(),
      ...(missedBlocks.length > 0 ? { missedBlocks } : {}),
    }
    bucket.lastRun = lastRun
    data.lastRun = lastRun
    data.updatedAt = lastRun.updatedAt
    if (typeof sessionId === 'string' && sessionId.length > 0) {
      data.sessions[sessionId] = {
        mode,
        packId: lastRun.packId,
        hit: lastRun.hit,
        missed: lastRun.missed,
        absent: lastRun.absent,
        coverage: lastRun.coverage,
        updatedAt: lastRun.updatedAt,
        ...(missedBlocks.length > 0 ? { missedBlocks } : {}),
      }
      const ids = Object.keys(data.sessions)
      if (ids.length > SESSION_LIMIT) {
        ids.sort((a, b) => String(data.sessions[a].updatedAt).localeCompare(String(data.sessions[b].updatedAt)))
        for (const id of ids.slice(0, ids.length - SESSION_LIMIT)) delete data.sessions[id]
      }
    }
    return lastRun
  }

  /** 由一条记录算出状态：none / ok / warn / error。 */
  function stateFrom (lastRun) {
    if (lastRun === undefined || lastRun === null || !lastRun.packId) {
      return { mode: lastRun?.mode ?? '', packId: lastRun?.packId ?? null, state: 'none', coverage: 0, hit: 0, missed: 0, absent: 0, missedBlocks: [], updatedAt: lastRun?.updatedAt ?? data.updatedAt }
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
      missedBlocks: normalizeMissedBlocks(lastRun.missedBlocks),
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

  /** 全量状态（只读快照，供测试与调试使用）。 */
  function snapshot () {
    return data
  }

  return { recordRun, stateOf, stateOfSession, snapshot, threshold }
}
