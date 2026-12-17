#!/usr/bin/env node
// 只读：打印指定表的列清单（来自 information_schema），用于脚本对照真实结构。
// 用法：node scripts/audit/01-columns.mjs schema.table [schema.table ...]
import { withReadOnly } from './_db.mjs'

const targets = process.argv.slice(2)
await withReadOnly(async (q) => {
  for (const t of targets) {
    const [schema, name] = t.split('.')
    const cols = await q(
      `SELECT column_name, data_type FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position`,
      [schema, name]
    )
    console.log(`\n== ${t}\n` + cols.map((c) => `${c.column_name}:${c.data_type}`).join(', '))
  }
})
