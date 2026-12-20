#!/usr/bin/env node
// 差距分析后续（#1667）：gate_futures 7D 榜 12-05 到 12-19 每次抓取的行数和自报总数，看数量为什么来回跳（只读，窄查询）。
import { withReadOnly, saveOut } from './_db.mjs'
await withReadOnly(async (q) => {
  const snaps = await q(
    `SELECT sn.id, sn.scraped_at, sn.expected_count, sn.actual_count, sn.count_check_passed, sn.meta
       FROM arena.leaderboard_snapshots sn JOIN arena.sources s ON s.id = sn.source_id
      WHERE s.slug = 'gate_futures' AND sn.timeframe = 7 AND NOT sn.is_derived
        AND sn.scraped_at >= '2026-12-05' AND sn.scraped_at < '2026-12-20'
      ORDER BY sn.scraped_at`
  )
  saveOut('89-gap-gate-7d-counts.json', snaps)
  let prev = null
  for (const s of snaps) {
    const key = `${s.expected_count}/${s.actual_count}/${s.count_check_passed}`
    if (key !== prev)
      console.log(s.id, s.scraped_at.toISOString(), key, JSON.stringify(s.meta).slice(0, 300))
    prev = key
  }
  console.log('total', snaps.length)
})
