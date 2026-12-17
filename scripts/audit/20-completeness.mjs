#!/usr/bin/env node
// 2.2 完整性（只读）。
// 口径：只统计公开榜单实际展示的那批交易员 = 视图 public.public_ranked_leaderboard（按窗口分别查询）。
// 每个来源×窗口给出 ROI、PnL、胜率、最大回撤、Arena Score 的非空比例。
import { withReadOnly, saveOut, mdTable } from './_db.mjs'

const pct = (a, b) => (Number(b) ? ((100 * Number(a)) / Number(b)).toFixed(1) + '%' : '—')

await withReadOnly(async (q) => {
  const now = (await q(`SELECT now() AS now`))[0].now
  let md = `## 2.2 完整性\n\n测量时间：${now.toISOString()}。口径：公开视图 public.public_ranked_leaderboard 中当前展示的行，不是全表。\n\n`
  const all = []
  for (const season of ['7D', '30D', '90D']) {
    const rows = await q(
      `SELECT source, count(*)::int AS n,
              count(roi)::int AS roi, count(pnl)::int AS pnl, count(win_rate)::int AS win_rate,
              count(max_drawdown)::int AS mdd, count(arena_score)::int AS score
         FROM public.public_ranked_leaderboard WHERE season_id = $1 GROUP BY source ORDER BY source`,
      [season]
    )
    for (const r of rows) all.push({ season, ...r })
    const total = rows.reduce(
      (a, r) => ({
        n: a.n + r.n,
        roi: a.roi + r.roi,
        pnl: a.pnl + r.pnl,
        win_rate: a.win_rate + r.win_rate,
        mdd: a.mdd + r.mdd,
        score: a.score + r.score,
      }),
      { n: 0, roi: 0, pnl: 0, win_rate: 0, mdd: 0, score: 0 }
    )
    const view = [...rows, { source: '**合计**', ...total }].map((r) => ({
      来源: r.source,
      展示人数: r.n,
      ROI: pct(r.roi, r.n),
      PnL: pct(r.pnl, r.n),
      胜率: pct(r.win_rate, r.n),
      最大回撤: pct(r.mdd, r.n),
      'Arena Score': pct(r.score, r.n),
    }))
    md += `### ${season}\n\n` + mdTable(view) + '\n'
  }
  saveOut('20-completeness.json', all)
  saveOut('20-completeness.md', md)
  console.log(md)
})
