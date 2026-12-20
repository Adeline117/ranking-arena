#!/usr/bin/env node
// 差距分析后续（#1667）：gate_futures 7D 榜两次跳变（12-12 +377、12-15 -302）前后的成员对比（只读，按快照窄查）。
import { withReadOnly, saveOut } from './_db.mjs'
await withReadOnly(async (q) => {
  const rows = async (id) => {
    const [s] = await q(`SELECT id, scraped_at FROM arena.leaderboard_snapshots WHERE id=$1`, [id])
    return q(
      `SELECT e.trader_id, e.rank, e.raw FROM arena.leaderboard_entries e
        WHERE e.snapshot_id = $1 AND e.scraped_at BETWEEN $2::timestamptz - interval '1 second' AND $2::timestamptz + interval '1 second'`,
      [s.id, s.scraped_at]
    )
  }
  const out = {}
  for (const [name, a, b] of [
    ['up_12-12', 41968, 42164],
    ['down_12-15', 43106, 43229],
  ]) {
    const ra = await rows(a),
      rb = await rows(b)
    const sa = new Set(ra.map((r) => String(r.trader_id))),
      sb = new Set(rb.map((r) => String(r.trader_id)))
    const added = rb.filter((r) => !sa.has(String(r.trader_id)))
    const gone = ra.filter((r) => !sb.has(String(r.trader_id)))
    const stat = (list, at) => {
      const n = list.length || 1
      const num = (v) => Number(v)
      const age = list
        .map((r) => (at - num(r.raw.last_trade_time) * 1000) / 86400000)
        .sort((x, y) => x - y)
      return {
        n: list.length,
        roiZero: list.filter((r) => num(r.raw.profit_rate) === 0).length,
        roiNeg: list.filter((r) => num(r.raw.profit_rate) < 0).length,
        tradeNumZero: list.filter((r) => num(r.raw.trade_num) === 0).length,
        followers0: list.filter((r) => num(r.raw.curr_follow_num) === 0).length,
        lastTradeAgeDays: {
          p10: age[Math.floor(n * 0.1)],
          p50: age[Math.floor(n * 0.5)],
          p90: age[Math.floor(n * 0.9)],
          max: age.at(-1),
        },
        leadingDaysLe7: list.filter((r) => num(r.raw.leading_days) <= 7).length,
      }
    }
    const [sa0] = await q(`SELECT scraped_at FROM arena.leaderboard_snapshots WHERE id=$1`, [a])
    const [sb0] = await q(`SELECT scraped_at FROM arena.leaderboard_snapshots WHERE id=$1`, [b])
    const stats = {
      added: stat(added, +sb0.scraped_at),
      stayedAfter: stat(
        rb.filter((r) => sa.has(String(r.trader_id))),
        +sb0.scraped_at
      ),
      gone: stat(gone, +sa0.scraped_at),
      stayedBefore: stat(
        ra.filter((r) => sb.has(String(r.trader_id))),
        +sa0.scraped_at
      ),
    }
    console.log(JSON.stringify(stats, null, 1))
    out[name] = {
      stats,
      before: ra.length,
      after: rb.length,
      added: added.length,
      gone: gone.length,
      addedSample: added.slice(0, 8).map((r) => r.raw),
      goneSample: gone.slice(0, 8).map((r) => r.raw),
      addedRanks: added.map((r) => r.rank).sort((x, y) => x - y),
      goneRanks: gone.map((r) => r.rank).sort((x, y) => x - y),
    }
    console.log(name, ra.length, rb.length, 'added', added.length, 'gone', gone.length)
  }
  saveOut('90a-gap-gate-7d-jump.json', out)
  console.log(JSON.stringify(out['up_12-12'].addedSample[0]))
})
