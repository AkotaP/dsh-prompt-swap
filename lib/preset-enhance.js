/**
 * 与 dsh-preset-enhance 的协作。
 *
 * 该插件在编译预设阶段就把段落换成正文（custom）或整段删掉（disabled），
 * 本插件在组装阶段看到的是它替换后的文本。同一段落被它接管时跳过替换，
 * 否则两层改写会互相覆盖，指纹也对不上。
 *
 * 判定依据是它的持久化状态文件 `<DSH_HOME>/preset-enhance/state.json`：
 * 生效预设按「会话绑定 → 模式默认 → 当前选中 → 默认」解析，再查
 * `preset.dsh_system_prompt_sections[mode][段名].mode`；有整篇模板
 * `dsh_system_prompt_templates[mode]` 时该模式所有段落都作废。
 */

import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** 取生效预设的 id。 */
function activePresetId (state, mode, sessionId) {
  const binding = sessionId === undefined ? undefined : state.bindings?.[sessionId]
  if (binding !== undefined && binding !== null) {
    if (binding.enabled === false) return undefined
    if (typeof binding.presetId === 'string') return binding.presetId
  }
  const session = sessionId === undefined ? undefined : state.sessions?.[sessionId]
  if (session !== undefined && session !== null && typeof session.presetId === 'string') return session.presetId
  const byMode = state.modeDefaultPresets?.[mode]
  if (typeof byMode === 'string') return byMode
  if (typeof state.selectedPresetId === 'string') return state.selectedPresetId
  if (typeof state.defaultPresetId === 'string') return state.defaultPresetId
  return undefined
}

/**
 * 创建接管检测器。
 * @param {{ presetEnhanceState?: string, dataDir?: string }} [config] - 可覆盖状态文件路径。
 */
export function createPresetEnhanceProbe (config = {}) {
  const file = typeof config.presetEnhanceState === 'string' && config.presetEnhanceState.length > 0
    ? config.presetEnhanceState
    : join(config.dshHome ?? '', 'preset-enhance', 'state.json')
  let stamp = -1
  let state
  let failed = false

  /** 按 mtime 重读状态文件；读不到就当作未安装。 */
  function current () {
    let info
    try {
      info = statSync(file)
    } catch {
      failed = true
      state = undefined
      return undefined
    }
    if (info.mtimeMs !== stamp) {
      stamp = info.mtimeMs
      try {
        state = JSON.parse(readFileSync(file, 'utf8'))
        failed = false
      } catch {
        state = undefined
        failed = true
      }
    }
    return state
  }

  return {
    /** 该预设（会话）的该段落是否已被 preset-enhance 接管。 */
    tookOver (mode, section, sessionId) {
      const value = current()
      if (value === undefined || !Array.isArray(value.presets)) return false
      const id = activePresetId(value, mode, sessionId)
      if (id === undefined) return false
      const record = value.presets.find(item => item !== null && typeof item === 'object' && item.id === id)
      const preset = record?.preset
      if (preset === undefined || preset === null) return false
      if (typeof preset.dsh_system_prompt_templates?.[mode] === 'string') return true
      const override = preset.dsh_system_prompt_sections?.[mode]?.[section]
      if (override === undefined || override === null) return false
      return override.mode === 'custom' || override.mode === 'disabled'
    },
    /** 状态文件是否可读；用于状态提示。 */
    available () {
      return !failed && current() !== undefined
    },
  }
}
