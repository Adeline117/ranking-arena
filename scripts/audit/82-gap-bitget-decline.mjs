#!/usr/bin/env node
// 差距分析（#1619）：bitget_futures 榜单人数在 30 天内的变化（只读）。
// 每天取最后一次通过核对的原生抓取：人数，以及那次抓取的页数、看到、接受、去重行数。
import { withReadOnly, saveOut, mdTable } from './_db.mjs'

const SLUG = process.env.AUDIT_SLUG || 'bitget_futures'
await withReadOnly(async (q) => {
  const rows = await q(
    `SELECT to_char(d.day, 'MM-DD') AS 日期, d.timeframe AS 窗口, d.actual_count AS 快照人数,
            o.observed_population AS 看到, o.accepted_population AS 接受, o.deduplicated_row_count AS 去重,
            o.rejected_row_count AS 拒绝, o.source_page_count AS 页数, o.termination_reason AS 停止原因
       FROM (SELECT DISTINCT ON ((sn.scraped_at AT TIME ZONE 'UTC')::date, sn.timeframe)
                    (sn.scraped_at AT TIME ZONE 'UTC')::date AS day, sn.timeframe, sn.actual_count, sn.scraped_at
               FROM arena.leaderboard_snapshots sn JOIN arena.sources s ON s.id = sn.source_id
              WHERE s.slug = $1 AND NOT sn.is_derived AND sn.count_check_passed AND sn.scraped_at > now() - interval '30 days'
              ORDER BY 1, sn.timeframe, sn.scraped_at DESC) d
       LEFT JOIN LATERAL (
            SELECT o.* FROM arena.leaderboard_acquisition_attempts a
              JOIN arena.leaderboard_acquisition_outcomes o USING (attempt_seq)
             WHERE a.source_slug = $1 AND a.timeframe = d.timeframe
               AND a.recorded_started_at BETWEEN d.scraped_at - interval '30 minutes' AND d.scraped_at + interval '5 minutes'
             ORDER BY a.recorded_started_at DESC LIMIT 1) o ON true
      ORDER BY d.day, d.timeframe`,
    [SLUG]
  )
  saveOut(`82-gap-decline-${SLUG}.json`, rows)
  saveOut(
    `82-gap-decline-${SLUG}.md`,
    `## ${SLUG} 每天最后一次通过核对的原生抓取\n\n` + mdTable(rows)
  )
  for (const r of rows.filter((x) => x.窗口 === 90)) console.log(JSON.stringify(r))
})
