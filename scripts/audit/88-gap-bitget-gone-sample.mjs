#!/usr/bin/env node
// 差距分析后续（#1619）：取 12-13 15:09Z 在榜、12-14 06:09Z 不在榜的几个 bitget_futures 90D 账户的公开标识，供页面核对。只读。
import { withReadOnly, saveOut } from './_db.mjs'
await withReadOnly(async (q) => {
  const rows = (id, at) =>
    q(
      `SELECT e.trader_id, e.rank, e.raw FROM arena.leaderboard_entries e
        WHERE e.snapshot_id = $1 AND e.scraped_at BETWEEN $2::timestamptz - interval '1 second' AND $2::timestamptz + interval '1 second'`,
      [id, at]
    )
  const rb = await rows(42626, '2026-12-13T15:09:25.425Z')
  const ra = await rows(42865, '2026-12-14T06:09:47.430Z')
  const inAfter = new Set(ra.map((r) => r.trader_id))
  const gone = rb.filter((r) => !inAfter.has(r.trader_id)).sort((a, b) => a.rank - b.rank)
  const pick = (r) => ({
    rank: r.rank,
    traderUid: r.raw.traderUid,
    portfolioId: r.raw.portfolioId,
    type: r.raw.type,
    portfolioType: r.raw.portfolioType,
    keys: undefined,
  })
  const stay = rb
    .filter((r) => inAfter.has(r.trader_id) && String(r.raw.portfolioType) === '2')
    .sort((a, b) => a.rank - b.rank)
  const out = {
    raw_keys: Object.keys(rb[0].raw),
    gone_sample: gone
      .filter((r) => String(r.raw.portfolioType) === '2')
      .slice(0, 6)
      .map(pick),
    stay_sample: stay.slice(0, 3).map(pick),
    gone_first_raw: gone[0].raw,
  }
  saveOut('88-gap-bitget-gone-sample.json', out)
  console.log(JSON.stringify(out, null, 1).slice(0, 5000))
})
