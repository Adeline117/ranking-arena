#!/usr/bin/env node
// 阶段 3 第 3 项补充：bitget_futures 符号相反的抽样行不在最近一次 90 天抓取里，
// 这里找它们最近 21 天在任一窗口榜单抓取里出现的记录和原始返回（只读）。
// 名单来自 out/70-diag-samples.json（sign_mismatch/bitget_futures 加抽查名单 #5 #6）。
import { readFileSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'
import { withReadOnly, saveOut } from './_db.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const prev = JSON.parse(readFileSync(resolve(here, 'out/70-diag-samples.json'), 'utf8'))
const people = prev.groups
  .filter((g) => g.source === 'bitget_futures')
  .flatMap((g) => g.people.map((p) => ({ kind: g.kind, ...p })))
const ids = [...new Set(people.filter((p) => p.trader).map((p) => p.trader.id))]

await withReadOnly(async (q) => {
  const idx = await q(
    `SELECT indexdef FROM pg_indexes WHERE schemaname = 'arena' AND tablename = 'leaderboard_entries'`
  )
  const snaps = await q(
    `SELECT id, timeframe, scraped_at, actual_count, is_derived, count_check_passed
       FROM arena.leaderboard_snapshots
      WHERE source_id = 1 AND scraped_at > now() - interval '21 days' ORDER BY scraped_at DESC`
  )
  const rows = await q(
    `SELECT e.trader_id, e.timeframe, e.snapshot_id, e.scraped_at, e.rank, e.headline_roi, e.headline_pnl, e.raw
       FROM arena.leaderboard_entries e
      WHERE e.trader_id = ANY($1) AND e.scraped_at > now() - interval '21 days'
      ORDER BY e.trader_id, e.timeframe, e.scraped_at DESC`,
    [ids]
  )
  // 每人每窗口只留最近一条，另记出现次数
  const latest = {}
  for (const r of rows) {
    const k = `${r.trader_id}/${r.timeframe}`
    if (!latest[k]) latest[k] = { ...r, appearances: 0 }
    latest[k].appearances++
  }
  const out = {
    indexes: idx.map((i) => i.indexdef),
    snapshots_21d: { count: snaps.length, by_timeframe: {} },
    people: people.map((p) => ({
      kind: p.kind,
      source_trader_id: p.board.source_trader_id,
      board: {
        rank: p.board.rank,
        roi: p.board.roi,
        pnl: p.board.pnl,
        data_as_of: p.board.data_as_of,
      },
      stats: p.stats && {
        roi: p.stats.roi,
        pnl: p.stats.pnl,
        as_of: p.stats.as_of,
        extras: p.stats.extras,
      },
      entries: Object.values(latest).filter((l) => p.trader && l.trader_id === p.trader.id),
    })),
  }
  for (const s of snaps) {
    const b = (out.snapshots_21d.by_timeframe[s.timeframe] ||= {
      n: 0,
      latest: s.scraped_at,
      latest_count: s.actual_count,
    })
    b.n++
  }
  saveOut('71-diag-bitget-entries.json', out)
  for (const p of out.people) {
    console.log(
      '--',
      p.kind,
      p.source_trader_id,
      'board',
      JSON.stringify(p.board),
      'stats',
      p.stats?.roi,
      p.stats?.pnl,
      p.stats?.as_of
    )
    for (const e of p.entries) {
      const items = (e.raw?.itemVoList || [])
        .map((i) => `${i.showColumnCode}=${i.comparedValue}`)
        .join(' ')
      console.log(
        '   tf',
        e.timeframe,
        'at',
        e.scraped_at.toISOString(),
        'x',
        e.appearances,
        'roi',
        e.headline_roi,
        'pnl',
        e.headline_pnl,
        '|',
        items,
        '| keys',
        Object.keys(e.raw || {})
          .join(',')
          .slice(0, 300)
      )
    }
    if (!p.entries.length) console.log('   近 21 天榜单抓取里没有这个人')
  }
  console.log(JSON.stringify(out.snapshots_21d), out.indexes.join('\n'))
})
