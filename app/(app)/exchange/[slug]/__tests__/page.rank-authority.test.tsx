import { readFileSync } from 'fs'
import path from 'path'
import React from 'react'

const mockFrom = jest.fn()

jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: mockFrom }),
}))

jest.mock('next/navigation', () => ({
  notFound: jest.fn(),
  redirect: jest.fn(),
}))

jest.mock('@/lib/i18n/server', () => ({
  getServerTranslation: async () => ({
    t: (key: string) =>
      (
        ({
          dataUnknown: 'Unknown',
          exchangePageSubtitle: '{count} ranked traders on {name} ({type}) in the {period} board.',
          days90: '90D',
          days30: '30D',
          days7: '7D',
          exchangePageAboutBody: 'Arena tracks {count} active traders on {name}.',
          exchangePageSubtitleEmpty: '{name} ({type}) has no published ranking right now.',
        }) as Record<string, string>
      )[key] ?? key,
  }),
}))

jest.mock('@/app/components/ui/PageHeader', () => ({
  __esModule: true,
  default: 'page-header',
}))

interface QueryCall {
  method: string
  args: unknown[]
}

function makeQuery(
  result: { data?: unknown[] | null; error: unknown; count?: number | null },
  calls?: QueryCall[]
) {
  const proxy = new Proxy<Record<string, unknown>>(
    {},
    {
      get(_target, property) {
        if (property === 'then') {
          return (
            resolve: (value: typeof result) => unknown,
            reject: (reason: unknown) => unknown
          ) => Promise.resolve(result).then(resolve, reject)
        }
        return jest.fn((...args: unknown[]) => {
          calls?.push({ method: String(property), args })
          return proxy
        })
      },
    }
  )
  return proxy
}

function publicRankedRow(overrides: Record<string, unknown> = {}) {
  return {
    source: 'binance_futures',
    source_trader_id: 'trader-id',
    handle: 'Trader',
    arena_score: 99,
    roi: 30,
    pnl: 1000,
    win_rate: 60,
    max_drawdown: 20,
    rank: 1,
    score_completeness: 'full',
    metrics_estimated: false,
    is_outlier: false,
    computed_at: new Date().toISOString(),
    season_id: '90D',
    ...overrides,
  }
}

type ElementProps = { children?: React.ReactNode; subtitle?: string }

function findElementByType(node: React.ReactNode, type: unknown): React.ReactElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElementByType(child, type)
      if (found) return found
    }
    return null
  }
  if (!React.isValidElement(node)) return null
  if (node.type === type) return node
  return findElementByType((node.props as ElementProps).children, type)
}

import ExchangeLandingPage, { generateMetadata } from '../page'

