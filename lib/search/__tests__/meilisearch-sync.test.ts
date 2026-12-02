import {
  MEILISEARCH_SYNC_PAGE_SIZE,
  MEILISEARCH_SYNC_UPLOAD_CHUNK,
  MEILISEARCH_SYNC_UPLOAD_MAX_BYTES,
  chunkMeilisearchDocumentsByBytes,
  syncPublicRankingsToMeilisearch,
  toMeilisearchTraderDocument,
  type MeilisearchSyncSqlClient,
} from '../meilisearch-sync'

function rankRow(season: string, rank: number, overrides: Record<string, unknown> = {}) {
  return {
    source: 'binance_futures',
    source_trader_id: `t-${rank}`,
    season_id: season,
    handle: `h${rank}`,
    avatar_url: null,
    roi: '12.5',
    pnl: '1000.00',
    arena_score: '70.10',
    win_rate: '55.00',
    max_drawdown: null,
    followers: '3',
    rank: String(rank),
    trader_type: null,
    computed_at: '2026-11-12T00:00:00.000000Z',
    ...overrides,
  }
}

function fakeResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    json: async () => body,
  }
}

function harness(rowsBySeason: Record<string, ReturnType<typeof rankRow>[]>) {
  const statements: Array<{ text: string; values?: readonly unknown[] }> = []
  let released: boolean | undefined
  const client: MeilisearchSyncSqlClient = {
    async query<Row>(text: string, values?: readonly unknown[]) {
      statements.push({ text, values })
      if (!text.includes('public_ranked_leaderboard')) return { rows: [] as Row[] }
      const [season, afterRank, limit] = values as [string, number, number]
      const rows = (rowsBySeason[season] ?? [])
        .filter((row) => Number(row.rank) > afterRank)
        .slice(0, limit)
      return { rows: rows as unknown as Row[] }
    },
    release(destroy) {
      released = destroy ?? false
    },
  }
  const requests: Array<{ url: string; method: string; body: unknown }> = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    requests.push({ url, method: String(init.method), body: JSON.parse(String(init.body)) })
    return fakeResponse(202, { taskUid: requests.length })
  }) as unknown as typeof fetch
  return { client, statements, requests, fetchImpl, released: () => released }
}

describe('toMeilisearchTraderDocument', () => {
  it('keeps the live compound id format and numeric fields', () => {
    const doc = toMeilisearchTraderDocument(
      rankRow('90D', 1, { source_trader_id: '0xAb:c' }),
      '90D'
    )
    expect(doc.id).toBe('binance_futures--0xAb_c--90D')
    expect(doc).toMatchObject({ rank: 1, roi: 12.5, arena_score: 70.1, max_drawdown: null })
  })

  it('labels the rank computation time as computed_at, never as a display-time key', () => {
    const doc = toMeilisearchTraderDocument(rankRow('90D', 1), '90D')
    expect(doc.computed_at).toBe('2026-11-12T00:00:00.000000Z')
    expect(doc).not.toHaveProperty('updated_at')
  })

  it('refuses a row from another season or without a rank', () => {
    expect(() => toMeilisearchTraderDocument(rankRow('7D', 1), '90D')).toThrow(/season/)
    expect(() => toMeilisearchTraderDocument(rankRow('90D', 0), '90D')).toThrow(/rank/)
  })
})

