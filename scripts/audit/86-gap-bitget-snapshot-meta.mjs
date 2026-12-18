#!/usr/bin/env node
// 差距分析后续（#1619）：bitget_futures 90D 榜 12-12 到 12-18 每次抓取的交易所自报总数和实抓行数（只读，窄查询）。
import { withReadOnly, saveOut } from './_db.mjs'
await withReadOnly(async (q) => {
  const cols = await q(
    `SELECT column_name FROM information_schema.columns WHERE table_schema='arena' AND table_name='leaderboard_snapshots' ORDER BY ordinal_position`
  )
  const names = cols.map((c) => c.column_name)
  const want = [
    'id',
    'scraped_at',
    'timeframe',
    'expected_count',
    'actual_count',
    'reported_total',
    'count_check_passed',
    'meta',
    'board_key',
  ].filter((c) => names.includes(c))
  const snaps = await q(
    `SELECT ${want.map((c) => 'sn.' + c).join(', ')}
       FROM arena.leaderboard_snapshots sn JOIN arena.sources s ON s.id = sn.source_id
      WHERE s.slug = 'bitget_futures' AND sn.timeframe = 90 AND NOT sn.is_derived
        AND sn.scraped_at >= '2026-12-12' AND sn.scraped_at < '2026-12-19'
      ORDER BY sn.scraped_at`
  )
  const out = { columns: names, snapshots: snaps }
  saveOut('86-gap-bitget-snapshot-meta.json', out)
  console.log(names.join(','))
  for (const s of snaps) console.log(JSON.stringify(s).slice(0, 400))
})