describe('exchange landing page public rank authority', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('reads both rankings and the displayed total from the verified public view', async () => {
    const topQueryCalls: QueryCall[] = []
    const countQueryCalls: QueryCall[] = []
    mockFrom
      .mockReturnValueOnce(
        makeQuery(
          {
            data: [publicRankedRow({ handle: 'Rank One', source_trader_id: 'rank-one' })],
            error: null,
          },
          topQueryCalls
        )
      )
      .mockReturnValueOnce(makeQuery({ count: 42, error: null }, countQueryCalls))

    const metadata = await generateMetadata({ params: Promise.resolve({ slug: 'binance' }) })

    expect(metadata.description).toEqual(expect.stringContaining('42 ranked Binance traders'))
    expect(metadata.description).toEqual(
      expect.stringContaining('Top trader: Rank One (+30.0% ROI)')
    )
    expect(mockFrom).toHaveBeenCalledTimes(2)
    expect(mockFrom).toHaveBeenNthCalledWith(1, 'public_ranked_leaderboard')
    expect(mockFrom).toHaveBeenNthCalledWith(2, 'public_ranked_leaderboard')
    expect(topQueryCalls.find(({ method }) => method === 'select')?.args[0]).toBe(
      'source,source_trader_id,handle,arena_score,roi,pnl,win_rate,max_drawdown,rank,score_completeness,metrics_estimated,is_outlier,computed_at,season_id,rank_board,pnl_currency'
    )
    expect(countQueryCalls.find(({ method }) => method === 'select')?.args).toEqual([
      '*',
      { count: 'exact', head: true },
    ])
  })

  it('renders an explicit unknown count rather than a page-length or failed exact count', async () => {
    mockFrom
      .mockReturnValueOnce(
        makeQuery({
          data: [publicRankedRow({ handle: 'Rank One', source_trader_id: 'rank-one' })],
          error: null,
        })
      )
      .mockReturnValueOnce(makeQuery({ count: 0, error: null }))

    const page = await ExchangeLandingPage({ params: Promise.resolve({ slug: 'binance' }) })
    const header = findElementByType(page, 'page-header')

    expect((header?.props as ElementProps | undefined)?.subtitle).toContain('Unknown')
    expect((header?.props as ElementProps | undefined)?.subtitle).not.toContain('1 ranked')
  })

  it('says the board is unpublished instead of "0 ranked traders" when it is empty', async () => {
    mockFrom
      // 90D, 30D and 7D all read back empty (#1388).
      .mockReturnValueOnce(makeQuery({ data: [], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 0, error: null }))
      .mockReturnValueOnce(makeQuery({ data: [], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 0, error: null }))
      .mockReturnValueOnce(makeQuery({ data: [], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 0, error: null }))

    const page = await ExchangeLandingPage({ params: Promise.resolve({ slug: 'binance' }) })
    const subtitle = (findElementByType(page, 'page-header')?.props as ElementProps | undefined)
      ?.subtitle

    expect(subtitle).toContain('no published ranking')
    expect(subtitle).not.toMatch(/\b0 ranked/)
  })

  it('does not render a top-trader metadata claim after a malformed cohort row', async () => {
    mockFrom
      .mockReturnValueOnce(
        makeQuery({
          data: [
            publicRankedRow({ handle: 'Rank One', source_trader_id: 'rank-one' }),
            publicRankedRow({
              source_trader_id: 'partial-row',
              handle: 'Partial Row',
              metrics_estimated: true,
              rank: 2,
            }),
          ],
          error: null,
        })
      )
      .mockReturnValueOnce(makeQuery({ count: 42, error: null }))

    const metadata = await generateMetadata({ params: Promise.resolve({ slug: 'binance' }) })

    expect(metadata.description).toEqual(expect.stringContaining('42 ranked Binance traders'))
    expect(metadata.description).not.toEqual(expect.stringContaining('Top trader:'))
    // Rows that fail the public proof are not a confirmed empty board (#1388).
    expect(metadata.robots).toBeUndefined()
  })

  it('does not query raw retained observations for a quarantined exchange', async () => {
    const metadata = await generateMetadata({ params: Promise.resolve({ slug: 'bingx_spot' }) })

    expect(mockFrom).not.toHaveBeenCalled()
    expect(metadata.description).not.toEqual(expect.stringContaining('ranked BingX traders'))
  })
})

