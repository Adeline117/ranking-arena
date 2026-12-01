import { render, screen } from '@testing-library/react'
import en from '@/lib/i18n/en'

const dict = en as unknown as Record<string, string>
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => dict[key] ?? key, language: 'en' }),
}))

import StatusPage from '../page'

const now = new Date().toISOString()

const health = {
  status: 'degraded',
  timestamp: now,
  version: '1.0.0',
  uptime: 10,
  checks: {
    api: { status: 'pass', latency: 5, message: 'Responding' },
    database: { status: 'pass', latency: 20 },
    redis: { status: 'skip', message: 'Not configured' },
    freshness: {
      status: 'fail',
      message: '16/23 sources fresh; 1 stale; 0 critical; 0 unknown; 6 quarantined',
      details: {
        checkedAt: now,
        sourceSummary: { total: 4, fresh: 2, stale: 1, critical: 0, unknown: 0 },
        coverage: { expectedSourceBoards: 3, visibleSourceBoards: 3 },
        thresholds: { staleHours: 8, criticalHours: 24 },
        latestSuccessfulPublicationAt: now,
        publicationSeason: '90D',
        sources: [
          {
            platform: 'binance_futures',
            displayName: 'Binance',
            lastUpdate: now,
            ageHours: 0,
            status: 'fresh',
            recordCount: 1,
          },
          {
            platform: 'binance_spot',
            displayName: 'Binance',
            lastUpdate: now,
            ageHours: 0,
            status: 'fresh',
            recordCount: 1,
          },
          {
            platform: 'okx_futures',
            displayName: 'OKX',
            lastUpdate: now,
            ageHours: 9,
            status: 'stale',
            recordCount: 1,
          },
          {
            platform: 'mexc',
            displayName: 'MEXC',
            lastUpdate: now,
            ageHours: 0,
            status: 'quarantined',
            recordCount: 1,
          },
        ],
      },
    },
  },
}

describe('status page user-facing copy (#695)', () => {
  beforeEach(() => {
    global.fetch = jest.fn(async () => ({
      status: 503,
      json: async () => health,
    })) as unknown as typeof fetch
  })

  it('hides internal dependencies and engineering strings', async () => {
    const { container } = render(<StatusPage />)
    await screen.findAllByText('Ranking data')
    const text = container.textContent ?? ''
    expect(text).not.toMatch(/Redis|Not configured|Responding|quarantined|sources fresh/)
    expect(text).not.toMatch(/\d+\.\d%/)
  })

  it('labels boards and counts only active sources in the denominator', async () => {
    render(<StatusPage />)
    expect(await screen.findByText('Binance · Futures')).toBeInTheDocument()
    expect(screen.getByText('Binance · Spot')).toBeInTheDocument()
    expect(screen.getByText(/2 of 3 sources up to date/)).toBeInTheDocument()
    expect(screen.getByText(/1 paused/)).toBeInTheDocument()
    expect(screen.getByText('All boards are showing')).toBeInTheDocument()
  })
})
