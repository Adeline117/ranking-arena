#!/usr/bin/env node
// 2.1 稳定性（只读）。每个来源：
//   A. 最近一次成功抓取（arena.leaderboard_snapshots：非派生且 count_check_passed=true）距今小时数；
//      以及公开榜单各窗口当前展示数据的 source_as_of 距今小时数。
//   B. 过去 7 天每天：抓取尝试数、成功快照数、未过数量校验的快照数、处理失败的尝试数。
//   C. 过去 7 天每天的交易员数量（当天成功快照 actual_count 的最大值，取该来源原生窗口中最大的那个），
//      并标出相邻两天下降 ≥50% 的情况。
// 口径说明写在输出里。日期一律按 UTC 切分。
import { withReadOnly, saveOut, mdTable } from './_db.mjs'

await withReadOnly(async (q) => {
  const now = (await q(`SELECT now() AS now`))[0].now
  let md = `## 2.1 稳定性\n\n测量时间（数据库 now()）：${now.toISOString()}；日期按 UTC 切分。\n\n`

  // A. 最近一次成功抓取
  const last = await q(`
    SELECT s.slug, s.status, s.serving_mode,
           max(ls.scraped_at) FILTER (WHERE NOT ls.is_derived AND ls.count_check_passed) AS last_ok_scrape,
           round((extract(epoch FROM now() - max(ls.scraped_at) FILTER (WHERE NOT ls.is_derived AND ls.count_check_passed)) / 3600)::numeric, 1) AS hours_since_ok,
           max(ls.scraped_at) AS last_any_snapshot
      FROM arena.sources s
      LEFT JOIN arena.leaderboard_snapshots ls
        ON ls.source_id = s.id AND ls.scraped_at > now() - interval '30 days'
     GROUP BY s.slug, s.status, s.serving_mode
     ORDER BY hours_since_ok DESC NULLS FIRST, s.slug`)
  for (const r of last)
    r.over_24h =
      r.hours_since_ok === null
        ? '是（30 天内无成功抓取）'
        : Number(r.hours_since_ok) > 24
          ? '是'
          : '否'
  md +=
    `### A. 每个来源最近一次成功抓取\n\n成功 = arena.leaderboard_snapshots 中非派生、count_check_passed=true 的快照。只回看 30 天。\n\n` +
    mdTable(last)

  // A2. 公开榜单当前展示数据的时间
  const serving = await q(`
    SELECT ss.source, ss.season_id, ss.source_as_of,
           round((extract(epoch FROM now() - ss.source_as_of) / 3600)::numeric, 1) AS hours_old,
           ss.published_rank_count
      FROM arena.public_ranked_leaderboard_serving_sources ss
      JOIN arena.public_ranked_leaderboard_serving_heads h
        ON h.season_id = ss.season_id AND h.score_cohort_id = ss.score_cohort_id
     ORDER BY hours_old DESC, ss.source, ss.season_id`)
  for (const r of serving) r.over_24h = Number(r.hours_old) > 24 ? '是' : '否'
  md +=
    `\n### A2. 公开榜单当前展示的各来源×窗口数据时间\n\n来自当前封存的发布头（arena.public_ranked_leaderboard_serving_heads）对应的 serving_sources 行。\n\n` +
    mdTable(serving)

  const heads = await q(
    `SELECT season_id, sealed_at, rank_valid_until, cardinality(expected_sources) AS expected_sources FROM arena.public_ranked_leaderboard_serving_heads ORDER BY 1`
  )
  md += `\n发布头：\n\n` + mdTable(heads)

  const iso = await q(
    `SELECT season_id, filter_source, reasons::text, first_isolated_at, isolated_at FROM arena.leaderboard_publication_source_isolations ORDER BY 2, 1`
  )
  md += `\n当前被发布隔离（不进公开榜单）的来源×窗口：\n\n` + mdTable(iso)

  // B. 每天成功/失败次数
  const daily = await q(`
    WITH days AS (SELECT generate_series((now() AT TIME ZONE 'utc')::date - 7, (now() AT TIME ZONE 'utc')::date, interval '1 day')::date AS d),
    att AS (
      SELECT a.source_id, (a.recorded_started_at AT TIME ZONE 'utc')::date AS d,
             count(*) AS attempts,
             count(*) FILTER (WHERE o.terminal_state = 'processing_failed') AS processing_failed,
             count(*) FILTER (WHERE o.attempt_seq IS NULL) AS no_outcome,
             count(*) FILTER (WHERE o.terminal_state = 'partial') AS partial
        FROM arena.leaderboard_acquisition_attempts a
        LEFT JOIN arena.leaderboard_acquisition_outcomes o USING (attempt_seq)
       WHERE a.recorded_started_at >= (now() AT TIME ZONE 'utc')::date - 7
       GROUP BY 1, 2),
    snap AS (
      SELECT source_id, (scraped_at AT TIME ZONE 'utc')::date AS d,
             count(*) FILTER (WHERE NOT is_derived AND count_check_passed) AS ok_snapshots,
             count(*) FILTER (WHERE NOT is_derived AND NOT count_check_passed) AS count_check_failed
        FROM arena.leaderboard_snapshots
       WHERE scraped_at >= (now() AT TIME ZONE 'utc')::date - 7
       GROUP BY 1, 2)
    SELECT s.slug, days.d::text AS day,
           coalesce(att.attempts, 0) AS attempts,
           coalesce(snap.ok_snapshots, 0) AS ok_snapshots,
           coalesce(snap.count_check_failed, 0) AS count_check_failed,
           coalesce(att.processing_failed, 0) AS processing_failed,
           coalesce(att.partial, 0) AS partial,
           coalesce(att.no_outcome, 0) AS no_outcome
      FROM arena.sources s CROSS JOIN days
      LEFT JOIN att ON att.source_id = s.id AND att.d = days.d
      LEFT JOIN snap ON snap.source_id = s.id AND snap.d = days.d
     ORDER BY s.slug, days.d`)
  saveOut('10-stability-daily.json', daily)
  const dayList = [...new Set(daily.map((r) => r.day))]
  const bySlug = {}
  for (const r of daily) (bySlug[r.slug] ||= {})[r.day] = r
  const pivot = Object.entries(bySlug).map(([slug, m]) => {
    const row = { 来源: slug }
    let ok = 0,
      fail = 0
    for (const d of dayList) {
      const x = m[d]
      const f = Number(x.count_check_failed) + Number(x.processing_failed)
      row[d.slice(5)] = `${x.ok_snapshots}/${f}`
      ok += Number(x.ok_snapshots)
      fail += f
    }
    row['合计成功'] = ok
    row['合计失败'] = fail
    return row
  })
  md +=
    `\n### B. 过去 7 天每天成功/失败次数\n\n每格 = 成功快照数/失败数。成功快照 = 非派生且通过数量校验的快照（一个来源每轮每个原生窗口各一张）。失败 = 未过数量校验的快照 + 终态为 processing_failed 的抓取尝试。最右一列的当天未结束。逐日明细（含尝试数、partial、无终态记录数）在 scripts/audit/out/10-stability-daily.json。\n\n` +
    mdTable(pivot)

  // C. 交易员数量变化
  const counts = await q(`
    WITH per AS (
      SELECT ls.source_id, ls.timeframe, (ls.scraped_at AT TIME ZONE 'utc')::date AS d, max(ls.actual_count) AS n
        FROM arena.leaderboard_snapshots ls
       WHERE ls.scraped_at >= (now() AT TIME ZONE 'utc')::date - 7
         AND NOT ls.is_derived AND ls.count_check_passed
       GROUP BY 1, 2, 3),
    tf AS (SELECT source_id, max(timeframe) AS timeframe FROM per GROUP BY 1)
    SELECT s.slug, per.timeframe, per.d::text AS day, per.n
      FROM per JOIN tf USING (source_id, timeframe) JOIN arena.sources s ON s.id = per.source_id
     ORDER BY s.slug, per.d`)
  saveOut('10-stability-counts.json', counts)
  const cBy = {}
  for (const r of counts) (cBy[r.slug] ||= { tf: r.timeframe, m: {} }).m[r.day] = Number(r.n)
  const cRows = Object.entries(cBy).map(([slug, { tf, m }]) => {
    const row = { 来源: slug, 窗口: `${tf}D` }
    let prev = null,
      worst = 0,
      flag = ''
    for (const d of dayList) {
      const n = m[d]
      row[d.slice(5)] = n ?? '—'
      if (n != null && prev != null && prev > 0) {
        const chg = (n - prev) / prev
        if (chg < worst) worst = chg
        if (chg <= -0.5) flag = `是（${d.slice(5)}：${prev}→${n}）`
      }
      if (n != null) prev = n
    }
    const vals = dayList.map((d) => m[d]).filter((v) => v != null)
    row['首→末'] = vals.length ? `${vals[0]}→${vals[vals.length - 1]}` : '—'
    row['最大单日降幅'] = `${(worst * 100).toFixed(1)}%`
    row['掉一半'] = flag || '否'
    return row
  })
  md +=
    `\n### C. 过去 7 天交易员数量\n\n每格 = 当天成功快照的 actual_count 最大值，取该来源原生窗口里最长的那个。"—" = 当天没有成功快照。\n\n` +
    mdTable(cRows)

  saveOut('10-stability.md', md)
  console.log(md)
})