describe('exchange landing page counts traders with performance', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  const idleFilter = (calls: QueryCall[]) =>
    calls.filter(({ method, args }) => method === 'eq' && args[0] === 'idle_window')

  it('leaves idle-window rows out of the count and of the top list alike', async () => {
    const topQueryCalls: QueryCall[] = []
    const countQueryCalls: QueryCall[] = []
    mockFrom
      .mockReturnValueOnce(
        makeQuery(
          {
            data: [publicRankedRow({ handle: 'Rank One', source_trader_id: 'rank-one' })],
            error: null,
          },
          topQueryCalls
        )
      )
      .mockReturnValueOnce(makeQuery({ count: 42, error: null }, countQueryCalls))

    const metadata = await generateMetadata({ params: Promise.resolve({ slug: 'binance' }) })

    // One predicate on both queries: a count below the rows shown would be
    // read as unknown.
    expect(idleFilter(topQueryCalls).map(({ args }) => args)).toEqual([['idle_window', false]])
    expect(idleFilter(countQueryCalls).map(({ args }) => args)).toEqual([['idle_window', false]])
    // Old rule (full rows, none idle): the predicate removes nothing and the
    // page says what it said before.
    expect(metadata.description).toEqual(expect.stringContaining('42 ranked Binance traders'))
    expect(metadata.description).toEqual(
      expect.stringContaining('Top trader: Rank One (+30.0% ROI)')
    )
  })

  it('shows no published ranking for an exchange served only through idle rows', async () => {
    // With the predicate both queries come back empty for such an exchange.
    mockFrom
      // 90D, 30D and 7D all read back empty (#1388).
      .mockReturnValueOnce(makeQuery({ data: [], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 0, error: null }))
      .mockReturnValueOnce(makeQuery({ data: [], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 0, error: null }))
      .mockReturnValueOnce(makeQuery({ data: [], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 0, error: null }))

    const page = await ExchangeLandingPage({ params: Promise.resolve({ slug: 'binance' }) })
    const subtitle = (findElementByType(page, 'page-header')?.props as ElementProps | undefined)
      ?.subtitle

    expect(subtitle).toContain('no published ranking')
  })
})

