import type { ReactElement } from 'react'

const mockGetWeeklyLeaders = jest.fn()

jest.mock('next/cache', () => ({
  unstable_cache: (loader: () => unknown) => loader,
}))

jest.mock('@/lib/supabase/read-replica', () => ({
  getReadReplica: () => ({ rpc: jest.fn() }),
}))

jest.mock('@/lib/data/serving/weekly-leaders', () => ({
  getWeeklyLeaders: (...args: unknown[]) => mockGetWeeklyLeaders(...args),
}))

jest.mock('../WeeklyArenaClient', () => ({
  __esModule: true,
  default: () => null,
}))

import WeeklyArenaPage, { dynamic } from '../page'

type WeeklyPageProps = {
  data: {
    nonLegacyCount: number
    rows: unknown[]
    bitmart: unknown
  }
}

describe('weekly rankings SSR failure state', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('propagates an upstream failure to the retryable route error boundary', async () => {
    mockGetWeeklyLeaders.mockRejectedValue(new Error('database unavailable'))

    await expect(WeeklyArenaPage()).rejects.toThrow('database unavailable')
  })

  it('is request-rendered so a transient RPC failure cannot fail the production build', () => {
    expect(dynamic).toBe('force-dynamic')
  })

  it('renders a genuine successful empty board as empty data', async () => {
    mockGetWeeklyLeaders.mockResolvedValue({
      nonLegacyCount: 5,
      rows: [],
      bitmart: null,
    })

    const element = (await WeeklyArenaPage()) as ReactElement<WeeklyPageProps>
    expect(element.props.data).toEqual({
      nonLegacyCount: 5,
      rows: [],
      bitmart: null,
    })
  })
  describe('official contest panel (#873)', () => {
    const bitmartWeek = (startDate: string, endDate: string) => ({
      year: 2026,
      week: 27,
      startDate,
      endDate,
      isCurrentWeek: true,
      categories: [{ key: 'open', entries: [{ name: 'a', roiPct: 10, leverageLimit: null }] }],
      fetchedAt: '2026-07-01T00:00:00.000Z',
    })
    const rows = [{ source: 'a' }, { source: 'b' }]

    afterEach(() => {
      jest.useRealTimers()
    })

    it('drops an official contest whose week has ended, keeping the pooled rows', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-03T12:00:00.000Z'))
      mockGetWeeklyLeaders.mockResolvedValue({
        nonLegacyCount: 5,
        rows,
        bitmart: bitmartWeek('2026-06-29', '2026-07-05'),
      })

      const element = (await WeeklyArenaPage()) as ReactElement<WeeklyPageProps>
      expect(element.props.data.bitmart).toBeNull()
      expect(element.props.data.rows).toEqual(rows)
    })

    it('keeps the official contest while its week is running', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-03T12:00:00.000Z'))
      const current = bitmartWeek('2026-11-30', '2026-12-06')
      mockGetWeeklyLeaders.mockResolvedValue({ nonLegacyCount: 5, rows, bitmart: current })

      const element = (await WeeklyArenaPage()) as ReactElement<WeeklyPageProps>
      expect(element.props.data.bitmart).toEqual(current)
    })
  })
})
