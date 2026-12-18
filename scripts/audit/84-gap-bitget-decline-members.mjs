#!/usr/bin/env node
// 差距分析后续（#1619）：bitget_futures 90D 榜 12-13 → 12-14 少掉的人去了哪（只读）。
// 取 12-13 最后一次、12-14 最后一次、最近一次通过核对的原生 90D 抓取，按 trader_id 比成员；
// 再看少掉的人在 12-13 那次的名次分布、ROI/PnL，以及最近一次抓取里是否回来。
import { withReadOnly, saveOut } from './_db.mjs'

await withReadOnly(async (q) => {
  const snaps = await q(
    `SELECT DISTINCT ON ((sn.scraped_at AT TIME ZONE 'UTC')::date)
            sn.id, (sn.scraped_at AT TIME ZONE 'UTC')::date AS day, sn.scraped_at, sn.actual_count
       FROM arena.leaderboard_snapshots sn JOIN arena.sources s ON s.id = sn.source_id
      WHERE s.slug = 'bitget_futures' AND sn.timeframe = 90 AND NOT sn.is_derived AND sn.count_check_passed
        AND sn.scraped_at >= '2026-12-12' ORDER BY (sn.scraped_at AT TIME ZONE 'UTC')::date, sn.scraped_at DESC`
  )
  const byDay = Object.fromEntries(
    snaps.map((s) => [new Date(s.scraped_at).toISOString().slice(0, 10), s])
  )
  const a = byDay['2026-12-13'],
    b = byDay['2026-12-14'],
    last = snaps[snaps.length - 1]
  const members = async (s) =>
    q(
      `SELECT e.trader_id, e.rank, e.headline_roi, e.headline_pnl
         FROM arena.leaderboard_entries e
        WHERE e.snapshot_id = $1 AND e.scraped_at BETWEEN $2::timestamptz - interval '1 second' AND $2::timestamptz + interval '1 second'`,
      [s.id, s.scraped_at]
    )
  const [ma, mb, ml] = [await members(a), await members(b), await members(last)]
  const setB = new Set(mb.map((r) => r.trader_id)),
    setL = new Set(ml.map((r) => r.trader_id))
  const setA = new Set(ma.map((r) => r.trader_id))
  const gone = ma.filter((r) => !setB.has(r.trader_id))
  const added = mb.filter((r) => !setA.has(r.trader_id))
  const ranks = gone.map((r) => r.rank).sort((x, y) => x - y)
  const pct = (p) => ranks[Math.floor((ranks.length - 1) * p)]
  const absRoi = gone.map((r) => Math.abs(Number(r.headline_roi))).sort((x, y) => x - y)
  const out = {
    snapshots: {
      '12-13': { n: ma.length, at: a.scraped_at },
      '12-14': { n: mb.length, at: b.scraped_at },
      latest: { n: ml.length, at: last.scraped_at },
    },
    gone_13_to_14: gone.length,
    added_13_to_14: added.length,
    gone_rank_min_p25_p50_p75_max: [
      ranks[0],
      pct(0.25),
      pct(0.5),
      pct(0.75),
      ranks[ranks.length - 1],
    ],
    gone_rank_buckets: Object.fromEntries(
      [200, 500, 1000, 1500].map((c) => [`<=${c}`, ranks.filter((x) => x <= c).length])
    ),
    gone_abs_roi_p50_p90_max: [
      absRoi[Math.floor(absRoi.length * 0.5)],
      absRoi[Math.floor(absRoi.length * 0.9)],
      absRoi[absRoi.length - 1],
    ],
    gone_with_abs_roi_below_1pct: absRoi.filter((x) => x < 1).length,
    gone_back_in_latest: gone.filter((r) => setL.has(r.trader_id)).length,
    max_rank_13: Math.max(...ma.map((r) => r.rank)),
    max_rank_14: Math.max(...mb.map((r) => r.rank)),
  }
  saveOut('84-gap-bitget-decline-members.json', out)
  console.log(JSON.stringify(out, null, 1))
})