describe('exchange landing page shows the rank within the exchange (#694)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  function collectText(node: React.ReactNode): string {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(collectText).join('')
    if (!React.isValidElement(node)) return ''
    return collectText((node.props as ElementProps).children)
  }

  it('numbers the rows 1..N instead of the cross-exchange rank', async () => {
    mockFrom
      .mockReturnValueOnce(
        makeQuery({
          data: [
            publicRankedRow({ handle: 'First', source_trader_id: 'first', rank: 523 }),
            publicRankedRow({ handle: 'Second', source_trader_id: 'second', rank: 611 }),
          ],
          error: null,
        })
      )
      .mockReturnValueOnce(makeQuery({ count: 42, error: null }))

    const page = await ExchangeLandingPage({ params: Promise.resolve({ slug: 'binance' }) })
    const tbody = findElementByType(page, 'tbody')
    const text = collectText(tbody)

    // Plain numbers like the homepage ranking (#696), never a "#" prefix.
    expect(text).toMatch(/^1First/)
    expect(text).toContain('2Second')
    expect(text).not.toContain('#')
    expect(text).not.toContain('523')
    expect(text).not.toContain('611')
  })

  it('keeps the figures whole on phones: the table opts into truncating names (#696)', async () => {
    mockFrom
      .mockReturnValueOnce(
        makeQuery({
          data: [publicRankedRow({ handle: 'First', source_trader_id: 'first', rank: 1 })],
          error: null,
        })
      )
      .mockReturnValueOnce(makeQuery({ count: 42, error: null }))

    const page = await ExchangeLandingPage({ params: Promise.resolve({ slug: 'binance' }) })
    const table = findElementByType(page, 'table') as React.ReactElement<{ className?: string }>
    expect(table.props.className).toBe('exch-top-table')
    const css = readFileSync(path.join(process.cwd(), 'app/globals.css'), 'utf8')
    expect(css).toMatch(/\.exch-top-table th,\s*\.exch-top-table td \{\s*white-space: nowrap;/)
    expect(css).toContain('.exch-top-name {')
  })

  it('gives each row an avatar placeholder and a truncating, visibly linked name (#907)', async () => {
    mockFrom
      .mockReturnValueOnce(
        makeQuery({
          data: [
            publicRankedRow({ handle: 'Fixed-Explorer-Alpha', source_trader_id: 'fixed', rank: 1 }),
          ],
          error: null,
        })
      )
      .mockReturnValueOnce(makeQuery({ count: 42, error: null }))

    type ClassProps = ElementProps & {
      className?: string
      href?: string
      'data-initial'?: string
      'aria-hidden'?: string
    }
    const byClass = (
      node: React.ReactNode,
      cls: string,
      found: React.ReactElement<ClassProps>[] = []
    ) => {
      if (Array.isArray(node)) node.forEach((child) => byClass(child, cls, found))
      else if (React.isValidElement(node)) {
        const el = node as React.ReactElement<ClassProps>
        if (el.props.className === cls) found.push(el)
        byClass(el.props.children, cls, found)
      }
      return found
    }

    const page = await ExchangeLandingPage({ params: Promise.resolve({ slug: 'binance' }) })
    const tbody = findElementByType(page, 'tbody')

    const [avatar] = byClass(tbody, 'exch-top-avatar')
    expect(avatar.props['data-initial']).toBe('F')
    expect(avatar.props['aria-hidden']).toBe('true')

    // The name is its own element inside the link, so the ellipsis can apply.
    const [link] = byClass(tbody, 'exch-top-link')
    expect(link.type).toBe('a')
    // Linked by the trader id, as the main ranking rows are; the handle is only
    // the label (#1314).
    expect(link.props.href).toBe('/trader/fixed?platform=binance_futures')
    const [name] = byClass(link, 'exch-top-name')
    expect(collectText(name)).toBe('Fixed-Explorer-Alpha')
    // The chevron is a desktop cue only.
    const [chevron] = byClass(link, 'exch-top-chevron hide-mobile')
    expect(chevron.props['aria-hidden']).toBe('true')
  })

  it('keeps rank, trader, score and ROI on a phone and hides only the PnL column (#907)', async () => {
    mockFrom
      .mockReturnValueOnce(
        makeQuery({
          data: [
            publicRankedRow({ handle: 'First', source_trader_id: 'first', pnl_currency: 'USDT' }),
          ],
          error: null,
        })
      )
      .mockReturnValueOnce(makeQuery({ count: 42, error: null }))

    type CellProps = ElementProps & { className?: string }
    const collect = (
      node: React.ReactNode,
      type: 'th' | 'td',
      found: React.ReactElement<CellProps>[] = []
    ) => {
      if (Array.isArray(node)) node.forEach((child) => collect(child, type, found))
      else if (React.isValidElement(node)) {
        if (node.type === type) found.push(node as React.ReactElement<CellProps>)
        else collect((node.props as ElementProps).children, type, found)
      }
      return found
    }
    const phoneHidden = (cell: React.ReactElement<CellProps>) =>
      (cell.props.className ?? '').split(' ').includes('hide-mobile')

    const page = await ExchangeLandingPage({ params: Promise.resolve({ slug: 'binance' }) })
    const table = findElementByType(page, 'table')
    const headers = collect(table, 'th')
    const cells = collect(findElementByType(page, 'tbody'), 'td')

    // #933: the rank header carries its full label (hidden on a phone) plus
    // the short "#" a phone shows, and keeps the full label for screen readers.
    expect(headers.map((th) => collectText(th))).toEqual([
      'exchangePageColRank#',
      'exchangePageColTrader',
      'exchangePageColScore',
      'exchangePageColRoi',
      'exchangePageColPnl',
    ])
    // Header and body agree column by column: only the last (PnL) is hidden.
    expect(headers.map(phoneHidden)).toEqual([false, false, false, false, true])
    expect(cells.map(phoneHidden)).toEqual([false, false, false, false, true])
    expect(collectText(cells[4])).toBe('+1.0K USDT')
    expect((headers[0].props as { 'aria-label'?: string })['aria-label']).toBe(
      'exchangePageColRank'
    )
  })
})

