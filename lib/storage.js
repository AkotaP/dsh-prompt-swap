/**
 * 替换包的存储布局：
 *
 *   <dataDir>/packs/<id>.json    替换包：一份完整的段落替换，外加它生效的预设清单
 *   <dataDir>/bindings.json      当前起效的替换包：{ "active": "<id>" | null }
 *   <dataDir>/status.json        段落清单、指纹与最近一轮命中结果（本模块不写）
 *
 * 同一时间只有一个替换包起效；它在哪些预设下生效由包内的 `presets` 决定。
 * 包与起效指针都按 mtime 变化重新加载，保存后下一轮请求即可生效。
 */

import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord, readJson, writeJsonAtomic } from './util.js'

const PACK_ID = /^[A-Za-z0-9._-]{1,64}$/
const MATCH_PATTERN_LIMIT = 4000

/** 归一化块的 match 正则：接受字符串或 { pattern, flags }，无效时返回错误。 */
function normalizeMatch (value) {
  if (value === undefined || value === null) return {}
  let pattern = ''
  let flags = ''
  if (typeof value === 'string') {
    pattern = value
  } else if (isRecord(value)) {
    pattern = typeof value.pattern === 'string' ? value.pattern : ''
    flags = typeof value.flags === 'string' ? value.flags.trim() : ''
  } else {
    return { error: 'match 必须是字符串或 { pattern, flags } 对象' }
  }
  if (pattern.length === 0) return { error: 'match.pattern 不能为空' }
  if (pattern.length > MATCH_PATTERN_LIMIT) return { error: `match.pattern 超过 ${MATCH_PATTERN_LIMIT} 字符` }
  // g/y 是有状态的标志，整段匹配用不到，入库前去掉。
  const safeFlags = flags.replace(/[gy]/g, '')
  try {
    new RegExp(pattern, safeFlags)
  } catch (error) {
    return { error: `match 正则无效: ${error instanceof Error ? error.message : String(error)}` }
  }
  return { value: safeFlags.length > 0 ? { pattern, flags: safeFlags } : { pattern } }
}

/** 归一化包内的预设清单：去空白、去重、限长。 */
function normalizePresets (value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const list = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (id.length === 0 || id.length > 200 || seen.has(id)) continue
    seen.add(id)
    list.push(id)
    if (list.length >= 64) break
  }
  return list
}

/** 校验包文件里的最小结构，返回可用的归一化包或错误。 */
export function normalizePack (id, value) {
  if (!isRecord(value)) return { error: '替换包不是 JSON 对象' }
  if (!isRecord(value.entries)) return { error: '替换包缺少 entries 对象' }
  const entries = {}
  for (const [section, entry] of Object.entries(value.entries)) {
    if (!isRecord(entry)) return { error: `条目 ${section} 不是对象` }
    const blocks = Array.isArray(entry.blocks) ? entry.blocks.filter(isRecord) : []
    const normalizedBlocks = []
    for (const block of blocks) {
      const key = typeof block.key === 'string' ? block.key : ''
      const match = normalizeMatch(block.match)
      if (match.error !== undefined) return { error: `条目 ${section} 的块 ${key || '(无键)'} ${match.error}` }
      if (key.length === 0) continue
      normalizedBlocks.push({
        key,
        sourceHash: typeof block.sourceHash === 'string' ? block.sourceHash : '',
        text: typeof block.text === 'string' ? block.text : '',
        ...(Array.isArray(block.variants) ? {
          variants: block.variants
            .filter(isRecord)
            .map(variant => ({
              sourceHash: typeof variant.sourceHash === 'string' ? variant.sourceHash : '',
              text: typeof variant.text === 'string' ? variant.text : '',
            }))
            .filter(variant => variant.sourceHash.length > 0 && variant.text.length > 0),
        } : {}),
        ...(match.value !== undefined ? { match: match.value } : {}),
      })
    }
    entries[section] = {
      strategy: entry.strategy === 'merge' || entry.strategy === 'append' ? entry.strategy : 'replace',
      blockRule: entry.blockRule === 'whole' ? 'whole' : 'jsdoc',
      blocks: normalizedBlocks,
    }
  }
  return {
    pack: {
      schemaVersion: typeof value.schemaVersion === 'number' ? value.schemaVersion : 1,
      id,
      kind: typeof value.kind === 'string' ? value.kind : 'localize',
      dshVersion: typeof value.dshVersion === 'string' ? value.dshVersion : '',
      presets: normalizePresets(value.presets),
      entries,
    },
  }
}

/** 该包是否对某个预设生效。 */
export function packApplies (pack, mode) {
  if (pack === undefined || pack === null) return false
  if (!Array.isArray(pack.presets)) return false
  return pack.presets.includes('*') || pack.presets.includes(mode)
}