describe('syncPublicRankingsToMeilisearch', () => {
  it('reads every season from the sealed view in one read-only snapshot, then uploads', async () => {
    const many = Array.from({ length: MEILISEARCH_SYNC_PAGE_SIZE + 2 }, (_, index) =>
      rankRow('90D', index + 1)
    )
    const h = harness({ '7D': [rankRow('7D', 1)], '30D': [], '90D': many })
    const result = await syncPublicRankingsToMeilisearch({
      connect: async () => h.client,
      meiliUrl: 'https://meili.example/',
      meiliAdminKey: 'k',
      fetchImpl: h.fetchImpl,
    })
    expect(result).toEqual({
      ok: true,
      traders: MEILISEARCH_SYNC_PAGE_SIZE + 3,
      seasons: { '7D': 1, '30D': 0, '90D': MEILISEARCH_SYNC_PAGE_SIZE + 2 },
      errors: {},
    })
    expect(h.statements[0].text).toBe('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    expect(h.statements[h.statements.length - 1].text).toBe('COMMIT')
    expect(h.statements.some((s) => /leaderboard_ranks\b/.test(s.text))).toBe(false)
    expect(h.released()).toBe(false)
    expect(h.requests[0]).toMatchObject({
      url: 'https://meili.example/indexes/traders/settings/filterable-attributes',
      method: 'PUT',
    })
    expect(h.requests.slice(1).every((r) => r.url.endsWith('/indexes/traders/documents'))).toBe(
      true
    )
  })

  it('fails closed (no upload) when the sealed read fails', async () => {
    const h = harness({})
    const failing: MeilisearchSyncSqlClient = {
      async query<Row>(text: string) {
        if (text.includes('public_ranked_leaderboard')) throw new Error('boom')
        return { rows: [] as Row[] }
      },
      release: h.client.release,
    }
    await expect(
      syncPublicRankingsToMeilisearch({
        connect: async () => failing,
        meiliUrl: 'https://m',
        meiliAdminKey: 'k',
        fetchImpl: h.fetchImpl,
      })
    ).rejects.toThrow('boom')
    expect(h.requests).toHaveLength(0)
  })

  it('throws when Meilisearch rejects an upload', async () => {
    const h = harness({ '7D': [rankRow('7D', 1)] })
    const rejecting = (async () => fakeResponse(500, 'nope')) as unknown as typeof fetch
    await expect(
      syncPublicRankingsToMeilisearch({
        connect: async () => h.client,
        meiliUrl: 'https://m',
        meiliAdminKey: 'k',
        fetchImpl: rejecting,
      })
    ).rejects.toThrow(/500/)
  })

  it('refuses to run without configuration', async () => {
    await expect(
      syncPublicRankingsToMeilisearch({
        connect: async () => {
          throw new Error('must not connect')
        },
        meiliUrl: '',
        meiliAdminKey: '',
      })
    ).rejects.toThrow(/not configured/)
  })
})

describe('chunkMeilisearchDocumentsByBytes', () => {
  const bodyBytes = (batch: unknown[]) => Buffer.byteLength(JSON.stringify(batch), 'utf8')

  it('keeps every batch body within the byte limit and preserves order', () => {
    const docs = Array.from({ length: 50 }, (_, i) => ({ id: i, pad: 'x'.repeat(90) }))
    const batches = chunkMeilisearchDocumentsByBytes(docs, 1_000, 5_000)
    expect(batches.length).toBeGreaterThan(1)
    for (const batch of batches) expect(bodyBytes(batch)).toBeLessThanOrEqual(1_000)
    expect(batches.flat()).toEqual(docs)
  })

  it('packs a batch exactly up to the limit, counting separators', () => {
    const doc = { a: 1 } // 7 bytes each; [d,d] = 2 + 7 + 1 + 7 = 17
    expect(chunkMeilisearchDocumentsByBytes([doc, doc, doc], 17, 10)).toEqual([[doc, doc], [doc]])
  })

  it('counts multi-byte UTF-8 characters by bytes, not string length', () => {
    const doc = { h: '交易员'.repeat(20) } // 68 UTF-16 units, 188 UTF-8 bytes
    // By string length two docs (2 + 68 + 1 + 68 = 139) would fit in 300; by bytes they do not.
    const batches = chunkMeilisearchDocumentsByBytes([doc, doc, doc], 300, 10)
    expect(batches.map((b) => b.length)).toEqual([1, 1, 1])
    for (const batch of batches) expect(bodyBytes(batch)).toBeLessThanOrEqual(300)
  })

  it('also caps the number of documents per batch', () => {
    const docs = Array.from({ length: 7 }, (_, i) => ({ i }))
    expect(chunkMeilisearchDocumentsByBytes(docs, 1_000_000, 3).map((b) => b.length)).toEqual([
      3, 3, 1,
    ])
  })

  it('throws instead of sending a single oversized document', () => {
    expect(() => chunkMeilisearchDocumentsByBytes([{ big: 'x'.repeat(100) }], 50, 10)).toThrow(
      /exceeds the 50-byte upload limit/
    )
  })

  it('returns no batches for no documents', () => {
    expect(chunkMeilisearchDocumentsByBytes([], 100, 10)).toEqual([])
  })
})

describe('syncPublicRankingsToMeilisearch upload size (#816)', () => {
  it('splits a 5,000-row season into requests that each stay under the byte limit', async () => {
    const rows = Array.from({ length: MEILISEARCH_SYNC_UPLOAD_CHUNK }, (_, index) =>
      rankRow('90D', index + 1, {
        handle: `trader-handle-${index}-${'a'.repeat(24)}`,
        avatar_url: `https://cdn.example.com/avatars/${index}-${'b'.repeat(40)}.png`,
      })
    )
    const h = harness({ '7D': [], '30D': [], '90D': rows })
    await syncPublicRankingsToMeilisearch({
      connect: async () => h.client,
      meiliUrl: 'https://m',
      meiliAdminKey: 'k',
      fetchImpl: h.fetchImpl,
    })
    const uploads = h.requests.filter((r) => r.url.endsWith('/indexes/traders/documents'))
    // Before #816 these 5,000 documents went out as one body of well over 1 MiB.
    expect(
      Buffer.byteLength(JSON.stringify(uploads.flatMap((u) => u.body as unknown[])))
    ).toBeGreaterThan(1024 * 1024)
    expect(uploads.length).toBeGreaterThan(1)
    for (const upload of uploads) {
      expect(Buffer.byteLength(JSON.stringify(upload.body), 'utf8')).toBeLessThanOrEqual(
        MEILISEARCH_SYNC_UPLOAD_MAX_BYTES
      )
    }
    const uploadedRanks = uploads
      .flatMap((u) => u.body as Array<{ rank: number }>)
      .map((d) => d.rank)
      .sort((a, b) => a - b)
    expect(uploadedRanks).toEqual(rows.map((_, index) => index + 1))
  })
})
