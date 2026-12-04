/**
 * @jest-environment node
 */

jest.mock('@/lib/env', () => ({
  env: new Proxy(
    {},
    {
      get: (_target, key) => process.env[String(key)],
    }
  ),
}))

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'
import {
  V1_CRON_EXECUTION_NOT_PUBLISHED_CODE,
  V1_CRON_EXECUTION_NO_STORE_HEADERS,
} from '@/lib/cron/v1-execution-publication'
import { GET as snapshotRanks } from '../route'
import { GET as scoreBacktest } from '../../score-backtest/route'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')
const originalCronSecret = process.env.CRON_SECRET

function expectNoStore(response: Response): void {
  for (const [header, value] of Object.entries(V1_CRON_EXECUTION_NO_STORE_HEADERS)) {
    expect(response.headers.get(header)).toBe(value)
  }
}

// Both commands wrote legacy tables that storage slimming (#735) drops.
describe.each([
  ['snapshot-ranks', snapshotRanks],
  ['score-backtest', scoreBacktest],
] as const)('retired /api/cron/%s', (name, GET) => {
  const request = (secret?: string) =>
    new NextRequest(`http://localhost/api/cron/${name}`, {
      headers: secret ? { authorization: `Bearer ${secret}` } : undefined,
    })

  beforeEach(() => {
    process.env.CRON_SECRET = 'retired-legacy-table-writer-secret'
  })

  afterAll(() => {
    if (originalCronSecret === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = originalCronSecret
  })

  it('authenticates first', async () => {
    const response = GET(request())
    expect(response.status).toBe(401)
    expectNoStore(response)
    await expect(response.json()).resolves.toEqual({ error: 'Unauthorized' })
  })

  it('returns 410 for an authenticated call without touching data', async () => {
    const response = GET(request('retired-legacy-table-writer-secret'))
    expect(response.status).toBe(410)
    expectNoStore(response)
    await expect(response.json()).resolves.toMatchObject({
      code: V1_CRON_EXECUTION_NOT_PUBLISHED_CODE,
    })
  })

  it('has no store access and no liveness expectation', () => {
    const route = read(`app/api/cron/${name}/route.ts`)
    for (const forbidden of ['getSupabaseAdmin', 'withCron', '.rpc(', '.from(']) {
      expect(route).not.toContain(forbidden)
    }
    expect(read('lib/cron/meta-monitor-policy.ts')).not.toContain(`'${name}'`)
    expect(read('lib/services/pipeline-logger.ts')).not.toContain(`'${name}'`)
    expect(read('vercel.json')).not.toContain(`/api/cron/${name}`)
  })
})
