#!/usr/bin/env node
/**
 * 检查一个 DSH 会话文件里有没有 subagent/model-selection-policy 事件。
 *
 * 用法：
 *   node check-session-policy.mjs <session.v4.jsonl.zstd>
 *
 * 输出：
 *   last event: 最后一个事件的类型和 seq
 *   policy events: 所有 subagent/model-selection-policy 事件
 */
import fs from 'node:fs'
import zlib from 'node:zlib'

const file = process.argv[2]
if (!file) {
  console.error('用法: node check-session-policy.mjs <会话文件路径>')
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

const found = []
let last = null
for (let i = 0; i < positions.length; i++) {
  const start = positions[i]
  const end = i + 1 < positions.length ? positions[i + 1] : buf.length
  try {
    const text = zlib.zstdDecompressSync(buf.subarray(start, end)).toString('utf8')
    for (const line of text.split('\n').filter(Boolean)) {
      try {
        const e = JSON.parse(line)
        last = e
        if (e.type === 'subagent/model-selection-policy') found.push(e)
      } catch {}
    }
  } catch {}
}
console.log('last event:', last?.type, 'seq=', last?.seq)
console.log('policy events:', JSON.stringify(found, null, 1))
if (found.length > 0) {
  console.log('')
  console.log('⭐ DSH 只认第一条。生效的模型列表:')
  for (const m of found[0].data.allowedModels) console.log('  ' + m.provider + '/' + m.model)
  if (found.length > 1) console.log(`（后面还有 ${found.length - 1} 条同类事件，DSH 会忽略）`)
}