describe('exchange landing page PnL follows the verified-currency rule (#875)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  type CellProps = ElementProps & { title?: string }

  function text(node: React.ReactNode): string {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(text).join('')
    if (!React.isValidElement(node)) return ''
    return text((node.props as ElementProps).children)
  }

  function cells(node: React.ReactNode, found: React.ReactElement<CellProps>[] = []) {
    if (Array.isArray(node)) node.forEach((child) => cells(child, found))
    else if (React.isValidElement(node)) {
      if (node.type === 'td') found.push(node as React.ReactElement<CellProps>)
      cells((node.props as ElementProps).children, found)
    }
    return found
  }

  async function pnlCell(row: Record<string, unknown>) {
    mockFrom
      .mockReturnValueOnce(
        makeQuery({
          data: [publicRankedRow({ handle: 'First', source_trader_id: 'first', ...row })],
          error: null,
        })
      )
      .mockReturnValueOnce(makeQuery({ count: 42, error: null }))
    const page = await ExchangeLandingPage({ params: Promise.resolve({ slug: 'binance' }) })
    const row1 = cells(findElementByType(page, 'tbody'))
    return row1[row1.length - 1]
  }

  it('shows the verified settlement currency as a suffix, like the homepage row', async () => {
    const cell = await pnlCell({ pnl: 122_000, pnl_currency: 'USDT' })
    expect(text(cell)).toBe('+122.0K USDT')
    expect(text(cell)).not.toContain('$')
  })

  it('formats a loss and a small amount by the shared PnL rule', async () => {
    expect(text(await pnlCell({ pnl: -950, pnl_currency: 'USDC' }))).toBe('-950.00 USDC')
    expect(text(await pnlCell({ pnl: 3_760_000, pnl_currency: 'USDT' }))).toBe('+3.76M USDT')
  })

  it('withholds a PnL whose currency is not verified instead of guessing "$"', async () => {
    for (const pnl_currency of [undefined, null, 'DOGE']) {
      const cell = await pnlCell({ pnl: 122_000, pnl_currency })
      expect(text(cell)).toBe('—')
      expect(cell.props.title).toBe('pnlCurrencyUnverified')
    }
  })
})

describe('exchange top-ten links (#1314)', () => {
  const textOf = (node: React.ReactNode): string => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    if (!React.isValidElement(node)) return ''
    return textOf((node.props as { children?: React.ReactNode }).children)
  }

  it('links a trader whose handle the profile lookup cannot resolve by its id', async () => {
    mockFrom
      .mockReturnValueOnce(
        makeQuery({
          data: [
            publicRankedRow({
              handle: '10,000% ROI TOURNAMENT',
              source_trader_id: '98765',
              rank: 7,
            }),
          ],
          error: null,
        })
      )
      .mockReturnValueOnce(makeQuery({ count: 1, error: null }))

    const page = await ExchangeLandingPage({ params: Promise.resolve({ slug: 'binance' }) })
    const links: React.ReactElement<{ href?: string; className?: string }>[] = []
    const walk = (node: React.ReactNode) => {
      if (Array.isArray(node)) node.forEach(walk)
      else if (React.isValidElement(node)) {
        const el = node as React.ReactElement<{
          href?: string
          className?: string
          children?: React.ReactNode
        }>
        if (el.props.className === 'exch-top-link') links.push(el)
        walk(el.props.children)
      }
    }
    walk(page)

    expect(links).toHaveLength(1)
    expect(links[0].props.href).toBe('/trader/98765?platform=binance_futures')
    expect(textOf(links[0])).toContain('10,000% ROI TOURNAMENT')
  })
})

