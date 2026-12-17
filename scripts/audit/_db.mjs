// 上线审计共用的只读数据库连接。
// 保证只读：会话级 default_transaction_read_only=on，任何写语句都会被 Postgres 拒绝。
// 保证轻量：单连接、语句超时 25 秒、不并发。
import { config } from 'dotenv'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'
import { existsSync, mkdirSync, writeFileSync } from 'fs'
import pg from 'pg'

const here = dirname(fileURLToPath(import.meta.url))
// 环境文件：优先 AUDIT_ENV_FILE，其次仓库根的 .env.local，最后主仓库目录的 .env.local
for (const p of [
  process.env.AUDIT_ENV_FILE,
  resolve(here, '../../.env.local'),
  resolve(process.env.HOME || '', 'ranking-arena/.env.local'),
].filter(Boolean)) {
  if (existsSync(p)) {
    config({ path: p })
    break
  }
}

const url =
  process.env.AUDIT_DATABASE_URL || process.env.SUPABASE_DB_URL || process.env.DATABASE_URL
if (!url) {
  console.error('缺少 AUDIT_DATABASE_URL / SUPABASE_DB_URL / DATABASE_URL')
  process.exit(1)
}

export async function withReadOnly(fn) {
  const client = new pg.Client({ connectionString: url, application_name: 'launch-audit-readonly' })
  await client.connect()
  try {
    await client.query('SET default_transaction_read_only = on')
    await client.query("SET statement_timeout = '25s'")
    await client.query("SET lock_timeout = '3s'")
    return await fn(async (sql, params) => (await client.query(sql, params)).rows)
  } finally {
    await client.end()
  }
}

export function saveOut(name, data) {
  const dir = resolve(here, 'out')
  mkdirSync(dir, { recursive: true })
  const file = resolve(dir, name)
  writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2))
  return file
}

export function mdTable(rows, cols) {
  if (!rows.length) return '（无数据）\n'
  const keys = cols || Object.keys(rows[0])
  const fmt = (v) =>
    v === null || v === undefined
      ? '—'
      : v instanceof Date
        ? v.toISOString().replace('.000Z', 'Z')
        : String(v)
  return (
    [
      `| ${keys.join(' | ')} |`,
      `| ${keys.map(() => '---').join(' | ')} |`,
      ...rows.map((r) => `| ${keys.map((k) => fmt(r[k]).replace(/\|/g, '\\|')).join(' | ')} |`),
    ].join('\n') + '\n'
  )
}
