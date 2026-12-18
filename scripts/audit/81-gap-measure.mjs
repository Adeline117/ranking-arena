#!/usr/bin/env node
// 数据规格差距分析（#1619）用的只读测量。分步执行，每步一个轻查询；任何一步超时都只记失败、继续。
//   A 来源登记表里与规格有关的配置
//   B 每来源每窗口：最近一次通过核对的非派生榜单抓取的人数、预期人数、基线，以及那次抓取的终态和翻页情况
//   C 每来源每窗口：主页指标（trader_stats）各字段的非空人数和最近 7 天更新过的人数
//   D 明细表的规模（用统计信息估算，不做全表计数）和每来源最近 7 天有无新行
//   E 最近 7 天每来源每天的榜单抓取尝试数、主页抓取尝试数
import { withReadOnly, saveOut, mdTable } from './_db.mjs'

await withReadOnly(async (q) => {
  const now = (await q(`SELECT now() AS now`))[0].now
  const out = { now }
  let md = `## 差距分析测量\n\n测量时间：${now.toISOString()}。\n\n`
  const step = async (key, title, fn) => {
    try {
      const rows = await fn()
      out[key] = rows
      md += `### ${title}\n\n` + mdTable(rows) + '\n'
      console.log(key, rows.length, '行')
    } catch (e) {
      out[key] = { error: e.message }
      md += `### ${title}\n\n查询失败：${e.message}\n\n`
      console.log(key, '失败', e.message)
    }
  }

  await step('A_sources', 'A. 来源登记', () =>
    q(`SELECT slug, product_type, trader_kind_scope AS kind, status, serving_mode, timeframes_native AS 原生, timeframes_derived AS 派生,
              expected_count AS 预期人数, page_size AS 每页, pagination_kind AS 翻页,
              cadence_tier_a::text AS 榜单间隔, cadence_tier_b::text AS 主页间隔, cadence_tier_d::text AS 持仓间隔,
              deep_profile_topn AS 主页前N, positions_topn AS 持仓前N, fetch_region AS 出口, rate_budget_ms AS 间隔毫秒,
              COALESCE(meta->>'legacy_platform', slug) AS 公开名, meta->>'series_backfill_topn' AS 序列回填前N
         FROM arena.sources ORDER BY slug`)
  )

  await step('B_counts', 'B. 最近一次通过核对的原生榜单抓取', () =>
    q(`SELECT s.slug, sn.timeframe AS 窗口, sn.scraped_at AS 抓取时间, sn.actual_count AS 抓到人数, sn.expected_count AS 预期人数,
              sn.baseline_used AS 基线
         FROM arena.sources s
         CROSS JOIN LATERAL (
           SELECT DISTINCT ON (timeframe) timeframe, scraped_at, actual_count, expected_count, baseline_used
             FROM arena.leaderboard_snapshots
            WHERE source_id = s.id AND NOT is_derived AND count_check_passed AND scraped_at > now() - interval '30 days'
            ORDER BY timeframe, scraped_at DESC) sn
        ORDER BY s.slug, sn.timeframe`)
  )

  await step('B_outcomes', 'B2. 最近一次有终态的榜单抓取的翻页情况', () =>
    q(`SELECT a.source_slug AS slug, a.timeframe AS 窗口, a.recorded_started_at AS 开始, o.terminal_state AS 终态, o.termination_reason AS 停止原因,
              o.reported_population AS 交易所报的总数, o.observed_population AS 看到, o.accepted_population AS 接受,
              o.rejected_row_count AS 拒绝, o.deduplicated_row_count AS 去重, o.source_page_count AS 页数,
              o.reported_page_count AS 交易所报的页数, o.caller_limited AS 调用方限量, o.safety_limited AS 安全限量
         FROM (SELECT DISTINCT ON (a.source_slug, a.timeframe) a.attempt_seq, a.source_slug, a.timeframe, a.recorded_started_at
                 FROM arena.leaderboard_acquisition_attempts a
                 JOIN arena.leaderboard_acquisition_outcomes o USING (attempt_seq)
                WHERE a.recorded_started_at > now() - interval '3 days' AND o.terminal_state <> 'processing_failed'
                ORDER BY a.source_slug, a.timeframe, a.recorded_started_at DESC) a
         JOIN arena.leaderboard_acquisition_outcomes o USING (attempt_seq)
        ORDER BY 1, 2`)
  )

  // C 分来源执行，避免一次扫全表
  const srcs = await q(`SELECT id, slug FROM arena.sources ORDER BY slug`)
  const C = []
  for (const s of srcs) {
    try {
      const rows = await q(
        `SELECT $2::text AS slug, st.timeframe AS 窗口, count(*)::int AS 人数,
                count(*) FILTER (WHERE st.as_of > now() - interval '7 days')::int AS "7天内更新",
                count(st.roi)::int AS roi, count(st.pnl)::int AS pnl, count(st.win_rate)::int AS 胜率, count(st.mdd)::int AS 回撤,
                count(st.sharpe)::int AS sharpe, count(st.win_positions)::int AS 盈利笔数, count(st.total_positions)::int AS 总笔数,
                count(st.copier_pnl)::int AS 跟单者收益, count(st.copier_count)::int AS 跟单人数, count(st.aum)::int AS aum,
                count(st.volume)::int AS 成交量, count(st.holding_duration_avg)::int AS 持仓时长,
                count(st.trading_preferences)::int AS 交易偏好,
                count(*) FILTER (WHERE st.profile_evidence_metrics IS NOT NULL AND cardinality(st.profile_evidence_metrics) > 0)::int AS 有主页证据
           FROM arena.trader_stats st JOIN arena.traders t ON t.id = st.trader_id
          WHERE t.source_id = $1 AND t.last_seen_at > now() - interval '7 days'
          GROUP BY st.timeframe ORDER BY st.timeframe`,
        [s.id, s.slug]
      )
      C.push(...rows)
    } catch (e) {
      C.push({ slug: s.slug, 窗口: '查询失败 ' + e.message.slice(0, 40) })
    }
  }
  out.C_stats = C
  md +=
    `### C. 主页指标各字段的非空人数（只算最近 7 天在榜单里出现过的交易员）\n\n` + mdTable(C) + '\n'
  console.log('C_stats', C.length, '行')

  await step('D_sizes', 'D. 明细表规模（统计信息估算）', () =>
    q(`SELECT p.relname AS 表, sum(c.reltuples)::bigint AS 估算行数, pg_size_pretty(sum(pg_total_relation_size(c.oid))) AS 占用, count(*)::int AS 分区数
         FROM pg_class p JOIN pg_namespace n ON n.oid = p.relnamespace
         LEFT JOIN pg_inherits i ON i.inhparent = p.oid
         JOIN pg_class c ON c.oid = COALESCE(i.inhrelid, p.oid)
        WHERE n.nspname = 'arena' AND p.relname IN ('positions_current','position_history','order_records','transfer_history','copier_records',
              'leaderboard_entries','leaderboard_snapshots','trader_stats','traders','raw_objects','trader_series','trader_metric_series')
        GROUP BY 1 ORDER BY 2 DESC NULLS LAST`)
  )

  await step('D_series_tables', 'D2. arena 里名字含 series / curve / history / daily 的表', () =>
    q(`SELECT c.relname AS 表, c.relkind AS 类型, c.reltuples::bigint AS 估算行数
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'arena' AND c.relkind IN ('r','p','v','m') AND NOT c.relispartition
          AND (c.relname ~ 'series|curve|history|daily|equity|first_party|quality|capab')
        ORDER BY 1`)
  )

  await step('E_board_attempts', 'E. 最近 7 天每来源的榜单抓取尝试数和页数', () =>
    q(`SELECT a.source_slug AS slug, count(*)::int AS 尝试数, round(count(*) / 7.0, 1) AS 每天尝试,
              sum(COALESCE(o.source_page_count, 0))::bigint AS 总页数, round(sum(COALESCE(o.source_page_count, 0)) / 7.0) AS 每天页数,
              count(*) FILTER (WHERE o.terminal_state = 'processing_failed')::int AS 失败
         FROM arena.leaderboard_acquisition_attempts a
         LEFT JOIN arena.leaderboard_acquisition_outcomes o USING (attempt_seq)
        WHERE a.recorded_started_at > now() - interval '7 days' GROUP BY 1 ORDER BY 1`)
  )

  await step('E_profile_attempts', 'E2. 最近 7 天每来源的主页抓取尝试数', () =>
    q(`SELECT s.slug, count(*)::int AS 尝试数, round(count(*) / 7.0) AS 每天尝试, count(DISTINCT a.trader_id)::int AS 涉及交易员,
              count(*) FILTER (WHERE o.terminal_state IS DISTINCT FROM 'complete')::int AS 非complete,
              string_agg(DISTINCT a.timeframe::text, ',') AS 窗口
         FROM arena.profile_acquisition_attempts a JOIN arena.sources s ON s.id = a.source_id
         LEFT JOIN arena.profile_acquisition_outcomes o USING (attempt_seq)
        WHERE a.recorded_started_at > now() - interval '7 days' GROUP BY 1 ORDER BY 1`)
  )

  await step(
    'F_raw_objects',
    'F. 最近 7 天原始对象按任务类型的数量（每个对象对应一次或一批请求的原始返回）',
    () =>
      q(`SELECT job_type AS 任务类型, count(*)::bigint AS 对象数, round(count(*) / 7.0) AS 每天, pg_size_pretty(sum(bytes)::bigint) AS 字节
         FROM arena.raw_objects WHERE fetched_at > now() - interval '7 days' GROUP BY 1 ORDER BY 2 DESC`)
  )

  saveOut('81-gap-measure.json', out)
  saveOut('81-gap-measure.md', md)
})
