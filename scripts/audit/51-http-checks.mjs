#!/usr/bin/env node
// 阶段 1 证据：针对具体结论的线上 GET 核对（不带登录态，串行）。
import { writeFileSync, mkdirSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'

const BASE = (process.env.ARENA_URL || 'https://www.arenafi.org').replace(/\/+$/, '')
const T = '5204689871982847232' // 抽查名单 #1（binance_futures）
const CHECKS = [
  [
    'H1 排名卡图片是否接受任意数字',
    `/api/og/rank?name=AuditFake&platform=binance_futures&rank=1&total=10000&roi=99999&score=100&pnl=123456789&window=90d`,
  ],
  ['H2 详情页 core 接口', `/api/traders/${T}/core?platform=binance_futures&period=90D`],
  ['H3 详情页 records 接口', `/api/traders/${T}/records?platform=binance_futures`],
  ['H4 排名走势接口', `/api/trader/rank-history?platform=binance_futures&trader_key=${T}`],
  ['H5 movers', `/api/rankings/movers`],
  ['H6 热帖接口', `/api/posts?limit=3&sort_by=hot_score`],
  ['H7 热门话题', `/api/hashtags/trending`],
  ['H8 行情现货', `/api/market/spot`],
  ['H9 交易所对比榜数据页', `/rankings/exchanges`],
  ['H10 周榜', `/rankings/weekly`],
  ['H11 sitemap 是否含社交页', `/sitemap.xml`],
  ['H12 认领状态（CEX 交易员）', `/claim?trader=${T}&source=binance_futures&step=verify`],
  ['H13 徽章接口', `/api/badge/trader/${T}?platform=binance_futures`],
  ['H14 榜单接口 90D 前 3', `/api/traders?timeRange=90D&limit=3`],
  ['H15 hot 页面', `/hot`],
  ['H16 groups 页面', `/groups`],
  ['H17 cron 墓碑（无鉴权）', `/api/cron/weekly-digest`],
  ['H18 可见来源', `/api/sources/visible?timeRange=90D`],
]
const out = []
for (const [label, path] of CHECKS) {
  const row = { label, path }
  try {
    const res = await fetch(BASE + path, {
      headers: { 'User-Agent': 'Arena-Launch-Audit/1.0' },
      signal: AbortSignal.timeout(40_000),
    })
    row.status = res.status
    row.type = res.headers.get('content-type') || ''
    if (/image\//.test(row.type)) row.note = `图片 ${(await res.arrayBuffer()).byteLength} 字节`
    else {
      const body = await res.text()
      row.bytes = body.length
      if (path === '/sitemap.xml')
        row.note = `含 /hot: ${body.includes('/hot')}；含 /groups: ${body.includes('/groups')}；含 /post/: ${body.includes('/post/')}；含 sitemap 分片数: ${(body.match(/<sitemap>/g) || []).length}`
      else if (/html/.test(row.type))
        row.note = `title=${(body.match(/<title[^>]*>([^<]*)</i) || [])[1] || ''}；含"Coming Soon": ${/coming soon|即将上线/i.test(body)}；含"not supported/暂不支持": ${/not (yet )?supported|暂不支持/i.test(body)}`
      else row.note = body.slice(0, 420).replace(/\s+/g, ' ')
    }
  } catch (e) {
    row.status = 'ERR'
    row.note = String(e.message || e)
  }
  out.push(row)
  console.log(`${row.label} | ${row.status} | ${row.note || ''}`)
  await new Promise((s) => setTimeout(s, 300))
}
const dir = resolve(dirname(fileURLToPath(import.meta.url)), 'out')
mkdirSync(dir, { recursive: true })
writeFileSync(
  resolve(dir, '51-http-checks.json'),
  JSON.stringify({ base: BASE, at: new Date().toISOString(), rows: out }, null, 2)
)
