#!/usr/bin/env node
// 只读：取数前先看清各状态列/枚举的真实取值，避免凭猜测写条件。
import { withReadOnly, mdTable } from './_db.mjs'

await withReadOnly(async (q) => {
  const show = async (title, sql) => console.log(`\n### ${title}\n` + mdTable(await q(sql)))
  await show(
    'arena.sources',
    `SELECT id, slug, adapter_slug, product_type, status, serving_mode, timeframes_native, timeframes_derived, expected_count, cadence_tier_a::text, meta->>'legacy_platform' AS legacy_platform FROM arena.sources ORDER BY slug`
  )
  await show(
    '近 7 天抓取终态分布',
    `SELECT o.terminal_state, o.acquisition_state, o.population_state, count(*) FROM arena.leaderboard_acquisition_attempts a LEFT JOIN arena.leaderboard_acquisition_outcomes o USING (attempt_seq) WHERE a.recorded_started_at > now() - interval '7 days' GROUP BY 1,2,3 ORDER BY 4 DESC`
  )
  await show(
    'attempts 时间范围',
    `SELECT min(recorded_started_at), max(recorded_started_at), count(*) FROM arena.leaderboard_acquisition_attempts`
  )
  await show(
    'serving heads',
    `SELECT season_id, score_cohort_id, sealed_at, rank_valid_until, cardinality(expected_sources) AS n_expected FROM arena.public_ranked_leaderboard_serving_heads`
  )
  await show(
    'snapshots timeframe 取值(近 7 天)',
    `SELECT timeframe, is_derived, count_check_passed, count(*) FROM arena.leaderboard_snapshots WHERE scraped_at > now() - interval '7 days' GROUP BY 1,2,3 ORDER BY 1,2,3`
  )
  await show(
    'isolations',
    `SELECT season_id, filter_source, reasons, first_isolated_at, isolated_at FROM arena.leaderboard_publication_source_isolations`
  )
  await show(
    'pipeline_logs 近 7 天',
    `SELECT job_name, status, count(*), max(started_at) AS last FROM public.pipeline_logs WHERE started_at > now() - interval '7 days' GROUP BY 1,2 ORDER BY 1,2`
  )
})
