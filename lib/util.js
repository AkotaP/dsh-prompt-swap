/**
 * 小工具：JSON 原子写入、安全读取、路径拼接。
 */

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** 解析 DSH 数据根目录：配置 > DSH_HOME > ~/.dsh。 */
export function resolveDshHome (configured) {
  if (typeof configured === 'string' && configured.trim().length > 0) return configured
  const env = process.env.DSH_HOME
  if (typeof env === 'string' && env.trim().length > 0) return env
  return join(homedir(), '.dsh')
}

/** 写 JSON：先写临时文件再改名，避免读到半截文件。 */
export function writeJsonAtomic (file, value) {
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  try {
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

/** 读 JSON；文件不存在或解析失败时返回 `undefined`，由调用方决定降级方式。 */
export function readJson (file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** 判断是否是普通对象。 */
export function isRecord (value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 只读时间戳。 */
export function nowIso () {
  return new Date().toISOString()
}
