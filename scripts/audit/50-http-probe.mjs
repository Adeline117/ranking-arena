#!/usr/bin/env node
// 阶段 1 证据：逐个 GET 线上公开页面和公开只读 API，记录状态码、最终地址、标题、是否 noindex。
// 只发 GET，不带登录态，串行，每个请求之间停 300ms。
import { writeFileSync, mkdirSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'

const BASE = (process.env.ARENA_URL || 'https://www.arenafi.org').replace(/\/+$/, '')
const PAGES = [
  '/',
  '/rankings',
  '/rankings/exchanges',
  '/rankings/weekly',
  '/search?q=btc',
  '/compare',
  '/methodology',
  '/claim',
  '/login',
  '/pricing',
  '/about',
  '/help',
  '/status',
  '/api-docs',
  '/learn',
  '/market',
  '/hot',
  '/groups',
  '/channels',
  '/messages',
  '/inbox',
  '/notifications',
  '/following',
  '/favorites',
  '/watchlist',
  '/saved',
  '/portfolio',
  '/my-posts',
  '/settings',
  '/settings/linked-accounts',
  '/exchange/binance_futures',
  '/exchange/auth',
  '/trader/authorize',
  '/library',
  '/institutions',
  '/tools',
  '/directory',
  '/terms',
  '/privacy',
  '/dmca',
  '/admin',
  '/sitemap.xml',
  '/robots.txt',
]
const APIS = [
  '/api/health',
  '/api/platforms',
  '/api/hero-stats',
  '/api/sources/visible?timeRange=90D',
  '/api/rankings?window=90d&limit=1',
  '/api/rankings?window=30d&limit=1',
  '/api/rankings?window=7d&limit=1',
  '/api/posts?limit=1',
  '/api/groups',
  '/api/hot',
  '/api/market',
  '/api/flash-news',
  '/api/search?q=btc',
  '/api/institutions',
  '/api/tools',
  '/api/library',
]
const extra = process.argv.slice(2)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const out = []
for (const path of [...PAGES, ...APIS, ...extra]) {
  const row = { path }
  try {
    const res = await fetch(BASE + path, {
      redirect: 'follow',
      headers: {
        'User-Agent': 'Arena-Launch-Audit/1.0',
        Accept: path.startsWith('/api/') ? 'application/json' : 'text/html',
      },
      signal: AbortSignal.timeout(30_000),
    })
    const body = await res.text()
    row.status = res.status
    row.final = res.url.replace(BASE, '') || '/'
    row.bytes = body.length
    if (path.startsWith('/api/')) row.note = body.slice(0, 140).replace(/\s+/g, ' ')
    else {
      row.title = (body.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || ''
      row.noindex = /<meta[^>]+name="robots"[^>]+noindex/i.test(body) ? 'noindex' : ''
    }
  } catch (e) {
    row.status = 'ERR'
    row.note = String(e.message || e)
  }
  out.push(row)
  console.log(
    [
      row.status,
      row.path,
      row.final !== row.path ? `→ ${row.final}` : '',
      row.title || row.note || '',
      row.noindex || '',
    ].join(' | ')
  )
  await sleep(300)
}
const dir = resolve(dirname(fileURLToPath(import.meta.url)), 'out')
mkdirSync(dir, { recursive: true })
writeFileSync(
  resolve(dir, '50-http-probe.json'),
  JSON.stringify({ base: BASE, at: new Date().toISOString(), rows: out }, null, 2)
)
