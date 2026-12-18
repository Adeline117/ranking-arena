#!/usr/bin/env node
// 把差距分析的正文模板和 83 生成的表汇编成 docs/audit/Arena_data_gap_analysis_v1.md（不连数据库）。
import { readFileSync, writeFileSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'
import { mdTable } from './_db.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const t = JSON.parse(readFileSync(resolve(here, 'out/83-gap-tables.json'), 'utf8'))
const T = {
  reconcile: mdTable(t.rows1),
  volume_summary: mdTable(t.summary),
  volume_board: mdTable(t.topBoard),
  volume_profile: mdTable(t.rows2),
}
let out = readFileSync(resolve(here, 'text-gap-analysis.md'), 'utf8')
out = out.replace(/\{\{(\w+)\}\}/g, (m, k) => {
  if (!(k in T)) throw new Error('未知占位符 ' + k)
  return T[k]
})
const dest = resolve(here, '../../docs/audit/Arena_data_gap_analysis_v1.md')
writeFileSync(dest, out)
console.log('写入', dest, out.split('\n').length, '行')
