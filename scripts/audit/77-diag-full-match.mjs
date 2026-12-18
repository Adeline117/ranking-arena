#!/usr/bin/env node
// 阶段 3 第 1–3 项补充：不只看抽样，把 90D 榜上全部可疑行与“最近一次通过核对的 90 天榜单抓取”
// 里同一个人的抓取值逐行比对（只读）。抓取值 headline_roi / headline_pnl 是适配器从交易所原始返回解析出来的，
// 所以“榜单值 = 抓取值”说明可疑值在抓取那一刻就已经是这样，不是评分或发布环节改出来的。
import { withReadOnly, saveOut, mdTable } from './_db.mjs'

const KINDS = {
  both_zero: `p.roi = 0 AND p.pnl = 0`,
  'roi_below_-100': `p.roi < -100`,
  sign_mismatch: `((p.roi > 0 AND p.pnl < 0) OR (p.roi < 0 AND p.pnl > 0))`,
}
await withReadOnly(async (q) => {
  const now = (await q(`SELECT now() AS now`))[0].now
  const sources = await q(
    `SELECT s.id, s.slug, COALESCE(s.meta->>'legacy_platform', s.slug) AS public_name,
            (SELECT sn.id FROM arena.leaderboard_snapshots sn WHERE sn.source_id = s.id AND sn.timeframe = 90
                AND sn.count_check_passed ORDER BY sn.scraped_at DESC LIMIT 1) AS snap_id,
            (SELECT sn.scraped_at FROM arena.leaderboard_snapshots sn WHERE sn.source_id = s.id AND sn.timeframe = 90
                AND sn.count_check_passed ORDER BY sn.scraped_at DESC LIMIT 1) AS snap_at,
            (SELECT sn.is_derived FROM arena.leaderboard_snapshots sn WHERE sn.source_id = s.id AND sn.timeframe = 90
                AND sn.count_check_passed ORDER BY sn.scraped_at DESC LIMIT 1) AS snap_derived
       FROM arena.sources s`
  )
  const rows = []
  for (const [kind, cond] of Object.entries(KINDS)) {
    const present = await q(
      `SELECT p.source, count(*)::int AS n FROM public.public_ranked_leaderboard p
        WHERE p.season_id = '90D' AND ${cond} GROUP BY 1 ORDER BY 2 DESC`
    )
    for (const pr of present) {
      const s = sources.find((x) => x.public_name === pr.source)
      if (!s || !s.snap_id) {
        rows.push({ 类型: kind, 来源: pr.source, 榜单行数: pr.n, 抓取里找到: '无可用抓取' })
        continue
      }
      const r = (
        await q(
          `SELECT count(*)::int AS n,
                  count(e.trader_id)::int AS found,
                  count(*) FILTER (WHERE e.trader_id IS NOT NULL AND abs(e.headline_roi - p.roi) <= 0.01)::int AS roi_same,
                  count(*) FILTER (WHERE e.trader_id IS NOT NULL AND abs(e.headline_pnl - p.pnl) <= 0.01)::int AS pnl_same,
                  count(*) FILTER (WHERE e.trader_id IS NOT NULL AND abs(e.headline_roi - p.roi) <= 0.01
                                     AND abs(e.headline_pnl - p.pnl) <= 0.01)::int AS both_same
             FROM public.public_ranked_leaderboard p
             JOIN arena.traders t ON t.source_id = $1 AND t.exchange_trader_id = p.source_trader_id
             LEFT JOIN arena.leaderboard_entries e ON e.snapshot_id = $2 AND e.trader_id = t.id AND e.timeframe = 90
                  AND e.scraped_at BETWEEN $3::timestamptz - interval '1 second' AND $3::timestamptz + interval '1 second'
            WHERE p.season_id = '90D' AND p.source = $4 AND ${cond}`,
          [s.id, s.snap_id, s.snap_at, pr.source]
        )
      )[0]
      rows.push({
        类型: kind,
        来源: pr.source,
        榜单行数: pr.n,
        抓取里找到: r.found,
        'ROI 相同': r.roi_same,
        'PnL 相同': r.pnl_same,
        两项都相同: r.both_same,
        抓取时间: s.snap_at,
        派生抓取: s.snap_derived,
      })
    }
  }
  const md =
    `## 可疑行与抓取值逐行比对（90D）\n\n测量时间：${now.toISOString()}。“相同”指差值不超过 0.01。榜单和抓取不是同一时刻，找不到或不同的行不一定是错。\n\n` +
    mdTable(rows)
  saveOut('77-diag-full-match.json', rows)
  saveOut('77-diag-full-match.md', md)
  console.log(md)
})
