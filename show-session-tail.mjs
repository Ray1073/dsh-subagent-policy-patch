#!/usr/bin/env node
/**
 * 看一个 DSH 会话文件的头部信息和最后几条用户消息。
 * 用来确认拖给补丁脚本的是不是你要补的那个会话。
 *
 * 用法：
 *   node show-session-tail.mjs <session.v4.jsonl.zstd>
 *
 * 输出：
 *   id / createdAt / cwd
 *   最后三条用户消息
 */
import fs from 'node:fs'
import zlib from 'node:zlib'

const file = process.argv[2]
if (!file) {
  console.error('用法: node show-session-tail.mjs <会话文件路径>')
  process.exit(1)
}
if (!fs.existsSync(file)) {
  console.error(`文件不存在: ${file}`)
  process.exit(1)
}

const buf = fs.readFileSync(file)
const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const positions = []
let idx = 0
while ((idx = buf.indexOf(magic, idx)) !== -1) { positions.push(idx); idx += 4 }

let header = null
const users = []
for (let i = 0; i < positions.length; i++) {
  const start = positions[i]
  const end = i + 1 < positions.length ? positions[i + 1] : buf.length
  try {
    const text = zlib.zstdDecompressSync(buf.subarray(start, end)).toString('utf8')
    for (const line of text.split('\n').filter(Boolean)) {
      try {
        const e = JSON.parse(line)
        if (e.type === 'session') header = e
        if (e.type === 'user/message') {
          const blocks = e.data?.content ?? e.content ?? []
          const txt = JSON.stringify(blocks).slice(0, 200)
          users.push({ seq: e.seq, time: new Date(e.time).toISOString(), txt })
        }
      } catch {}
    }
  } catch {}
}
console.log('id:', header?.id, 'createdAt:', new Date(header?.createdAt).toISOString(), 'cwd:', header?.cwd)
console.log('last 3 user messages:')
for (const u of users.slice(-3)) console.log(JSON.stringify(u))