describe('exchange structured data links each trader by its canonical URL (#1320)', () => {
  it('uses /trader/{id}?platform= for every listed trader, not the display name', async () => {
    mockFrom
      .mockReturnValueOnce(
        makeQuery({
          data: [
            publicRankedRow({ handle: 'has***@gmail.com', source_trader_id: 'masked-1', rank: 3 }),
          ],
          error: null,
        })
      )
      .mockReturnValueOnce(makeQuery({ count: 1, error: null }))

    const page = await ExchangeLandingPage({ params: Promise.resolve({ slug: 'binance' }) })
    // Structured data is passed to <JsonLd data={…}> as objects.
    const schemas: unknown[] = []
    const walk = (node: React.ReactNode) => {
      if (Array.isArray(node)) node.forEach(walk)
      else if (React.isValidElement(node)) {
        const props = node.props as { data?: unknown; children?: React.ReactNode }
        if (props.data !== undefined) schemas.push(props.data)
        walk(props.children)
      }
    }
    walk(page)

    const urls = JSON.stringify(schemas).match(/https:[^"]*\/trader\/[^"]*/g) ?? []
    expect(urls.length).toBeGreaterThan(0)
    for (const url of urls) expect(url).toMatch(/\/trader\/masked-1\?platform=binance_futures$/)
  })
})

describe('an exchange that does not exist (#1295)', () => {
  it('renders the in-app not-found view in place instead of throwing notFound()', async () => {
    const { notFound } = jest.requireMock('next/navigation') as { notFound: jest.Mock }
    notFound.mockClear()
    mockFrom.mockClear()

    const page = await ExchangeLandingPage({
      params: Promise.resolve({ slug: 'not-an-exchange' }),
    })

    // A thrown notFound() after the 200 shell is only resolved in the browser
    // (React #419); the page returns the not-found view instead.
    expect(notFound).not.toHaveBeenCalled()
    expect(React.isValidElement(page)).toBe(true)
    expect((page as React.ReactElement<{ inAppShell?: boolean }>).props.inAppShell).toBe(true)
    // Nothing about an unknown source is read from the database.
    expect(mockFrom).not.toHaveBeenCalled()
  })

  it('marks the same page noindex', async () => {
    const metadata = await generateMetadata({
      params: Promise.resolve({ slug: 'not-an-exchange' }),
    })
    expect(metadata.robots).toEqual({ index: false, follow: false })
  })
})

