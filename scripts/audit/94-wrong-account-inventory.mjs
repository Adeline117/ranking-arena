#!/usr/bin/env node
// #1637 存量错归属行的清点（只读，逐来源窄查）：bitget_spot / bitget_cfd / blofin_spot 的持仓、历史、跟单者。
import { withReadOnly, saveOut } from './_db.mjs'
await withReadOnly(async (q) => {
  const out = {}
  const src = await q(
    `SELECT id, slug FROM arena.sources WHERE slug IN ('bitget_spot','bitget_cfd','blofin_spot') ORDER BY id`
  )
  out.sources = src
  out.triggers =
    await q(`SELECT c.relname, t.tgname, p.proname FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_proc p ON p.oid=t.tgfoid
     WHERE n.nspname='arena' AND NOT t.tgisinternal AND c.relname IN ('positions_current','position_history','copier_records','copier_snapshot_publications','copier_snapshot_rows','trader_stats')`)
  out.fks =
    await q(`SELECT conrelid::regclass::text child, confrelid::regclass::text parent, conname, confdeltype FROM pg_constraint
     WHERE contype='f' AND (confrelid::regclass::text IN ('arena.copier_snapshot_publications','arena.copier_snapshot_rows','arena.position_history','arena.copier_records','arena.positions_current')
        OR conrelid::regclass::text IN ('arena.copier_snapshot_publications','arena.copier_snapshot_rows'))`)
  for (const t of ['copier_snapshot_publications', 'copier_snapshot_rows'])
    out[t + '_cols'] = (
      await q(
        `SELECT column_name FROM information_schema.columns WHERE table_schema='arena' AND table_name=$1 ORDER BY ordinal_position`,
        [t]
      )
    ).map((c) => c.column_name)
  out.counts = {}
  for (const s of src) {
    const c = {}
    const one = async (name, sql) => {
      try {
        c[name] = (await q(sql, [s.id]))[0]
      } catch (e) {
        c[name] = { error: e.message }
      }
    }
    await one(
      'positions_current',
      `SELECT count(*)::int n, count(DISTINCT p.trader_id)::int traders FROM arena.positions_current p WHERE p.trader_id IN (SELECT id FROM arena.traders WHERE source_id=$1)`
    )
    await one(
      'position_history',
      `SELECT count(*)::int n, count(DISTINCT h.trader_id)::int traders, min(h.closed_at) min_closed, max(h.closed_at) max_closed FROM arena.traders t JOIN arena.position_history h ON h.trader_id=t.id WHERE t.source_id=$1`
    )
    await one(
      'copier_records',
      `SELECT count(*)::int n, count(DISTINCT r.trader_id)::int traders, min(r.ts) min_ts, max(r.ts) max_ts FROM arena.traders t JOIN arena.copier_records r ON r.trader_id=t.id WHERE t.source_id=$1`
    )
    out.counts[s.slug] = c
    console.log(s.slug, JSON.stringify(c))
  }
  saveOut('94-wrong-account-inventory.json', out)
  console.log(JSON.stringify(out.triggers))
  console.log(JSON.stringify(out.fks))
  console.log(
    out.copier_snapshot_publications_cols.join(','),
    '|',
    out.copier_snapshot_rows_cols.join(',')
  )
})
