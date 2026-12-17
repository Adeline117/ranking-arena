#!/usr/bin/env node
// 2.4 补充：逐个 GET 抽查名单（out/40-sample.json）里的 Arena 详情页，记录状态码和标题。先跑 40-sample.mjs。
import { readFileSync, writeFileSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'

const dir = resolve(dirname(fileURLToPath(import.meta.url)), 'out')
const sample = JSON.parse(readFileSync(resolve(dir, '40-sample.json'), 'utf8'))
const lines = []
for (const r of sample) {
  let line
  try {
    const res = await fetch(r['Arena 页面'], {
      headers: { 'User-Agent': 'Arena-Launch-Audit/1.0' },
      signal: AbortSignal.timeout(30_000),
    })
    const body = await res.text()
    line = `${res.status} ${r['平台']} ${((body.match(/<title[^>]*>([^<]*)</i) || [])[1] || '').slice(0, 70)}`
  } catch (e) {
    line = `ERR ${r['平台']} ${e.message}`
  }
  console.log(line)
  lines.push(line)
  await new Promise((s) => setTimeout(s, 300))
}
writeFileSync(resolve(dir, '41-sample-pages.txt'), lines.join('\n') + '\n')
