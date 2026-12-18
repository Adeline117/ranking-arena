#!/usr/bin/env node
// 阶段 3 第 5 项：c42387402..origin/main 范围内两个迁移在生产的状态（只读）。
import { withReadOnly, saveOut } from './_db.mjs'

await withReadOnly(async (q) => {
  const out = {}
  out.now = (await q(`SELECT now() AS now`))[0].now
  out.ledger = await q(
    `SELECT version, name FROM supabase_migrations.schema_migrations
      WHERE version IN ('20261216221541', '20261216222443') ORDER BY 1`
  )
  out.ledger_latest = await q(
    `SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version DESC LIMIT 5`
  )
  out.tables_still_exist = await q(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
        AND table_name IN ('funding_rates','open_interest','market_benchmarks','market_conditions')`
  )
  out.functions_still_exist = await q(
    `SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname IN ('get_latest_funding_rates','get_latest_open_interest',
            'get_data_gap_summary','calculate_hot_score','refresh_hot_scores','refresh_hot_scores_incremental',
            'search_posts_with_weight') ORDER BY 1`
  )
  out.posts_hot_score_column = await q(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'posts' AND column_name = 'hot_score'`
  )
  out.feed_rpcs_reference_hot_score_column = await q(
    `SELECT p.proname, (pg_get_functiondef(p.oid) LIKE '%p.hot_score%') AS still_reads_column
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname IN ('get_following_posts_page','get_personalized_feed')`
  )
  saveOut('76-migration-ledger.json', out)
  console.log(JSON.stringify(out, null, 1))
})
