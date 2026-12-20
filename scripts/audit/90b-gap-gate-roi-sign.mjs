#!/usr/bin/env node
// 差距分析后续（#1667）：gate_futures 三个窗口最新一份通过的榜里，收益率的正负分布（只读，三份快照）。
import { withReadOnly, saveOut } from './_db.mjs'
await withReadOnly(async (q) => {
  const out = []
  for (const tf of [7, 30, 90]) {
    const [s] = await q(
      `SELECT sn.id, sn.scraped_at, sn.actual_count FROM arena.leaderboard_snapshots sn JOIN arena.sources s ON s.id=sn.source_id
        WHERE s.slug='gate_futures' AND sn.timeframe=$1 AND NOT sn.is_derived AND sn.count_check_passed AND sn.scraped_at >= '2026-12-19'
        ORDER BY sn.scraped_at DESC LIMIT 1`,
      [tf]
    )
    const [r] = await q(
      `SELECT count(*)::int n, count(*) FILTER (WHERE (e.raw->>'profit_rate')::numeric > 0)::int pos,
              count(*) FILTER (WHERE (e.raw->>'profit_rate')::numeric = 0)::int zero,
              count(*) FILTER (WHERE (e.raw->>'profit_rate')::numeric < 0)::int neg,
              min((e.raw->>'profit_rate')::numeric) min_roi,
              count(*) FILTER (WHERE (e.raw->>'trade_num')::numeric = 0)::int trade0
         FROM arena.leaderboard_entries e
        WHERE e.snapshot_id=$1 AND e.scraped_at BETWEEN $2::timestamptz - interval '1 second' AND $2::timestamptz + interval '1 second'`,
      [s.id, s.scraped_at]
    )
    out.push({ tf, snapshot: s.id, at: s.scraped_at, ...r })
  }
  saveOut('90b-gap-gate-roi-sign.json', out)
  console.log(JSON.stringify(out))
})
