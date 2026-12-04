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
    // #824: okx_futures is stale, so the boards row must not claim everything is normal.
    expect(
      screen.getByText(
        'All leaderboards are showing; some data is delayed · Paused sources: 1 — see the list below'
      )
    ).toBeInTheDocument()
    expect(screen.queryByText('All leaderboards are showing')).toBeNull()
  })

  it('derives the headline from the rows: delayed rankings are degraded, never "all operational" (#824)', async () => {
    render(<StatusPage />)
    await screen.findAllByText('Ranking data')
    expect(screen.queryByText('All Systems Operational')).toBeNull()
    expect(screen.getByText('Some services are affected')).toBeInTheDocument()
    // Boards are still visible, so the rankings component reads Degraded, not Down.
    expect(screen.queryByText('Down')).toBeNull()
  })

  it('shows display names instead of internal slugs and keeps labels unique (#824)', async () => {
    const sources = health.checks.freshness.details.sources
    const original = [...sources]
    sources.push(
      {
        platform: 'bybit',
        displayName: 'Bybit',
        lastUpdate: now,
        ageHours: 0,
        status: 'fresh',
        recordCount: 1,
      },
      {
        platform: 'bybit_mt5',
        displayName: 'Bybit',
        lastUpdate: now,
        ageHours: 0,
        status: 'fresh',
        recordCount: 1,
      },
      {
        platform: 'bitget_futures',
        displayName: 'bitget_futures',
        lastUpdate: now,
        ageHours: 0,
        status: 'quarantined',
        recordCount: 0,
      }
    )
    try {
      const { container } = render(<StatusPage />)
      expect(await screen.findByText('Bybit · Futures')).toBeInTheDocument()
      expect(screen.getByText('Bybit MT5 · Futures')).toBeInTheDocument()
      expect(screen.getByText('Bitget · Futures')).toBeInTheDocument()
      expect(container.textContent).not.toMatch(/bitget_futures|bybit_mt5/)
    } finally {
      sources.splice(0, sources.length, ...original)
    }
  })

  // #873: every check passes, but one source is paused on the 30D board only.
  it('never says "all operational" / "all boards showing" while a source is paused', async () => {
    const pausedOnly = {
      ...health,
      status: 'healthy',
      checks: {
        ...health.checks,
        freshness: {
          ...health.checks.freshness,
          status: 'pass',
          details: {
            ...health.checks.freshness.details,
            sources: [
              health.checks.freshness.details.sources[0],
              {
                platform: 'bitget_cfd',
                displayName: 'Bitget',
                lastUpdate: now,
                ageHours: 0,
                status: 'quarantined',
                recordCount: 5,
                quarantine: [{ season: '30D', reasons: ['x'], since: now, lastConfirmedAt: now }],
              },
            ],
          },
        },
      },
    }
    global.fetch = jest.fn(async () => ({
      status: 200,
      json: async () => pausedOnly,
    })) as unknown as typeof fetch

    render(<StatusPage />)
    expect(await screen.findByText('Bitget · Futures')).toBeInTheDocument()
    expect(screen.queryByText('All Systems Operational')).toBeNull()
    expect(screen.queryByText('All leaderboards are showing')).toBeNull()
    expect(screen.queryByText('No active incidents')).toBeNull()
    expect(screen.getAllByText('Paused sources: 1 — see the list below').length).toBeGreaterThan(0)
    // Still ranked on the other period boards: say which period is paused.
    expect(screen.getByText('Paused on 30D')).toBeInTheDocument()
    expect(screen.queryByText('Paused')).toBeNull()
  })

  // #908 group 7: nothing to report means no incidents card at all (it used to
  // be a ~270px empty card), and fixed row labels never wrap on a phone.
  it('renders no incidents card when every check passes and nothing is paused', async () => {
    const allGood = {
      ...health,
      status: 'healthy',
      checks: {
        ...health.checks,
        freshness: {
          ...health.checks.freshness,
          status: 'pass',
          details: {
            ...health.checks.freshness.details,
            sourceSummary: { total: 1, fresh: 1, stale: 0, critical: 0, unknown: 0 },
            coverage: { expectedSourceBoards: 1, visibleSourceBoards: 1 },
            sources: [health.checks.freshness.details.sources[0]],
          },
        },
      },
    }
    global.fetch = jest.fn(async () => ({
      status: 200,
      json: async () => allGood,
    })) as unknown as typeof fetch

    render(<StatusPage />)
    expect(await screen.findByText('Binance · Futures')).toBeInTheDocument()
    expect(screen.queryByText('Active Incidents')).toBeNull()
    expect(screen.queryByText('No active incidents')).toBeNull()

    const label = screen.getByText('Source updates').parentElement as HTMLElement
    expect(label.style.whiteSpace).toBe('nowrap')
    expect(label.style.flexShrink).toBe('0')
  })

  it('still lists incidents when something is affected', async () => {
    render(<StatusPage />)
    expect(await screen.findByText('Active Incidents')).toBeInTheDocument()
  })
})
