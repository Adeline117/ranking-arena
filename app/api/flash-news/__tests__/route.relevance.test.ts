/** @jest-environment node */
/**
 * #790: GET /api/flash-news drops stored items that are not crypto / macro news.
 * The fetch cron is paused, so rows ingested under the old lenient gate must be
 * filtered on read.
 */
import { NextRequest } from 'next/server'

const rows = [
  {
    id: '1',
    title: 'Powell Industries Q4 revenue rises 33% to $3.97 billion',
    content: 'The post Powell appeared first on Crypto Briefing.',
  },
  { id: '2', title: 'Bitcoin ETF inflows hit a record', content: null },
  { id: '3', title: 'Federal Reserve holds interest rate steady', content: null },
  { id: '4', title: 'Hormel Foods signs $1 billion term loan', content: null },
]

function chain() {
  const q: Record<string, unknown> = {}
  for (const m of ['select', 'order', 'range', 'eq', 'in']) q[m] = jest.fn(() => q)
  q.then = (resolve: (v: unknown) => unknown) =>
    resolve({ data: rows, error: null, count: rows.length })
  return q
}

jest.mock('@/lib/api', () => ({
  getSupabaseAdmin: () => ({ from: () => chain() }),
  requireAuth: jest.fn(),
  success: (data: unknown) => Response.json(data),
  error: jest.fn(),
  handleError: (e: unknown) => {
    throw e
  },
  validateString: jest.fn(),
  checkRateLimit: jest.fn(async () => null),
  RateLimitPresets: { public: {} },
}))
jest.mock('@/lib/cache/redis-layer', () => ({
  tieredGetOrSet: (_key: string, fn: () => Promise<unknown>) => fn(),
}))
jest.mock('@/lib/logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), error: jest.fn() },
}))

import { GET } from '../route'

describe('GET /api/flash-news relevance filter (#790)', () => {
  it('returns only crypto / macro items', async () => {
    const res = await GET(new NextRequest('http://localhost/api/flash-news?limit=10'))
    const body = (await res.json()) as { news: { id: string }[] }
    expect(body.news.map((n) => n.id)).toEqual(['2', '3'])
  })
})
