#!/usr/bin/env node
// 2.4 人工抽查名单（只读）。
// 从当前公开榜单 90D 窗口抽 20 人：10 个来源 × 每个 2 人。
// 抽样方式：按 md5(固定种子 || 来源 || 交易员 id) 排序取前 2，种子固定，同一份榜单重跑结果相同。
// 只在"代码里有逐交易员原始页面链接"的来源中抽（lib/utils/copy-trade.ts），否则无法逐个核对。
import { withReadOnly, saveOut, mdTable } from './_db.mjs'

const SEED = 'arena-launch-audit-v1'
// 链接模板抄自 lib/utils/copy-trade.ts:17-41、58（与交易员详情页"去交易所查看"按钮同源）
const URLS = {
  binance_futures: (id) => `https://www.binance.com/en/copy-trading/lead-details/${id}?type=um`,
  bybit: (id) => `https://www.bybit.com/copyTrade/trade-center/detail?leaderMark=${id}`,
  bitget_futures: (id) => `https://www.bitget.com/en/copy-trading/trader?id=${id}`,
  okx_futures: (id) => `https://www.okx.com/copy-trading/trader/${id}`,
  htx_futures: (id) => `https://futures.htx.com/en-us/copytrading/futures/detail/${id}`,
  mexc: (id) => `https://futures.mexc.com/copy-trading/trader/${id}`,
  gateio: (id) => `https://www.gate.io/strategybot/trader/${id}`,
  bingx: (id) => `https://bingx.com/en/CopyTrading/tradeDetail/${id}`,
  blofin: (id) => `https://blofin.com/en/copy-trade/details/${id}`,
  gmx: (id) => `https://app.gmx.io/#/actions/v2/${id}`,
}
const SITE = 'https://www.arenafi.org'

await withReadOnly(async (q) => {
  const now = (await q(`SELECT now() AS now`))[0].now
  const rows = await q(
    `SELECT source, source_trader_id, handle, rank, roi, pnl, pnl_currency, win_rate, max_drawdown, arena_score, data_as_of
       FROM (
         SELECT *, row_number() OVER (PARTITION BY source ORDER BY md5($1 || source || source_trader_id)) AS rn
           FROM public.public_ranked_leaderboard
          WHERE season_id = '90D' AND source = ANY($2)
       ) t WHERE rn <= 2 ORDER BY source, rn`,
    [SEED, Object.keys(URLS)]
  )
  const out = rows.map((r, i) => ({
    '#': i + 1,
    平台: r.source,
    名称: r.handle || '—',
    'Arena 页面': `${SITE}/trader/${encodeURIComponent(r.source_trader_id)}?platform=${encodeURIComponent(r.source)}`,
    交易所原始页面: URLS[r.source](r.source_trader_id),
    窗口: '90D',
    'Arena ROI(%)': r.roi,
    'Arena PnL': `${r.pnl}${r.pnl_currency ? ' ' + r.pnl_currency : ''}`,
    总榜名次: r.rank,
    数据时间: r.data_as_of,
  }))
  const md =
    `## 2.4 人工抽查名单\n\n抽样时间：${now.toISOString()}；窗口 90D；种子 ${SEED}。ROI、PnL 为 public.public_ranked_leaderboard 当时的值（榜单每几小时更新，打开页面时数值可能已变，以"数据时间"为准）。\n\n` +
    mdTable(out)
  saveOut('40-sample.json', out)
  saveOut('40-sample.md', md)
  console.log(md)
})
