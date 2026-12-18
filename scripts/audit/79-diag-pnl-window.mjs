#!/usr/bin/env node
// 阶段 3 第 3 项补充：PnL 字段是否随窗口变化（只读）。
// 取每个来源 7 / 30 / 90 天各自最近一次通过核对的榜单抓取，按交易员对齐。
// 如果一个人三个窗口的 PnL 完全相同（且不为 0）而 ROI 不同，说明这个 PnL 字段不是按窗口统计的。
import { withReadOnly, saveOut, mdTable } from './_db.mjs'

const SOURCES = [
  'bitget_futures',
  'xt_futures',
  'toobit_futures',
  'bitget_spot',
  'bitunix_futures',
  'bybit_copytrade',
  'binance_futures',
]
await withReadOnly(async (q) => {
  const now = (await q(`SELECT now() AS now`))[0].now
  const rows = []
  for (const slug of SOURCES) {
    const snaps = await q(
      `SELECT DISTINCT ON (sn.timeframe) sn.timeframe, sn.id, sn.scraped_at
         FROM arena.leaderboard_snapshots sn JOIN arena.sources s ON s.id = sn.source_id
        WHERE s.slug = $1 AND sn.count_check_passed AND NOT sn.is_derived AND sn.timeframe IN (7, 30, 90)
        ORDER BY sn.timeframe, sn.scraped_at DESC`,
      [slug]
    )
    const by = Object.fromEntries(snaps.map((s) => [s.timeframe, s]))
    if (!by[7] || !by[30] || !by[90]) {
      rows.push({ 来源: slug, 分组: '缺某个窗口的抓取' })
      continue
    }
    const W = (a, tf) =>
      `${a}.snapshot_id = ${by[tf].id} AND ${a}.timeframe = ${tf}
         AND ${a}.scraped_at BETWEEN '${by[tf].scraped_at.toISOString()}'::timestamptz - interval '1 second'
                                 AND '${by[tf].scraped_at.toISOString()}'::timestamptz + interval '1 second'`
    const group = slug.startsWith('bitget')
      ? `CASE WHEN c.raw ? 'portfolioId' THEN '有 portfolioId' ELSE '无 portfolioId' END`
      : `'全部'`
    const r = await q(
      `SELECT ${group} AS grp, count(*)::int AS n,
              count(*) FILTER (WHERE c.headline_pnl <> 0)::int AS pnl90_nonzero,
              count(*) FILTER (WHERE c.headline_pnl <> 0 AND a.headline_pnl = b.headline_pnl AND b.headline_pnl = c.headline_pnl)::int AS pnl_same_3,
              count(*) FILTER (WHERE c.headline_pnl <> 0 AND a.headline_pnl = b.headline_pnl AND b.headline_pnl = c.headline_pnl
                                 AND NOT (a.headline_roi = b.headline_roi AND b.headline_roi = c.headline_roi))::int AS pnl_same_roi_diff,
              count(*) FILTER (WHERE c.headline_roi <> 0 AND a.headline_roi = b.headline_roi AND b.headline_roi = c.headline_roi)::int AS roi_same_3,
              count(*) FILTER (WHERE (c.headline_roi > 0 AND c.headline_pnl < 0) OR (c.headline_roi < 0 AND c.headline_pnl > 0))::int AS sign_mismatch_90,
              count(*) FILTER (WHERE ((c.headline_roi > 0 AND c.headline_pnl < 0) OR (c.headline_roi < 0 AND c.headline_pnl > 0))
                                 AND a.headline_pnl = b.headline_pnl AND b.headline_pnl = c.headline_pnl)::int AS mismatch_and_pnl_same_3
         FROM arena.leaderboard_entries c
         JOIN arena.leaderboard_entries b ON b.trader_id = c.trader_id AND ${W('b', 30)}
         JOIN arena.leaderboard_entries a ON a.trader_id = c.trader_id AND ${W('a', 7)}
        WHERE ${W('c', 90)}
        GROUP BY 1 ORDER BY 1`
    ).catch((e) => [{ grp: '查询失败：' + e.message }])
    for (const x of r)
      rows.push({
        来源: slug,
        分组: x.grp,
        三个窗口都在榜的人数: x.n,
        '90 天 PnL 非 0': x.pnl90_nonzero,
        '三窗口 PnL 完全相同': x.pnl_same_3,
        '其中 ROI 不全相同': x.pnl_same_roi_diff,
        '三窗口 ROI 完全相同': x.roi_same_3,
        '90 天符号相反': x.sign_mismatch_90,
        '符号相反且三窗口 PnL 相同': x.mismatch_and_pnl_same_3,
      })
  }
  const md =
    `## PnL 字段是否随窗口变化\n\n测量时间：${now.toISOString()}。只统计同时出现在 7 / 30 / 90 天三次抓取里的人。\n\n` +
    mdTable(rows)
  saveOut('79-diag-pnl-window.json', rows)
  saveOut('79-diag-pnl-window.md', md)
  console.log(md)
})
