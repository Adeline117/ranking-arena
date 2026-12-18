#!/usr/bin/env node
// 阶段 3 第 1–3 项：对三类可疑行抽样，取出交易所原始返回（只读）。
//   both_zero      ROI = 0 且 PnL = 0
//   roi_below_-100 ROI < -100%
//   sign_mismatch  ROI 与 PnL 符号相反
// 口径：public.public_ranked_leaderboard，season_id = '90D'。
// 抽样：固定种子 md5 排序，每个来源 5 人，可重跑（榜单变了名单会变）。
// 对每个人取三处数据：
//   board  公开榜单行（leaderboard_ranks）
//   entry  该来源 90 天窗口最近一次通过人数核对的抓取里，这个人的榜单行和交易所原始返回 raw
//   stats  arena.trader_stats 里这个人 90 天窗口的一行（主页指标）
import { withReadOnly, saveOut, mdTable } from './_db.mjs'

const SEED = 'arena-diagnosis-v1'
const PLAN = {
  both_zero: ['bitget_spot', 'htx_spot', 'xt', 'toobit_futures', 'bitunix', 'bybit_mt5'],
  'roi_below_-100': ['phemex', 'htx_futures'],
  sign_mismatch: ['bitget_futures', 'toobit_futures', 'xt'],
}
const COND = {
  both_zero: `roi = 0 AND pnl = 0`,
  'roi_below_-100': `roi < -100`,
  sign_mismatch: `((roi > 0 AND pnl < 0) OR (roi < 0 AND pnl > 0))`,
}
// 抽查名单（2.4）里点名要包含的两行：按名单里的来源和交易员 ID 追加
const EXTRA = process.env.AUDIT_EXTRA ? JSON.parse(process.env.AUDIT_EXTRA) : []

