/**
 * @jest-environment node
 */
import { fetchAndStoreFlashNews, RSS_FEEDS, type FlashNewsFetchDeps } from '../fetch-and-store'

const NOW = Date.parse('2026-12-14T00:00:00Z')

function rssResponse(items: Array<{ title: string; description?: string; pubDate?: string }>) {
  return {
    ok: true,
    json: async () => ({ status: 'ok', items }),
  } as unknown as Response
}

const notOk = { ok: false, json: async () => ({}) } as unknown as Response

function fakeSupabase(opts: {
  existing?: Array<{ title: string }>
  existingError?: { message: string } | null
  insertError?: { message: string } | null
  insertedIds?: number
}) {
  const upserts: Array<{ rows: unknown[]; options: unknown }> = []
  const gteCalls: Array<[string, string]> = []
  const client = {
    from: (table: string) => {
      expect(table).toBe('flash_news')
      return {
        select: () => ({
          gte: async (col: string, value: string) => {
            gteCalls.push([col, value])
            return { data: opts.existing ?? [], error: opts.existingError ?? null }
          },
        }),
        upsert: (rows: unknown[], options: unknown) => {
          upserts.push({ rows, options })
          return {
            select: async () =>
              opts.insertError
                ? { data: null, error: opts.insertError }
                : {
                    data: Array.from({ length: opts.insertedIds ?? rows.length }, (_, i) => ({
                      id: i + 1,
                    })),
                    error: null,
                  },
          }
        },
      }
    },
  }
  return { client: client as unknown as FlashNewsFetchDeps['supabase'], upserts, gteCalls }
}

const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }

function deps(
  supabase: FlashNewsFetchDeps['supabase'],
  fetchImpl: FlashNewsFetchDeps['fetch'],
  translate: FlashNewsFetchDeps['translate'] = async (text, target) => `${target}:${text}`
): FlashNewsFetchDeps {
  return { supabase, log, fetch: fetchImpl, translate, now: () => NOW, sleep: async () => {} }
}

/** Only the first feed (CoinDesk) answers; every other feed returns HTTP 500. */
function firstFeedOnly(items: Parameters<typeof rssResponse>[0]): FlashNewsFetchDeps['fetch'] {
  const firstUrl = encodeURIComponent(RSS_FEEDS[0].url)
  return (async (url: string) =>
    String(url).includes(firstUrl) ? rssResponse(items) : notOk) as unknown as typeof fetch
}

beforeEach(() => {
  log.info.mockReset()
  log.warn.mockReset()
  log.error.mockReset()
})

describe('fetchAndStoreFlashNews', () => {
  it('skips titles already stored in the last 24h (case/whitespace-insensitive)', async () => {
    const { client, upserts, gteCalls } = fakeSupabase({
      existing: [{ title: '  bitcoin etf sees record $1.2b inflow ' }],
    })
    const result = await fetchAndStoreFlashNews(
      deps(
        client,
        firstFeedOnly([
          { title: 'Bitcoin ETF sees record $1.2B inflow', pubDate: '2026-12-13 10:00:00' },
          { title: 'Ethereum validators approve Pectra upgrade' },
        ])
      )
    )

    expect(gteCalls).toEqual([['published_at', new Date(NOW - 24 * 3600_000).toISOString()]])
    expect(upserts).toHaveLength(1)
    expect(upserts[0].options).toEqual({ onConflict: 'title', ignoreDuplicates: true })
    expect(upserts[0].rows).toEqual([
      expect.objectContaining({
        title: 'Ethereum validators approve Pectra upgrade',
        source: 'CoinDesk',
        published_at: new Date(NOW).toISOString(),
        title_en: 'Ethereum validators approve Pectra upgrade',
        title_zh: 'zh:Ethereum validators approve Pectra upgrade',
        title_ja: 'ja:Ethereum validators approve Pectra upgrade',
        title_ko: 'ko:Ethereum validators approve Pectra upgrade',
      }),
    ])
    expect(result).toEqual({ count: 1, total_fetched: 2 })
  })

  it('returns "All items already exist" without an upsert when every title is known', async () => {
    const { client, upserts } = fakeSupabase({
      existing: [{ title: 'Bitcoin ETF sees record $1.2B inflow' }],
    })
    await expect(
      fetchAndStoreFlashNews(
        deps(client, firstFeedOnly([{ title: 'Bitcoin ETF sees record $1.2B inflow' }]))
      )
    ).resolves.toEqual({ count: 0, message: 'All items already exist' })
    expect(upserts).toHaveLength(0)
  })

  it('leaves the translated title columns null when translation fails', async () => {
    const { client, upserts } = fakeSupabase({})
    await fetchAndStoreFlashNews(
      deps(
        client,
        firstFeedOnly([{ title: 'Bitcoin ETF sees record $1.2B inflow' }]),
        async () => null
      )
    )
    expect(upserts[0].rows).toEqual([
      expect.objectContaining({
        title_en: 'Bitcoin ETF sees record $1.2B inflow',
        title_zh: null,
        title_ja: null,
        title_ko: null,
      }),
    ])
  })

  it('throws when the insert fails', async () => {
    const { client } = fakeSupabase({ insertError: { message: 'permission denied' } })
    await expect(
      fetchAndStoreFlashNews(
        deps(client, firstFeedOnly([{ title: 'Bitcoin ETF sees record $1.2B inflow' }]))
      )
    ).rejects.toThrow('permission denied')
    expect(log.error).toHaveBeenCalled()
  })

  it('returns count 0 without touching the database when every feed fails', async () => {
    const { client, upserts, gteCalls } = fakeSupabase({})
    const failing = (async () => {
      throw new Error('network down')
    }) as unknown as typeof fetch
    await expect(fetchAndStoreFlashNews(deps(client, failing))).resolves.toEqual({
      count: 0,
      message: 'No items fetched',
    })
    expect(gteCalls).toHaveLength(0)
    expect(upserts).toHaveLength(0)
    expect(log.warn).toHaveBeenCalledTimes(RSS_FEEDS.length)
  })

  it('logs (and does not fail on) an existing-title lookup error', async () => {
    const { client, upserts } = fakeSupabase({ existingError: { message: 'timeout' } })
    await expect(
      fetchAndStoreFlashNews(
        deps(client, firstFeedOnly([{ title: 'Bitcoin ETF sees record $1.2B inflow' }]))
      )
    ).resolves.toEqual({ count: 1, total_fetched: 1 })
    expect(upserts).toHaveLength(1)
    expect(log.warn).toHaveBeenCalledWith(
      '[flash-news-fetch] Existing-title lookup failed:',
      expect.objectContaining({ message: 'timeout' })
    )
  })
})
