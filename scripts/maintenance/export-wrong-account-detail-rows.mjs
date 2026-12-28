#!/usr/bin/env node
// Export the rows that 20261227202100_cleanup_wrong_account_detail_rows_per_trader.sql
// deletes (#1676), before it is applied. The migration has no SQL rollback;
// this export is the only copy.
//
// Read-only: the session sets default_transaction_read_only, so a write is
// refused by PostgreSQL. One connection, one source and one table at a time.
// Use the direct connection (port 5432): a transaction-mode pooler does not
// keep the session setting. The statements are SELECT-only either way.
//
// Usage: DATABASE_URL=... node scripts/maintenance/export-wrong-account-detail-rows.mjs <output-dir>
// Writes <output-dir>/<table>.<source>.jsonl (mode 600) and manifest.json with
// the row count and sha256 of every file. Prints counts only, never row data.
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import pg from 'pg'

const SOURCES = ['bitget_spot', 'bitget_cfd', 'blofin_spot']
const TABLES = ['positions_current', 'position_history', 'copier_records']

const outDir = process.argv[2]
const url = process.env.DATABASE_URL
if (!outDir || !url) {
  console.error('usage: DATABASE_URL=... export-wrong-account-detail-rows.mjs <output-dir>')
  process.exit(2)
}
const dir = resolve(outDir)
mkdirSync(dir, { recursive: true, mode: 0o700 })

const client = new pg.Client({ connectionString: url, application_name: 'wrong-account-export' })
await client.connect()
const manifest = { migration: '20261227202100', exported_at: new Date().toISOString(), files: [] }
try {
  await client.query('SET default_transaction_read_only = on')
  await client.query("SET statement_timeout = '60s'")
  for (const slug of SOURCES) {
    for (const table of TABLES) {
      // The table name comes from the fixed list above, never from input.
      const { rows } = await client.query(
        // ::text, written unparsed: parsing into JavaScript numbers would round
        // long numerics. Ordered by the text so two exports of the same rows
        // have the same sha256.
        `SELECT pg_catalog.to_jsonb(r)::text AS row
           FROM arena.traders AS t
           JOIN arena.sources AS s ON s.id = t.source_id
           JOIN arena.${table} AS r ON r.trader_id = t.id
          WHERE s.slug = $1
          ORDER BY r.trader_id, 1`,
        [slug]
      )
      const body = rows.map((r) => r.row).join('\n') + (rows.length ? '\n' : '')
      const name = `${table}.${slug}.jsonl`
      writeFileSync(resolve(dir, name), body, { mode: 0o600 })
      const sha256 = createHash('sha256').update(body).digest('hex')
      manifest.files.push({ name, source: slug, table, rows: rows.length, sha256 })
      console.log(`${name}: ${rows.length} rows`)
    }
  }
} finally {
  await client.end()
}
writeFileSync(resolve(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', {
  mode: 0o600,
})
console.log(`total: ${manifest.files.reduce((n, f) => n + f.rows, 0)} rows in ${dir}`)
