#!/usr/bin/env node
// 阶段 3 第 4 项：缺输入对 Arena Score 的影响（只读）。
// 口径：public.public_ranked_leaderboard。名次 rank 是各自榜单（rank_board）内的名次。
// 空窗行（idle_window，ROI=0 且 PnL=0，固定 0.01 分）单独列出，不混进“无回撤”组。
import { withReadOnly, saveOut, mdTable } from './_db.mjs'

const Q = (expr) => `
  SELECT season_id AS 窗口, rank_board AS 榜单, ${expr} AS 分组, count(*)::int AS 人数,
         round(min(arena_score), 2) AS 最低,
         round((percentile_cont(0.25) WITHIN GROUP (ORDER BY arena_score))::numeric, 2) AS q1,
         round((percentile_cont(0.5) WITHIN GROUP (ORDER BY arena_score))::numeric, 2) AS 中位数,
         round((percentile_cont(0.75) WITHIN GROUP (ORDER BY arena_score))::numeric, 2) AS q3,
         round(max(arena_score), 2) AS 最高,
         count(*) FILTER (WHERE rank <= 100)::int AS 前100,
         count(*) FILTER (WHERE rank <= 500)::int AS 前500,
         count(*) FILTER (WHERE rank <= 1000)::int AS 前1000
    FROM public.public_ranked_leaderboard
   GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`

await withReadOnly(async (q) => {
  const now = (await q(`SELECT now() AS now`))[0].now
  let md = `## Arena Score 缺输入的影响\n\n测量时间：${now.toISOString()}。口径：public.public_ranked_leaderboard。名次是各榜单内名次。\n\n`
  const out = {}
  const sections = [
    [
      'A. 按有无最大回撤',
      `CASE WHEN idle_window THEN '3 空窗行' WHEN max_drawdown IS NULL THEN '2 无回撤' ELSE '1 有回撤' END`,
    ],
    [
      'B. 按有无 Sharpe',
      `CASE WHEN idle_window THEN '3 空窗行' WHEN sharpe_ratio IS NULL THEN '2 无 Sharpe' ELSE '1 有 Sharpe' END`,
    ],
    [
      'C. 按有无胜率',
      `CASE WHEN idle_window THEN '3 空窗行' WHEN win_rate IS NULL THEN '2 无胜率' ELSE '1 有胜率' END`,
    ],
    [
      'D. 按有无交易笔数',
      `CASE WHEN idle_window THEN '3 空窗行' WHEN trades_count IS NULL THEN '2 无笔数' ELSE '1 有笔数' END`,
    ],
    [
      'E. 按 score_completeness',
      `CASE WHEN idle_window THEN '空窗行' ELSE COALESCE(score_completeness, '(空)') END`,
    ],
  ]
  for (const [title, expr] of sections) {
    const rows = await q(Q(expr))
    out[title] = rows
    md += `### ${title}\n\n` + mdTable(rows) + '\n'
  }
  // 标记计数：直接读 leaderboard_ranks.score_factors（公开视图只透出两个标记），限定在当前发布批次
  const flags = await q(`
    SELECT r.season_id AS 窗口, count(*)::int AS 行数,
           count(*) FILTER (WHERE r.score_factors->'idle_window' = 'true')::int AS idle_window,
           count(*) FILTER (WHERE r.score_factors->'mdd_contradiction' = 'true')::int AS mdd_contradiction,
           count(*) FILTER (WHERE r.score_factors->'mdd_zero_unverified' = 'true')::int AS mdd_zero_unverified,
           count(*) FILTER (WHERE r.score_factors->'roi_mdd_implausible' = 'true')::int AS roi_mdd_implausible,
           count(*) FILTER (WHERE r.score_factors->'small_capital' = 'true')::int AS small_capital,
           count(*) FILTER (WHERE jsonb_typeof(r.score_factors->'drawdown') = 'null' OR NOT r.score_factors ? 'drawdown')::int AS 回撤因子为空,
           count(*) FILTER (WHERE jsonb_typeof(r.score_factors->'sharpe') = 'null' OR NOT r.score_factors ? 'sharpe')::int AS sharpe因子为空,
           count(*) FILTER (WHERE jsonb_typeof(r.score_factors->'consistency') = 'null' OR NOT r.score_factors ? 'consistency')::int AS 一致性因子为空,
           count(*) FILTER (WHERE r.arena_score IS DISTINCT FROM r.arena_score_v4)::int AS "arena_score≠v4",
           count(*) FILTER (WHERE r.arena_score = r.arena_score_v3)::int AS "arena_score=v3"
      FROM public.leaderboard_ranks r
      JOIN public.public_ranked_leaderboard p ON p.id = r.id
     GROUP BY 1 ORDER BY 1`)
  out.flags = flags
  md += `### F. 评分标记和因子为空的行数（当前公开行）\n\n` + mdTable(flags) + '\n'
  // 各来源缺回撤占比与中位分（90D）
  const bySource = await q(`
    SELECT source AS 来源, count(*)::int AS 行数,
           count(*) FILTER (WHERE idle_window)::int AS 空窗行,
           count(*) FILTER (WHERE NOT idle_window AND max_drawdown IS NULL)::int AS 无回撤,
           count(*) FILTER (WHERE NOT idle_window AND sharpe_ratio IS NULL)::int AS 无sharpe,
           count(*) FILTER (WHERE NOT idle_window AND trades_count IS NULL)::int AS 无笔数,
           round((percentile_cont(0.5) WITHIN GROUP (ORDER BY arena_score) FILTER (WHERE NOT idle_window))::numeric, 2) AS 非空窗中位分,
           round(max(arena_score), 2) AS 最高分,
           count(*) FILTER (WHERE rank <= 100)::int AS 前100
      FROM public.public_ranked_leaderboard WHERE season_id = '90D' GROUP BY 1 ORDER BY 1`)
  out.bySource = bySource
  md += `### G. 90D 各来源缺项与分数\n\n` + mdTable(bySource) + '\n'
  saveOut('72-score-missing-inputs.json', out)
  saveOut('72-score-missing-inputs.md', md)
  console.log(md)
})
