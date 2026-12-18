#!/usr/bin/env node
// 差距分析后续（#1619）：12-13 → 12-14 从 bitget_futures 90D 榜消失的人，原始行里有什么共同点（只读）。
import { withReadOnly, saveOut } from './_db.mjs'
await withReadOnly(async (q) => {
  const snaps = await q(
    `SELECT DISTINCT ON ((sn.scraped_at AT TIME ZONE 'UTC')::date) sn.id, sn.scraped_at
       FROM arena.leaderboard_snapshots sn JOIN arena.sources s ON s.id = sn.source_id
      WHERE s.slug = 'bitget_futures' AND sn.timeframe = 90 AND NOT sn.is_derived AND sn.count_check_passed
        AND sn.scraped_at >= '2026-12-13' AND sn.scraped_at < '2026-12-15'
      ORDER BY (sn.scraped_at AT TIME ZONE 'UTC')::date, sn.scraped_at DESC`
  )
  const [a, b] = snaps
  const rows = async (s) =>
    q(
      `SELECT e.trader_id, e.rank, e.raw FROM arena.leaderboard_entries e
        WHERE e.snapshot_id = $1 AND e.scraped_at BETWEEN $2::timestamptz - interval '1 second' AND $2::timestamptz + interval '1 second'`,
      [s.id, s.scraped_at]
    )
  const ra = await rows(a),
    rb = await rows(b)
  const inB = new Set(rb.map((r) => r.trader_id))
  const gone = ra.filter((r) => !inB.has(r.trader_id)),
    stay = ra.filter((r) => inB.has(r.trader_id))
  // 对每个标量键，统计取值分布在两组里的差别（只看取值种类不多的键）。
  const dist = (group) => {
    const m = {}
    for (const r of group)
      for (const [k, v] of Object.entries(r.raw || {})) {
        if (v !== null && typeof v === 'object') continue
        ;(m[k] ??= {})[String(v)] = ((m[k] ??= {})[String(v)] || 0) + 1
      }
    return m
  }
  const dg = dist(gone),
    ds = dist(stay)
  const diff = {}
  for (const k of Object.keys({ ...dg, ...ds })) {
    const vals = new Set([...Object.keys(dg[k] || {}), ...Object.keys(ds[k] || {})])
    if (vals.size > 8) continue
    diff[k] = { gone: dg[k] || {}, stay: ds[k] || {} }
  }
  const out = {
    gone: gone.length,
    stay: stay.length,
    keys: Object.keys(ra[0]?.raw || {}),
    low_cardinality_keys: diff,
  }
  saveOut('85-gap-bitget-gone-raw.json', out)
  console.log(JSON.stringify(out, null, 1).slice(0, 6000))
})