describe('exchange page robots for an empty board (#1388)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('takes a confirmed empty board out of the index but keeps links followed', async () => {
    mockFrom
      // 90D, 30D and 7D all read back empty (#1388).
      .mockReturnValueOnce(makeQuery({ data: [], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 0, error: null }))
      .mockReturnValueOnce(makeQuery({ data: [], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 0, error: null }))
      .mockReturnValueOnce(makeQuery({ data: [], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 0, error: null }))

    const metadata = await generateMetadata({ params: Promise.resolve({ slug: 'binance' }) })

    expect(metadata.robots).toEqual({ index: false, follow: true })
  })

  it('leaves a board with published traders indexable', async () => {
    mockFrom
      .mockReturnValueOnce(
        makeQuery({ data: [publicRankedRow({ source_trader_id: 'rank-one' })], error: null })
      )
      .mockReturnValueOnce(makeQuery({ count: 42, error: null }))

    const metadata = await generateMetadata({ params: Promise.resolve({ slug: 'binance' }) })

    expect(metadata.robots).toBeUndefined()
  })

  it('does not drop the page from the index when the top query fails', async () => {
    mockFrom
      .mockReturnValueOnce(makeQuery({ data: null, error: { message: 'timeout' } }))
      .mockReturnValueOnce(makeQuery({ count: null, error: { message: 'timeout' } }))

    const metadata = await generateMetadata({ params: Promise.resolve({ slug: 'binance' }) })

    expect(metadata.robots).toBeUndefined()
  })

  it('falls back to the 30D board when a source has no 90D board (kucoin)', async () => {
    const thirtyDayCalls: QueryCall[] = []
    mockFrom
      .mockReturnValueOnce(makeQuery({ data: [], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 0, error: null }))
      .mockReturnValueOnce(
        makeQuery(
          {
            data: [publicRankedRow({ source_trader_id: 'k-1', season_id: '30D' })],
            error: null,
          },
          thirtyDayCalls
        )
      )
      .mockReturnValueOnce(makeQuery({ count: 12, error: null }))

    const metadata = await generateMetadata({ params: Promise.resolve({ slug: 'binance' }) })

    expect(metadata.robots).toBeUndefined()
    expect(metadata.description).toEqual(expect.stringContaining('12 ranked'))
    // The 30D rows passed the public proof and are the ones shown.
    expect(metadata.description).toEqual(expect.stringContaining('Top trader:'))
    expect(thirtyDayCalls).toContainEqual({ method: 'eq', args: ['season_id', '30D'] })
  })

  it('names the 30D window in the subtitle when the 90D board is empty', async () => {
    mockFrom
      .mockReturnValueOnce(makeQuery({ data: [], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 0, error: null }))
      .mockReturnValueOnce(
        makeQuery({
          data: [publicRankedRow({ source_trader_id: 'k-1', season_id: '30D' })],
          error: null,
        })
      )
      .mockReturnValueOnce(makeQuery({ count: 12, error: null }))

    const page = await ExchangeLandingPage({ params: Promise.resolve({ slug: 'binance' }) })
    const subtitle = (findElementByType(page, 'page-header')?.props as ElementProps | undefined)
      ?.subtitle

    expect(subtitle).toContain('in the 30D board')
    expect(subtitle).not.toContain('90D')
  })

  it('opens the full rankings on the window the page shows', async () => {
    mockFrom
      .mockReturnValueOnce(makeQuery({ data: [], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 0, error: null }))
      .mockReturnValueOnce(
        makeQuery({
          data: [publicRankedRow({ source_trader_id: 'k-1', season_id: '30D' })],
          error: null,
        })
      )
      .mockReturnValueOnce(makeQuery({ count: 12, error: null }))

    const page = await ExchangeLandingPage({ params: Promise.resolve({ slug: 'binance' }) })
    const hrefs: string[] = []
    const walk = (node: React.ReactNode): void => {
      if (Array.isArray(node)) return node.forEach(walk)
      if (!React.isValidElement(node)) return
      const props = node.props as { href?: unknown; children?: React.ReactNode }
      if (typeof props.href === 'string') hrefs.push(props.href)
      walk(props.children)
    }
    walk(page)

    expect(hrefs).toContain('/?ex=binance_futures&range=30D')
  })

  it('links a confirmed empty board to the default 90D rankings', async () => {
    mockFrom
      .mockReturnValueOnce(makeQuery({ data: [], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 0, error: null }))
      .mockReturnValueOnce(makeQuery({ data: [], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 0, error: null }))
      .mockReturnValueOnce(makeQuery({ data: [], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 0, error: null }))

    const page = await ExchangeLandingPage({ params: Promise.resolve({ slug: 'binance' }) })
    const hrefs: string[] = []
    const walk = (node: React.ReactNode): void => {
      if (Array.isArray(node)) return node.forEach(walk)
      if (!React.isValidElement(node)) return
      const props = node.props as { href?: unknown; children?: React.ReactNode }
      if (typeof props.href === 'string') hrefs.push(props.href)
      walk(props.children)
    }
    walk(page)

    expect(hrefs).toContain('/?ex=binance_futures')
    expect(hrefs.some((href) => href.includes('range='))).toBe(false)
  })

  it('does not confirm an empty board when a later window read fails', async () => {
    mockFrom
      .mockReturnValueOnce(makeQuery({ data: [], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 0, error: null }))
      .mockReturnValueOnce(makeQuery({ data: null, error: { message: 'timeout' } }))
      .mockReturnValueOnce(makeQuery({ count: null, error: { message: 'timeout' } }))

    const metadata = await generateMetadata({ params: Promise.resolve({ slug: 'binance' }) })

    expect(metadata.robots).toBeUndefined()
  })

  it('does not drop the page from the index when the read throws', async () => {
    mockFrom.mockImplementation(() => {
      throw new Error('network down')
    })

    const metadata = await generateMetadata({ params: Promise.resolve({ slug: 'binance' }) })

    expect(metadata.robots).toBeUndefined()
    mockFrom.mockReset()
  })
})
