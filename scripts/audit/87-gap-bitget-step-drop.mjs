#!/usr/bin/env node
// 差距分析后续（#1619）：bitget_futures 90D 在 12-13 15:09Z（1,440）到 20:09Z（1,254）之间的一步下降。
// 消失的人在同一时刻的 7D、30D 榜里是否也消失；原始行的 type / portfolioType 分布。只读，按快照窄查。
import { withReadOnly, saveOut } from './_db.mjs'
await withReadOnly(async (q) => {
  const near = async (tf, lo, hi) =>
    await q(
      `SELECT sn.id, sn.scraped_at, sn.actual_count FROM arena.leaderboard_snapshots sn JOIN arena.sources s ON s.id = sn.source_id
          WHERE s.slug='bitget_futures' AND sn.timeframe=$1 AND NOT sn.is_derived AND sn.scraped_at >= $2 AND sn.scraped_at < $3
          ORDER BY sn.scraped_at`,
      [tf, lo, hi]
    )
  const rows = async (s) =>
    q(
      `SELECT e.trader_id, e.rank, e.raw->>'type' AS type, e.raw->>'portfolioType' AS ptype, e.raw->>'profitRate' AS roi
         FROM arena.leaderboard_entries e
        WHERE e.snapshot_id = $1 AND e.scraped_at BETWEEN $2::timestamptz - interval '1 second' AND $2::timestamptz + interval '1 second'`,
      [s.id, s.scraped_at]
    )
  const out = {}
  const tally = (list) => {
    const m = {}
    for (const r of list)
      m[`type=${r.type},portfolioType=${r.ptype}`] =
        (m[`type=${r.type},portfolioType=${r.ptype}`] || 0) + 1
    return m
  }
  let gone90 = null
  for (const tf of [90, 30, 7]) {
    const before = (await near(tf, '2026-12-13T12:00Z', '2026-12-13T17:00Z')).at(-1)
    // 90D 在 20:09Z 到 12-14 01:09Z 的四次抓取都被人数校验拦下、没有落行，取 06:09Z 第一份通过的。
    const after =
      tf === 90
        ? (await near(tf, '2026-12-14T06:00Z', '2026-12-14T07:00Z'))[0]
        : (await near(tf, '2026-12-14T05:00Z', '2026-12-14T07:00Z'))[0]
    if (!before || !after) {
      out[tf] = { before, after }
      continue
    }
    const rb = await rows(before),
      ra = await rows(after)
    const inAfter = new Set(ra.map((r) => r.trader_id)),
      inBefore = new Set(rb.map((r) => r.trader_id))
    const gone = rb.filter((r) => !inAfter.has(r.trader_id))
    const added = ra.filter((r) => !inBefore.has(r.trader_id))
    if (tf === 90) gone90 = new Set(gone.map((r) => r.trader_id))
    out[tf] = {
      before: { id: before.id, at: before.scraped_at, rows: rb.length, by_type: tally(rb) },
      after: { id: after.id, at: after.scraped_at, rows: ra.length, by_type: tally(ra) },
      gone: gone.length,
      gone_by_type: tally(gone),
      added: added.length,
      added_by_type: tally(added),
      gone90_present_before: gone90 ? rb.filter((r) => gone90.has(r.trader_id)).length : null,
      gone90_present_after: gone90 ? ra.filter((r) => gone90.has(r.trader_id)).length : null,
    }
  }
  saveOut('87-gap-bitget-step-drop.json', out)
  console.log(JSON.stringify(out, null, 1))
})
