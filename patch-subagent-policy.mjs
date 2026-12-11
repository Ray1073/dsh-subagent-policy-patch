#!/usr/bin/env node
/**
 * 给一个已有 DSH 会话补一条 subagent/model-selection-policy 事件。
 *
 * 用法：
 *   node patch-subagent-policy.mjs <session.v4.jsonl.zstd> [provider/model,...] [--dry-run]
 *
 * 模型列表可以省略：省略时自动从本机 DSH 的 profile 配置里读
 * subagent-model-selection-settings 的 allowedModels。
 *
 * 原理：
 *   DSH 会话文件（session.v4.jsonl.zstd）是多帧 zstd 拼接的 jsonl。
 *   子代理授权事件只在新建会话时写入；老会话没有它，派子代理会报
 *   child LLM route "provider/model" is not allowed for this Session。
 *   本脚本解最后一帧拿到 seq，构造一条新事件，压成一帧追加到文件末尾。
 *   改之前请先备份，改完必须重启 DSH 才会重新加载。
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

function usage() {
  console.error('用法: node patch-subagent-policy.mjs <会话文件路径> [provider/model,...] [--dry-run]')
  console.error('示例: node patch-subagent-policy.mjs session.v4.jsonl.zstd llama/qwen3.5-9b')
  console.error('      （第二个参数省略时，自动从本机 DSH 配置读取 allowedModels）')
  process.exit(1)
}

function stripQuotes(s) {
  const t = s.trim()
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1)
  }
  return t
}

/** 从一份 cordis.patch.yml 文本里读 subagent-model-selection-settings.allowedModels */
function parseAllowedModels(text) {
  const lines = text.split(/\r?\n/)
  let inSection = false
  let inModels = false
  const models = []
  let cur = {}
  for (const line of lines) {
    if (!inSection) {
      if (/^\s*-\s*id:\s*subagent-model-selection-settings\s*$/.test(line)) inSection = true
      continue
    }
    // 下一个 loader 条目开始就结束
    if (/^-\s*id:/.test(line)) break
    if (!inModels) {
      if (/^\s*allowedModels:\s*$/.test(line)) inModels = true
      continue
    }
    const pm = line.match(/^\s*-\s*provider:\s*(.+?)\s*$/)
    if (pm) {
      if (cur.provider && cur.model) models.push(cur)
      cur = { provider: stripQuotes(pm[1]) }
      continue
    }
    const mm = line.match(/^\s*model:\s*(.+?)\s*$/)
    if (mm) {
      cur.model = stripQuotes(mm[1])
      continue
    }
    // 缩进变浅的非列表行：allowedModels 段结束
    if (/^\s{0,3}\S/.test(line) && !/^\s*-/.test(line)) break
  }
  if (cur.provider && cur.model) models.push(cur)
  return models.length > 0 ? models : null
}

/** 找本机的 DSH 家目录，遍历 profiles/<name>/cordis.patch.yml 找 allowedModels */
function readAllowedModelsFromDsh() {
  const home = process.env.USERPROFILE || process.env.HOME || ''
  const roots = [process.env.DSH_HOME, path.join(home, '.dsh')].filter(Boolean)
  for (const root of roots) {
    const profilesDir = path.join(root, 'profiles')
    if (!fs.existsSync(profilesDir)) continue
    let dirs = []
    try {
      dirs = fs.readdirSync(profilesDir, { withFileTypes: true }).filter((e) => e.isDirectory())
    } catch {
      continue
    }
    for (const dir of dirs) {
      const file = path.join(profilesDir, dir.name, 'cordis.patch.yml')
      if (!fs.existsSync(file)) continue
      try {
        const models = parseAllowedModels(fs.readFileSync(file, 'utf8'))
        if (models) return { file, models }
      } catch {}
    }
  }
  return null
}

function parseModelList(modelsArg) {
  return modelsArg.split(',').map((s) => {
    const trimmed = s.trim()
    const slash = trimmed.indexOf('/')
    if (slash <= 0 || slash === trimmed.length - 1) {
      console.error(`模型格式不对: ${trimmed}（应为 provider/model）`)
      process.exit(1)
    }
    return { provider: trimmed.slice(0, slash), model: trimmed.slice(slash + 1) }
  })
}

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const positional = args.filter((a) => a !== '--dry-run')

const file = positional[0]
if (!file) usage()
if (!fs.existsSync(file)) {
  console.error(`文件不存在: ${file}`)
  process.exit(1)
}

let allowedModels
const modelsArg = positional[1]
if (modelsArg) {
  allowedModels = parseModelList(modelsArg)
} else {
  const fromDsh = readAllowedModelsFromDsh()
  if (!fromDsh) {
    console.error('没有传模型列表，也没能从本机 DSH 配置里读到 allowedModels。')
    console.error('请手动传：node patch-subagent-policy.mjs <会话文件> provider/model')
    console.error('provider/model 就是报错里 child LLM route "provider/model" 引号中的那一段。')
    process.exit(1)
  }
  allowedModels = fromDsh.models
  console.log('从 DSH 配置读到 allowedModels:', fromDsh.file)
}

const buf = fs.readFileSync(file)
const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
let last = -1
let idx = 0
while ((idx = buf.indexOf(magic, idx)) !== -1) {
  last = idx
  idx += 4
}
if (last < 0) {
  throw new Error('没找到 zstd 帧，这看起来不是 DSH 的 session.v4.jsonl.zstd 文件')
}

const text = zlib.zstdDecompressSync(buf.subarray(last)).toString('utf8')
const lines = text.split('\n').filter(Boolean)
if (lines.length === 0) {
  throw new Error('最后一帧是空的，无法确定 seq')
}
const lastEvent = JSON.parse(lines[lines.length - 1])
console.log('最后一帧最后事件:', lastEvent.type, 'seq=', lastEvent.seq)

const nextSeq = (lastEvent.seq ?? 0) + 1
const event = {
  type: 'subagent/model-selection-policy',
  seq: nextSeq,
  time: Date.now(),
  data: { allowedModels },
}
const line = JSON.stringify(event) + '\n'
const frame = zlib.zstdCompressSync(Buffer.from(line, 'utf8'))

console.log('将要追加 seq=' + nextSeq + ':', JSON.stringify(allowedModels))
if (dryRun) {
  console.log('[dry-run] 未写入。去掉 --dry-run 才会真正追加。')
  process.exit(0)
}
fs.appendFileSync(file, frame)
console.log('已追加。重启 DSH 后生效。')
