#!/usr/bin/env node
// 差距分析（#1619）：从 out/81-gap-measure.json 生成报告用的表（不连数据库）。
//   1 人数对账：规格第 8 节的网页预计人数 对 12-18 各窗口最近一次通过核对的抓取人数、交易所自报总数、页数
//   2 抓取量：名单层实测页数；指标层按规格频率的估算（假设写在 PROFILE_REQ 里）
import { readFileSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'
import { saveOut, mdTable } from './_db.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const d = JSON.parse(readFileSync(resolve(here, 'out/81-gap-measure.json'), 'utf8'))

// 规格第 8 节的“网页预计人数”（原文照抄；null = 规格未给）
const SPEC = {
  binance_spot: 2520,
  binance_futures: 9640,
  bybit_mt5: 29424,
  bybit_copytrade: 8800,
  bitget_futures: 1860,
  bitget_cfd: 210,
  bitget_bots_futures: null,
  bitget_bots_spot: null,
  bitget_spot: 5550,
  okx_futures: null,
  okx_spot: null,
  mexc_futures: 23640,
  binance_web3_bsc: 240,
  coinex_futures: 192,
  htx_spot: 24,
  htx_futures: 60,
  gate_futures: '168–180',
  gate_cfd: 2580,
  bingx_futures: 2076,
  bingx_spot: 72,
  xt_futures: 1880,
  xt_spot: 30,
  blofin_futures: 1656,
  blofin_spot: 84,
  btcc_futures: 1824,
  bitunix_futures: 4005,
  toobit_futures: null,
  bitfinex: null,
  kucoin_futures: 120,
  okx_web3_solana: 3900,
  phemex_futures: 240,
  hyperliquid: 382130,
  gmx: 60,
  gtrade: 35,
  bitmart_futures: 58,
  lbank_futures: 140,
}
const oc = Object.fromEntries(d.B_outcomes.map((r) => [`${r.slug}/${r.窗口}`, r]))
const by = {}
for (const r of d.B_counts) (by[r.slug] ||= {})[r.窗口] = r
const src = Object.fromEntries(d.A_sources.map((s) => [s.slug, s]))
const fmtDate = (t) => String(t).slice(5, 10)
const rows1 = Object.keys(SPEC).map((slug) => {
  const w = by[slug] || {}
  const tfs = Object.keys(w)
    .map(Number)
    .sort((a, b) => a - b)
  const longest = tfs[tfs.length - 1]
  const o = longest ? oc[`${slug}/${longest}`] || {} : {}
  const spec = SPEC[slug]
  const got = longest ? w[longest].抓到人数 : null
  const dev =
    typeof spec === 'number' && got != null ? `${Math.round(((got - spec) / spec) * 100)}%` : '—'
  return {
    来源: slug,
    规格预计: spec ?? '未给',
    '7D': w[7]?.抓到人数 ?? '—',
    '30D': w[30]?.抓到人数 ?? '—',
    '90D': w[90]?.抓到人数 ?? '—',
    最长窗口抓取日: longest ? fmtDate(w[longest].抓取时间) : '30 天内无',
    偏差: dev,
    交易所自报总数: o.交易所报的总数 ?? '不报',
    页数: o.页数 ?? '—',
    停止原因: o.停止原因 ?? '—',
    库里登记的预期: src[slug]?.预期人数 ?? '空',
    状态: src[slug] ? `${src[slug].status}/${src[slug].serving_mode}` : '—',
  }
})

// 名单层
const boardPagesPerDay = d.E_board_attempts.reduce((a, r) => a + Number(r.每天页数 || 0), 0)
const boardAttemptsPerDay = d.E_board_attempts.reduce((a, r) => a + Number(r.每天尝试 || 0), 0)
const topBoard = [...d.E_board_attempts]
  .sort((a, b) => Number(b.每天页数) - Number(a.每天页数))
  .slice(0, 8)
  .map((r) => ({ 来源: r.slug, 每天尝试: r.每天尝试, 每天页数: r.每天页数 }))

// 指标层估算。每个来源：每位交易员“每个窗口的请求数”perTf，加“每人一次”的请求数 once。
// 数字取自各适配器的主页抓取代码（见附录各来源第 5 项）；没有主页抓取的来源记 0。
const PROFILE_REQ = {
  binance_futures: { perTf: 3, once: 1 },
  binance_spot: { perTf: 3, once: 1 },
  bybit_mt5: { perTf: 1, once: 2 },
  bybit_copytrade: { perTf: 1, once: 2 },
  bitget_futures: { perTf: 2, once: 1 },
  bitget_cfd: { perTf: 1, once: 1 },
  bitget_spot: { perTf: 2, once: 1 },
  bitget_bots_futures: { perTf: 0, once: 1 },
  bitget_bots_spot: { perTf: 0, once: 1 },
  okx_futures: { perTf: 2, once: 1 },
  okx_spot: { perTf: 2, once: 1 },
  mexc_futures: { perTf: 7, once: 0 },
  binance_web3_bsc: { perTf: 0, once: 0 },
  htx_spot: { perTf: 4, once: 0 },
  htx_futures: { perTf: 4, once: 0 },
  gate_futures: { perTf: 2, once: 1 },
  gate_cfd: { perTf: 2, once: 1 },
  bingx_futures: { perTf: 0, once: 0 },
  xt_futures: { perTf: 2, once: 1 },
  blofin_futures: { perTf: 4, once: 0 },
  blofin_spot: { perTf: 4, once: 0 },
  btcc_futures: { perTf: 6, once: 0 },
  bitunix_futures: { perTf: 2, once: 0 },
  toobit_futures: { perTf: 2, once: 1 },
  bitfinex: { perTf: 0, once: 0 },
  kucoin_futures: { perTf: 4, once: 0 },
  okx_web3_solana: { perTf: 1, once: 0 },
  phemex_futures: { perTf: 4, once: 0 },
  gmx: { perTf: 2, once: 0 },
  gtrade: { perTf: 0, once: 1 },
  lbank_futures: { perTf: 6, once: 0 },
}
const TOPN = 200
const rows2 = []
let allDaily = 0,
  topExtra = 0
for (const [slug, req] of Object.entries(PROFILE_REQ)) {
  const w = by[slug]
  if (!w) continue
  const tfs = Object.keys(w).map(Number)
  const people = Math.max(...tfs.map((t) => w[t].抓到人数))
  // 规格 1.4：主页三个窗口都要（交易所没有的窗口除外，这里按 3 个窗口估，htx/phemex/lbank/bots 按其可得窗口数）
  const nTf =
    {
      htx_spot: 1,
      htx_futures: 1,
      phemex_futures: 2,
      lbank_futures: 2,
      bitget_bots_futures: 1,
      bitget_bots_spot: 1,
      bitfinex: 0,
    }[slug] ?? 3
  const perPerson = req.perTf * nTf + req.once
  const daily = people * perPerson
  const extra = Math.min(TOPN, people) * perPerson * 3 // 前 200 每 6 小时 = 每天 4 次，其中 1 次已含在“每天一次”里
  allDaily += daily
  topExtra += extra
  const budget = Math.floor(86400000 / (src[slug]?.间隔毫秒 || 2500))
  const boardPerDay = Number(d.E_board_attempts.find((r) => r.slug === slug)?.每天页数 || 0)
  rows2.push({
    来源: slug,
    在榜人数: people,
    每人请求数: perPerson,
    全员每天一次: daily,
    前200加抓: extra,
    名单层每天页数: boardPerDay,
    合计: daily + extra + boardPerDay,
    单会话每天上限: budget,
    占上限: `${Math.round(((daily + extra + boardPerDay) / budget) * 100)}%`,
  })
}
rows2.sort((a, b) => b.合计 - a.合计)
const profileNow = d.E_profile_attempts.reduce((a, r) => a + Number(r.每天尝试 || 0), 0)
const summary = [
  { 项目: '名单层：过去 7 天实测，每天抓取尝试', 数值: Math.round(boardAttemptsPerDay) },
  { 项目: '名单层：过去 7 天实测，每天页数（约等于请求数）', 数值: Math.round(boardPagesPerDay) },
  {
    项目: '指标层：过去 7 天实测，每天“交易员×窗口”抓取尝试（只含有抓取契约的 18 个来源）',
    数值: Math.round(profileNow),
  },
  { 项目: '指标层：按规格“在榜全员每天一次”估算，每天请求数', 数值: allDaily },
  { 项目: `指标层：按规格“前 ${TOPN} 每 6 小时”估算，额外每天请求数`, 数值: topExtra },
  {
    项目: '在榜人数合计（各来源取人数最多的窗口；不含已停抓的 hyperliquid）',
    数值: rows2.reduce((a, r) => a + r.在榜人数, 0),
  },
]
const md =
  `## 人数对账（规格第 8 节 对 ${String(d.now).slice(0, 10)} 测量）\n\n偏差按“最长窗口抓到人数 对 规格预计”算。\n\n` +
  mdTable(rows1) +
  `\n## 抓取量\n\n` +
  mdTable(summary) +
  `\n### 名单层页数最多的来源（过去 7 天日均）\n\n` +
  mdTable(topBoard) +
  `\n### 指标层按规格频率的逐来源估算\n\n“单会话每天上限”= 86,400 秒 ÷ 该来源登记的请求间隔；超过 100% 表示一个会话按现在的间隔跑不完。\n\n` +
  mdTable(rows2)
saveOut('83-gap-tables.md', md)
saveOut('83-gap-tables.json', { rows1, summary, topBoard, rows2 })
console.log(md)
