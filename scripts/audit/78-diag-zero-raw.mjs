#!/usr/bin/env node
// 阶段 3 第 1 项补充：90D 榜上全部双零行，在原始返回 raw 里对应字段是不是 0，
// 以及原始返回里能说明“窗口内有没有交易”的字段取值（只读）。
// 每个来源的字段名来自 out/70-diag-samples.json 里的原始返回样本。
import { withReadOnly, saveOut, mdTable } from './_db.mjs'

const item = (code) =>
  `(SELECT (x->>'comparedValue')::numeric FROM jsonb_array_elements(e.raw->'itemVoList') x WHERE x->>'showColumnCode' = '${code}' LIMIT 1)`
const num = (k) => `NULLIF(e.raw->>'${k}', '')::numeric`
// 每来源：roi 原始字段、pnl 原始字段、若干活动指标（>0 表示有活动）
const SPEC = {
  bitget_spot: {
    roi: item('profit_rate'),
    pnl: item('total_profit'),
    act: {
      'aum>0': `${item('aum')} > 0`,
      'followCount>0': `${num('followCount')} > 0`,
      'total_follow_profit≠0': `${item('total_follow_profit')} <> 0`,
    },
  },
  htx_spot: {
    roi: num('profitRate90'),
    pnl: num('profit90'),
    act: {
      'aum>0': `${num('aum')} > 0`,
      'copyUserNum>0': `${num('copyUserNum')} > 0`,
      'copyProfit≠0': `${num('copyProfit')} <> 0`,
      'mdd>0': `${num('mdd')} > 0`,
    },
  },
  htx_futures: {
    roi: num('profitRate90'),
    pnl: num('profit90'),
    act: {
      'aum>0': `${num('aum')} > 0`,
      'copyUserNum>0': `${num('copyUserNum')} > 0`,
      'copyProfit≠0': `${num('copyProfit')} <> 0`,
      'mdd>0': `${num('mdd')} > 0`,
    },
  },
  xt_futures: {
    roi: num('incomeRate'),
    pnl: num('income'),
    act: {
      'followerCount>0': `${num('followerCount')} > 0`,
      'followerMargin>0': `${num('followerMargin')} > 0`,
      'followerProfit≠0': `${num('followerProfit')} <> 0`,
      'maxRetraction>0': `${num('maxRetraction')} > 0`,
      chart有非0点: `EXISTS (SELECT 1 FROM jsonb_array_elements(e.raw->'chart') c WHERE NULLIF(c->>'amount','')::numeric <> 0)`,
    },
  },
  toobit_futures: {
    roi: num('leaderAvgProfitRatio'),
    pnl: num('pnl'),
    act: {
      'leaderOrderCount>0': `${num('leaderOrderCount')} > 0`,
      'currentFollowerCount>0': `${num('currentFollowerCount')} > 0`,
      'totalLeadAmount>0': `${num('totalLeadAmount')} > 0`,
      'followTotalProfit≠0': `${num('followTotalProfit')} <> 0`,
      日序列有非0点: `EXISTS (SELECT 1 FROM jsonb_array_elements(e.raw->'leaderTradeProfit') c WHERE NULLIF(c->>'value','')::numeric <> 0)`,
    },
  },
  bitunix_futures: {
    roi: num('roi'),
    pnl: num('pl'),
    act: {
      'winCount>0': `${num('winCount')} > 0`,
      'aum>0': `${num('aum')} > 0`,
      'currentFollow>0': `${num('currentFollow')} > 0`,
      'mdd>0': `${num('mdd')} > 0`,
      日序列有非0点: `EXISTS (SELECT 1 FROM jsonb_array_elements(e.raw->'dailyWinRate') c WHERE NULLIF(c->>'amount','')::numeric <> 0)`,
    },
  },
  bybit_mt5: {
    roi: num('roeE4'),
    pnl: num('masterPnlE8'),
    act: {
      'tradingDays>0': `${num('tradingDays')} > 0`,
      'aumE8>0': `${num('aumE8')} > 0`,
      'maxDrawDownE4>0': `${num('maxDrawDownE4')} > 0`,
      'followersPnlE8≠0': `${num('followersPnlE8')} <> 0`,
    },
  },
}
await withReadOnly(async (q) => {
  const now = (await q(`SELECT now() AS now`))[0].now
  const rows = []
  for (const [slug, spec] of Object.entries(SPEC)) {
    const s = (
      await q(
        `SELECT s.id, COALESCE(s.meta->>'legacy_platform', s.slug) AS public_name, sn.id AS snap_id, sn.scraped_at
           FROM arena.sources s JOIN LATERAL (SELECT id, scraped_at FROM arena.leaderboard_snapshots
                 WHERE source_id = s.id AND timeframe = 90 AND count_check_passed ORDER BY scraped_at DESC LIMIT 1) sn ON true
          WHERE s.slug = $1`,
        [slug]
      )
    )[0]
    const acts = Object.entries(spec.act)
      .map(([k, v], i) => `count(*) FILTER (WHERE ${v})::int AS a${i}`)
      .join(', ')
    const r = (
      await q(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE ${spec.roi} = 0)::int AS raw_roi_zero,
                count(*) FILTER (WHERE ${spec.pnl} = 0)::int AS raw_pnl_zero,
                count(*) FILTER (WHERE ${spec.roi} IS NULL)::int AS raw_roi_null,
                count(*) FILTER (WHERE ${spec.pnl} IS NULL)::int AS raw_pnl_null, ${acts}
           FROM public.public_ranked_leaderboard p
           JOIN arena.traders t ON t.source_id = $1 AND t.exchange_trader_id = p.source_trader_id
           JOIN arena.leaderboard_entries e ON e.snapshot_id = $2 AND e.trader_id = t.id AND e.timeframe = 90
                AND e.scraped_at BETWEEN $3::timestamptz - interval '1 second' AND $3::timestamptz + interval '1 second'
          WHERE p.season_id = '90D' AND p.source = $4 AND p.roi = 0 AND p.pnl = 0`,
        [s.id, s.snap_id, s.scraped_at, s.public_name]
      )
    )[0]
    rows.push({
      来源: slug,
      双零行: r.n,
      '原始 ROI 字段=0': r.raw_roi_zero,
      '原始 PnL 字段=0': r.raw_pnl_zero,
      '原始 ROI 为空': r.raw_roi_null,
      '原始 PnL 为空': r.raw_pnl_null,
      活动指标: Object.keys(spec.act)
        .map((k, i) => `${k}: ${r['a' + i]}`)
        .join('；'),
    })
  }
  const md =
    `## 双零行的原始返回字段（90D，全量）\n\n测量时间：${now.toISOString()}。\n\n` + mdTable(rows)
  saveOut('78-diag-zero-raw.json', rows)
  saveOut('78-diag-zero-raw.md', md)
  console.log(md)
})
