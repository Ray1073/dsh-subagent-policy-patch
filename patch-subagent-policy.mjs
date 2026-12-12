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
if (buf.subarray(0, 4).compare(magic) !== 0) {
  throw new Error('文件不是以 zstd 帧开头，这看起来不是 DSH 的 session.v4.jsonl.zstd 文件')
}

// ---- 纯 JS 解析 zstd 帧头，只算帧边界，不解压 ----
// 参考 RFC 8878 帧头格式。DSH 的帧都是常规参数（无字典、单段或带内容长度）。
function zstdFrameSize(b, off) {
  if (b.readUInt32LE(off) >>> 0 !== 0xfd2fb528) throw new Error(`偏移 ${off} 不是 zstd 帧头`)
  let p = off + 4
  const fhd = b[p++]
  const single = (fhd >> 5) & 1
  const fcsFlag = (fhd >> 6) & 3
  const dictFlag = fhd & 3
  if (!single) p++ // Window_Descriptor
  p += [0, 1, 2, 4][dictFlag] // Dictionary_ID
  p += single && fcsFlag === 0 ? 1 : [0, 2, 4, 8][fcsFlag] // Frame_Content_Size
  // 逐块走：Block_Header 3 字节小端
  while (true) {
    const bh = b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)
    p += 3
    const last = bh & 1
    const type = (bh >> 1) & 3
    const size = bh >>> 3
    if (type === 0 || type === 2) p += size // Raw / Compressed：负载=声明尺寸
    else if (type === 1) p += 1             // RLE：负载恒 1 字节
    else throw new Error(`偏移 ${p - 3} 保留块类型`)
    if (last) break
  }
  if (fhd & 0x04) p += 4 // Content_Checksum
  return p - off
}

// ---- 逐帧定位并解压（每帧单独解，DSH 逐帧校验）----
const frames = []
let offset = 0
while (offset < buf.length) {
  const size = zstdFrameSize(buf, offset)
  const raw = buf.subarray(offset, offset + size)
  const text = zlib.zstdDecompressSync(raw).toString('utf8')
  frames.push({ start: offset, size, text })
  offset += size
}
const allText = frames.map((f) => f.text).join('')
const lines = allText.split('\n').filter(Boolean)
if (lines.length === 0) throw new Error('解出来是空的')
const events = lines.map((l) => JSON.parse(l))
const lastEvent = events[events.length - 1]
console.log('帧数:', frames.length, '事件数:', events.length, '最后事件:', lastEvent.type, 'seq=', lastEvent.seq)

const modelListText = allowedModels.map((m) => m.provider + '/' + m.model).join(', ')
// DSH 只认第一条 model-selection-policy，后面的忽略——必须改写第一条所在的那一帧
const policyLineIdx = lines.findIndex((l) => l.includes('"subagent/model-selection-policy"'))

let outBuf
if (policyLineIdx >= 0) {
  const ev = JSON.parse(lines[policyLineIdx])
  console.log('已有早期策略事件 seq=' + ev.seq + '，改写它所在的帧（追加无效，DSH 只认第一条）')
  ev.data.allowedModels = allowedModels
  lines[policyLineIdx] = JSON.stringify(ev)
  // 找出该行属于哪一帧（按各帧行数累计）
  let acc = 0
  let frameIdx = -1
  for (let i = 0; i < frames.length; i++) {
    const n = frames[i].text.split('\n').filter(Boolean).length
    if (policyLineIdx < acc + n) { frameIdx = i; break }
    acc += n
  }
  if (frameIdx < 0) throw new Error('定位策略事件所在帧失败')
  // 只重压那一帧（带校验和，与 DSH 写入参数一致），其余帧字节原样保留
  const fr = frames[frameIdx]
  const frLines = fr.text.split('\n').filter(Boolean)
  const localIdx = policyLineIdx - acc
  frLines[localIdx] = lines[policyLineIdx]
  const newPlain = Buffer.from(frLines.join('\n') + '\n', 'utf8')
  const newFrame = zlib.zstdCompressSync(newPlain, {
    params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 },
  })
  console.log(`重压帧 #${frameIdx}（原 ${fr.size}B → 新 ${newFrame.length}B，带校验和），其余 ${frames.length - 1} 帧原样保留`)
  outBuf = Buffer.concat([
    buf.subarray(0, fr.start),
    newFrame,
    buf.subarray(fr.start + fr.size),
  ])
} else {
  const nextSeq = (lastEvent.seq ?? 0) + 1
  const event = { type: 'subagent/model-selection-policy', seq: nextSeq, time: Date.now(), data: { allowedModels } }
  const newFrame = zlib.zstdCompressSync(Buffer.from(JSON.stringify(event) + '\n', 'utf8'), {
    params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 },
  })
  console.log('无早期策略事件，追加新帧 seq=' + nextSeq)
  outBuf = Buffer.concat([buf, newFrame])
}

console.log('模型列表:', modelListText)
if (dryRun) {
  console.log('')
  console.log('=== dry-run，未写入 ===')
  process.exit(0)
}
fs.writeFileSync(file, outBuf)
console.log('')
console.log('=== 已写入 ===')
console.log(modelListText)
console.log('重启 DSH 后生效。')