/** 创建一个包仓库；`refresh()` 只重读磁盘上变过的文件。 */
export function createStore (root) {
  const packsDir = join(root, 'packs')
  const bindingsFile = join(root, 'bindings.json')
  const packs = new Map()
  const packStamps = new Map()
  let active = null
  let bindingsStamp = -1
  let loadErrors = []

  /** 读一个包文件的 mtime 与大小。 */
  function stamp (file) {
    try {
      const info = statSync(file)
      return `${info.mtimeMs}:${info.size}`
    } catch {
      return undefined
    }
  }

  /** 重新扫描 packs 目录与起效指针。 */
  function refresh () {
    mkdirSync(packsDir, { recursive: true })
    const errors = []
    let names = []
    try {
      names = readdirSync(packsDir).filter(name => name.endsWith('.json'))
    } catch (error) {
      errors.push(`读取 packs 目录失败: ${String(error)}`)
    }
    const seen = new Set()
    for (const name of names) {
      const file = join(packsDir, name)
      const id = name.slice(0, -'.json'.length)
      if (!PACK_ID.test(id)) {
        errors.push(`替换包文件名不合法: ${name}`)
        continue
      }
      seen.add(id)
      const current = stamp(file)
      if (current === packStamps.get(id) && packs.has(id)) continue
      packStamps.set(id, current)
      const raw = readJson(file)
      if (raw === undefined) {
        packs.delete(id)
        errors.push(`替换包无法解析: ${name}`)
        continue
      }
      const normalized = normalizePack(id, raw)
      if (normalized.error !== undefined) {
        packs.delete(id)
        errors.push(`替换包结构不合法: ${name}（${normalized.error}）`)
        continue
      }
      packs.set(id, normalized.pack)
    }
    for (const id of [...packs.keys()]) {
      if (seen.has(id)) continue
      packs.delete(id)
      packStamps.delete(id)
    }
    const currentStamp = stamp(bindingsFile)
    if (currentStamp !== bindingsStamp) {
      bindingsStamp = currentStamp
      const raw = readJson(bindingsFile)
      active = isRecord(raw) && typeof raw.active === 'string' && raw.active.length > 0 ? raw.active : null
      if (isRecord(raw) && !Object.hasOwn(raw, 'active')) {
        errors.push('bindings.json 是旧格式（预设 → 包），已被忽略；请在面板里重新选择起效的替换包')
      }
    }
    loadErrors = errors
    return { errors }
  }

  /** 取一个包。 */
  function pack (id) {
    return typeof id === 'string' ? packs.get(id) : undefined
  }

  /** 列出全部包（按 id 排序）。 */
  function listPacks () {
    return [...packs.values()].sort((a, b) => a.id.localeCompare(b.id)).map(pack => ({
      id: pack.id,
      kind: pack.kind,
      dshVersion: pack.dshVersion,
      presets: [...pack.presets],
      sections: Object.keys(pack.entries),
      blocks: Object.values(pack.entries).reduce((sum, entry) => sum + entry.blocks.length, 0),
    }))
  }

  /** 当前起效的替换包 id。 */
  function getActive () {
    return active
  }

  /** 设置起效的替换包；`null` 表示停用。 */
  function setActive (id) {
    active = typeof id === 'string' && id.length > 0 ? id : null
    writeJsonAtomic(bindingsFile, { active })
    bindingsStamp = stamp(bindingsFile)
  }

  /** 保存（导入）一个包；`value` 是完整包 JSON。 */
  function savePack (id, value) {
    if (!PACK_ID.test(id)) throw new Error(`替换包 id 不合法: ${String(id)}`)
    const normalized = normalizePack(id, value)
    if (normalized.error !== undefined) throw new Error(normalized.error)
    writeJsonAtomic(join(packsDir, `${id}.json`), normalized.pack)
    packStamps.set(id, stamp(join(packsDir, `${id}.json`)))
    packs.set(id, normalized.pack)
    return normalized.pack
  }

  /** 改名：包 id 等于文件名，所以改名是「写新文件 → 改起效指针 → 删旧文件」。 */
  function renamePack (from, to) {
    if (!PACK_ID.test(from) || !PACK_ID.test(to)) throw new Error(`替换包 id 不合法: ${String(from)} → ${String(to)}`)
    if (!packs.has(from)) throw new Error(`替换包不存在: ${from}`)
    if (packs.has(to)) throw new Error(`替换包已存在: ${to}`)
    const value = JSON.parse(readFileSync(join(packsDir, `${from}.json`), 'utf8'))
    value.id = to
    const normalized = normalizePack(to, value)
    if (normalized.error !== undefined) throw new Error(normalized.error)
    writeJsonAtomic(join(packsDir, `${to}.json`), normalized.pack)
    rmSync(join(packsDir, `${from}.json`), { force: true })
    packs.delete(from)
    packStamps.delete(from)
    packs.set(to, normalized.pack)
    packStamps.set(to, stamp(join(packsDir, `${to}.json`)))
    if (active === from) setActive(to)
    return normalized.pack
  }

  /** 删除一个包；如果它正起效，同时停用。 */
  function deletePack (id) {
    if (!PACK_ID.test(id)) throw new Error(`替换包 id 不合法: ${String(id)}`)
    rmSync(join(packsDir, `${id}.json`), { force: true })
    packs.delete(id)
    packStamps.delete(id)
    if (active === id) setActive(null)
  }

  /** 读包文件原文（导出用）。 */
  function packSource (id) {
    if (!PACK_ID.test(id)) return undefined
    try {
      return readFileSync(join(packsDir, `${id}.json`), 'utf8')
    } catch {
      return undefined
    }
  }

  return { root, packsDir, refresh, pack, listPacks, getActive, setActive, savePack, renamePack, deletePack, packSource, errors: () => loadErrors }
}
