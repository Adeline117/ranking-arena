#!/usr/bin/env node
// 阶段 3 第 6 项：12-16 集中失败的时间分布和错误信息（只读）。
// 口径与 2.1 B 相同：失败 = 未过数量校验的非派生快照 + 终态为 processing_failed 的抓取尝试。
// 日期按 UTC。DAY 可用环境变量 AUDIT_DAY 覆盖。
import { withReadOnly, saveOut, mdTable } from './_db.mjs'

const DAY = process.env.AUDIT_DAY || '2026-12-16'
await withReadOnly(async (q) => {
  const now = (await q(`SELECT now() AS now`))[0].now
  let md = `## 12-16 集中失败\n\n测量时间：${now.toISOString()}。日期 ${DAY}（UTC）。\n\n`
  const P = [DAY]
  const WIN = `a.recorded_started_at >= $1::date AND a.recorded_started_at < $1::date + 1`

  const byState = await q(
    `SELECT COALESCE(o.terminal_state, '(无终态记录)') AS terminal_state, o.failure_stage, o.reason_code,
            o.termination_reason, count(*)::int AS n, count(DISTINCT a.source_slug)::int AS 来源数,
            min(a.recorded_started_at) AS 最早, max(a.recorded_started_at) AS 最晚
       FROM arena.leaderboard_acquisition_attempts a
       LEFT JOIN arena.leaderboard_acquisition_outcomes o USING (attempt_seq)
      WHERE ${WIN} GROUP BY 1,2,3,4 ORDER BY n DESC`,
    P
  )
  md += `### A. 当天全部抓取尝试，按终态和原因分组\n\n` + mdTable(byState) + '\n'

  const byHour = await q(
    `SELECT to_char(date_trunc('hour', a.recorded_started_at), 'HH24:00') AS 小时,
            count(*)::int AS 尝试,
            count(*) FILTER (WHERE o.terminal_state = 'processing_failed')::int AS processing_failed,
            count(DISTINCT a.source_slug) FILTER (WHERE o.terminal_state = 'processing_failed')::int AS 失败来源数,
            count(*) FILTER (WHERE o.attempt_seq IS NULL)::int AS 无终态
       FROM arena.leaderboard_acquisition_attempts a
       LEFT JOIN arena.leaderboard_acquisition_outcomes o USING (attempt_seq)
      WHERE ${WIN} GROUP BY 1 ORDER BY 1`,
    P
  )
  md += `### B. 按小时\n\n` + mdTable(byHour) + '\n'

  const bySource = await q(
    `SELECT a.source_slug, count(*)::int AS processing_failed,
            min(a.recorded_started_at) AS 最早, max(a.recorded_started_at) AS 最晚,
            string_agg(DISTINCT COALESCE(o.failure_stage,'—') || ' / ' || COALESCE(o.reason_code,'—'), '; ') AS 阶段和原因,
            string_agg(DISTINCT a.worker_region, ',') AS 节点,
            string_agg(DISTINCT left(a.runner_git_sha, 9), ',') AS 运行版本
       FROM arena.leaderboard_acquisition_attempts a
       JOIN arena.leaderboard_acquisition_outcomes o USING (attempt_seq)
      WHERE ${WIN} AND o.terminal_state = 'processing_failed' GROUP BY 1 ORDER BY 2 DESC, 1`,
    P
  )
  md += `### C. processing_failed 按来源\n\n` + mdTable(bySource) + '\n'

  const snapFail = await q(
    `SELECT s.slug, sn.timeframe, count(*)::int AS 未过核对快照, min(sn.scraped_at) AS 最早, max(sn.scraped_at) AS 最晚,
            min(sn.actual_count) AS 最少人数, max(sn.expected_count) AS 预期人数
       FROM arena.leaderboard_snapshots sn JOIN arena.sources s ON s.id = sn.source_id
      WHERE sn.scraped_at >= $1::date AND sn.scraped_at < $1::date + 1 AND NOT sn.is_derived AND NOT sn.count_check_passed
      GROUP BY 1,2 ORDER BY 1,2`,
    P
  )
  md += `### D. 当天未过数量核对的快照\n\n` + mdTable(snapFail) + '\n'

  // 对比：前后各两天每天 processing_failed 数
  const around = await q(
    `SELECT to_char(a.recorded_started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS 日期, count(*)::int AS 尝试,
            count(*) FILTER (WHERE o.terminal_state = 'processing_failed')::int AS processing_failed,
            count(DISTINCT a.source_slug) FILTER (WHERE o.terminal_state = 'processing_failed')::int AS 失败来源数
       FROM arena.leaderboard_acquisition_attempts a
       LEFT JOIN arena.leaderboard_acquisition_outcomes o USING (attempt_seq)
      WHERE a.recorded_started_at >= $1::date - 3 AND a.recorded_started_at < $1::date + 2 GROUP BY 1 ORDER BY 1`,
    P
  )
  md += `### E. 前后几天对比\n\n` + mdTable(around) + '\n'

  // 失败尝试的诊断记录位置（只列前 10 条，供人工取证）
  const diag = await q(
    `SELECT a.attempt_seq, a.source_slug, a.timeframe, a.recorded_started_at, o.recorded_completed_at,
            o.failure_stage, o.reason_code, o.termination_reason, o.acquisition_state, o.population_state,
            o.capture_evidence_state, o.observed_population, o.diagnostic_storage_path
       FROM arena.leaderboard_acquisition_attempts a
       JOIN arena.leaderboard_acquisition_outcomes o USING (attempt_seq)
      WHERE ${WIN} AND o.terminal_state = 'processing_failed' ORDER BY a.recorded_started_at LIMIT 12`,
    P
  )
  md += `### F. 失败尝试明细（最早 12 条）\n\n` + mdTable(diag) + '\n'
  saveOut('73-failures-1216.json', { byState, byHour, bySource, snapFail, around, diag })
  saveOut('73-failures-1216.md', md)
  console.log(md)
})
