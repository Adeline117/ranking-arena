#!/usr/bin/env node
// 2.2 补充：公开榜单展示行里的可疑值计数（只读）。只计数，不判断原因。
//   sign_mismatch  ROI 与 PnL 符号相反（一正一负）
//   roi_below_-100 ROI < -100%
//   both_zero      ROI = 0 且 PnL = 0
//   roi_at_cap     |ROI| >= 10000（钳顶值）
//   no_currency    pnl_currency 为空
//   no_handle      没有显示名
import { withReadOnly, saveOut, mdTable } from './_db.mjs'

await withReadOnly(async (q) => {
  const now = (await q(`SELECT now() AS now`))[0].now
  let md = `## 2.2 补充：展示行可疑值计数\n\n测量时间：${now.toISOString()}。口径同 2.2（public.public_ranked_leaderboard）。\n\n`
  const all = []
  for (const season of ['7D', '30D', '90D']) {
    const rows = await q(
      `SELECT source, count(*)::int AS n,
              count(*) FILTER (WHERE (roi > 0 AND pnl < 0) OR (roi < 0 AND pnl > 0))::int AS sign_mismatch,
              count(*) FILTER (WHERE roi < -100)::int AS "roi_below_-100",
              count(*) FILTER (WHERE roi = 0 AND pnl = 0)::int AS both_zero,
              count(*) FILTER (WHERE abs(roi) >= 10000)::int AS roi_at_cap,
              count(*) FILTER (WHERE pnl_currency IS NULL)::int AS no_currency,
              count(*) FILTER (WHERE handle IS NULL OR handle = '')::int AS no_handle
         FROM public.public_ranked_leaderboard WHERE season_id = $1 GROUP BY source ORDER BY source`,
      [season]
    )
    const keys = [
      'n',
      'sign_mismatch',
      'roi_below_-100',
      'both_zero',
      'roi_at_cap',
      'no_currency',
      'no_handle',
    ]
    const total = { source: '**合计**' }
    for (const k of keys) total[k] = rows.reduce((a, r) => a + r[k], 0)
    for (const r of rows) all.push({ season, ...r })
    md += `### ${season}\n\n` + mdTable([...rows, total]) + '\n'
  }
  const ex = await q(`
    (SELECT 'sign_mismatch' AS kind, season_id, source, source_trader_id, roi, pnl FROM public.public_ranked_leaderboard
      WHERE season_id = '90D' AND ((roi > 0 AND pnl < 0) OR (roi < 0 AND pnl > 0)) ORDER BY abs(pnl) DESC LIMIT 5)
    UNION ALL
    (SELECT 'roi_below_-100', season_id, source, source_trader_id, roi, pnl FROM public.public_ranked_leaderboard
      WHERE season_id = '90D' AND roi < -100 ORDER BY roi LIMIT 5)`)
  md += `### 例子（90D，各取 5 个）\n\n` + mdTable(ex)
  saveOut('25-sanity.json', { all, ex })
  saveOut('25-sanity.md', md)
  console.log(md)
})
