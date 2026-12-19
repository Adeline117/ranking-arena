import type { SourceRow } from '../../core/types'

jest.mock('playwright', () => ({ chromium: {} }))
jest.mock('@/lib/ingest/db', () => ({ getIngestPool: jest.fn() }))

import { rateLimitGroupKey } from '../fetcher'

function src(meta: Record<string, unknown>): SourceRow {
  return { slug: 'bitget_spot', meta } as unknown as SourceRow
}

const grouped = { rate_limit_group: 'bitget_trace', rate_limit_group_lanes: ['tier-d'] }

describe('rateLimitGroupKey', () => {
  it('shares a gate only in the declared lanes', () => {
    expect(rateLimitGroupKey(src(grouped), 'tier-d')).toBe('bitget_trace:tier-d')
    expect(rateLimitGroupKey(src(grouped), 'tier-a')).toBeNull()
    expect(rateLimitGroupKey(src(grouped), 'tier-c')).toBeNull()
  })

  it('keeps sessions independent without a valid group and lane list', () => {
    expect(rateLimitGroupKey(src({}), 'tier-d')).toBeNull()
    expect(rateLimitGroupKey(src({ rate_limit_group: 'bitget_trace' }), 'tier-d')).toBeNull()
    expect(rateLimitGroupKey(src({ ...grouped, rate_limit_group: '' }), 'tier-d')).toBeNull()
    expect(
      rateLimitGroupKey(src({ ...grouped, rate_limit_group: 'Bad Group!' }), 'tier-d')
    ).toBeNull()
    expect(
      rateLimitGroupKey(src({ ...grouped, rate_limit_group_lanes: 'tier-d' }), 'tier-d')
    ).toBeNull()
  })
})