await withReadOnly(async (q) => {
  const now = (await q(`SELECT now() AS now`))[0].now
  const srcMap = await q(
    `SELECT id, slug, COALESCE(meta->>'legacy_platform', slug) AS public_name FROM arena.sources`
  )
  const byPublic = Object.fromEntries(srcMap.map((s) => [s.public_name, s]))
  const out = { measured_at: now, seed: SEED, groups: [] }
  let md = `## 阶段 3 抽样：原始返回对照\n\n测量时间：${now.toISOString()}。口径：public.public_ranked_leaderboard，90D。种子 ${SEED}。\n\n`

  async function detail(kind, source, rows) {
    const src = byPublic[source]
    const snap = (
      await q(
        `SELECT id, scraped_at, actual_count, is_derived FROM arena.leaderboard_snapshots
          WHERE source_id = $1 AND timeframe = 90 AND count_check_passed
          ORDER BY scraped_at DESC LIMIT 1`,
        [src.id]
      )
    )[0]
    const ids = rows.map((r) => r.source_trader_id)
    const traders = await q(
      `SELECT id, exchange_trader_id, nickname, trader_kind, first_seen_at, last_seen_at
         FROM arena.traders WHERE source_id = $1 AND exchange_trader_id = ANY($2)`,
      [src.id, ids]
    )
    const tid = traders.map((t) => t.id)
    const entries = snap
      ? await q(
          `SELECT trader_id, rank, headline_roi, headline_pnl, headline_win_rate, currency, scraped_at, raw
             FROM arena.leaderboard_entries
            WHERE snapshot_id = $1 AND timeframe = 90 AND trader_id = ANY($2)
              AND scraped_at BETWEEN $3::timestamptz - interval '1 second' AND $3::timestamptz + interval '1 second'`,
          [snap.id, tid, snap.scraped_at]
        )
      : []
    const stats = await q(
      `SELECT trader_id, as_of, currency, roi, pnl, sharpe, mdd, win_rate, win_positions, total_positions,
              copier_pnl, copier_count, aum, volume, extras, evidence_metrics, profile_evidence_metrics
         FROM arena.trader_stats WHERE timeframe = 90 AND trader_id = ANY($1)`,
      [tid]
    )
    const people = rows.map((r) => {
      const t = traders.find((x) => x.exchange_trader_id === r.source_trader_id)
      return {
        board: r,
        trader: t || null,
        entry: t ? entries.find((e) => e.trader_id === t.id) || null : null,
        stats: t ? stats.find((s) => s.trader_id === t.id) || null : null,
      }
    })
    out.groups.push({ kind, source, registry_slug: src.slug, snapshot: snap || null, people })
    md += `### ${kind} · ${source}（登记名 ${src.slug}）\n\n最近一次通过核对的 90 天抓取：${snap ? `snapshot ${snap.id}，${snap.scraped_at.toISOString()}，${snap.actual_count} 人，派生=${snap.is_derived}` : '无'}\n\n`
    md += mdTable(
      people.map((p) => ({
        交易员: p.board.source_trader_id,
        榜单名次: p.board.rank,
        'Arena Score': p.board.arena_score,
        '榜单 ROI': p.board.roi,
        '榜单 PnL': p.board.pnl,
        胜率: p.board.win_rate,
        回撤: p.board.max_drawdown,
        笔数: p.board.trades_count,
        跟单: p.board.copiers,
        idle_window: p.board.idle_window,
        '抓取行 ROI': p.entry?.headline_roi,
        '抓取行 PnL': p.entry?.headline_pnl,
        '主页 ROI': p.stats?.roi,
        '主页 PnL': p.stats?.pnl,
        主页笔数: p.stats?.total_positions,
        主页时间: p.stats?.as_of,
      }))
    )
    md += '\n原始返回（arena.leaderboard_entries.raw，逐人）：\n\n'
    for (const p of people) {
      md += `- \`${p.board.source_trader_id}\`：\`${p.entry ? JSON.stringify(p.entry.raw) : '该次抓取里没有这个人'}\`\n`
    }
    md += '\n'
  }

  for (const [kind, sources] of Object.entries(PLAN)) {
    for (const source of sources) {
      const rows = await q(
        `SELECT source, source_trader_id, handle, rank, arena_score, arena_score_v3, arena_score_v4, roi, pnl,
                win_rate, max_drawdown, sharpe_ratio, trades_count, copiers, followers, score_completeness,
                idle_window, mdd_contradiction, roi_basis, pnl_currency, data_as_of, computed_at
           FROM public.public_ranked_leaderboard
          WHERE season_id = '90D' AND source = $1 AND ${COND[kind]}
          ORDER BY md5($2 || source || source_trader_id) LIMIT 5`,
        [source, SEED]
      )
      await detail(kind, source, rows)
    }
  }
  for (const x of EXTRA) {
    const rows = await q(
      `SELECT source, source_trader_id, handle, rank, arena_score, arena_score_v3, arena_score_v4, roi, pnl,
              win_rate, max_drawdown, sharpe_ratio, trades_count, copiers, followers, score_completeness,
              idle_window, mdd_contradiction, roi_basis, pnl_currency, data_as_of, computed_at
         FROM public.public_ranked_leaderboard
        WHERE season_id = '90D' AND source = $1 AND source_trader_id = $2`,
      [x.source, x.id]
    )
    await detail(`抽查名单 #${x.n}`, x.source, rows)
  }

  // 双零行在榜单里的位置和分数
  const pos = await q(
    `SELECT source, count(*)::int AS 行数,
            count(*) FILTER (WHERE roi = 0 AND pnl = 0)::int AS 双零行,
            min(rank) FILTER (WHERE roi = 0 AND pnl = 0) AS 双零最高名次,
            percentile_disc(0.5) WITHIN GROUP (ORDER BY rank) FILTER (WHERE roi = 0 AND pnl = 0) AS 双零名次中位,
            max(rank) FILTER (WHERE roi = 0 AND pnl = 0) AS 双零最低名次,
            max(rank) AS 该来源最低名次,
            min(arena_score) FILTER (WHERE roi = 0 AND pnl = 0) AS 双零最低分,
            max(arena_score) FILTER (WHERE roi = 0 AND pnl = 0) AS 双零最高分,
            count(*) FILTER (WHERE roi = 0 AND pnl = 0 AND idle_window)::int AS 双零且标记空窗,
            count(*) FILTER (WHERE idle_window)::int AS 标记空窗总数,
            count(*) FILTER (WHERE roi = 0 AND pnl = 0 AND COALESCE(trades_count,0) > 0)::int AS 双零但有笔数
       FROM public.public_ranked_leaderboard WHERE season_id = '90D'
      GROUP BY source HAVING count(*) FILTER (WHERE roi = 0 AND pnl = 0) > 0 ORDER BY 3 DESC`
  )
  md +=
    `### 双零行在 90D 榜单里的位置和分数（按来源）\n\n名次是全榜名次（跨来源）。\n\n` + mdTable(pos)
  const tot = await q(
    `SELECT count(*)::int AS 全榜行数, max(rank) AS 全榜最低名次,
            count(*) FILTER (WHERE roi = 0 AND pnl = 0 AND rank <= 100)::int AS 前100里双零,
            count(*) FILTER (WHERE roi = 0 AND pnl = 0 AND rank <= 1000)::int AS 前1000里双零,
            count(*) FILTER (WHERE roi = 0 AND pnl = 0 AND rank <= 5000)::int AS 前5000里双零
       FROM public.public_ranked_leaderboard WHERE season_id = '90D'`
  )
  md += '\n' + mdTable(tot)
  out.position = pos
  out.position_total = tot
  saveOut('70-diag-samples.json', out)
  saveOut('70-diag-samples.md', md)
  console.log(md.length, 'chars written')
})
