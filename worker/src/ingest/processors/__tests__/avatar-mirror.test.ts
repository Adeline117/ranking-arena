/**
 * @jest-environment node
 */
import type { Job } from 'bullmq'

const mockLookup = jest.fn()
const mockPoolQuery = jest.fn()
const mockPoolConnect = jest.fn()
const mockCreateClient = jest.fn()

jest.mock('node:dns/promises', () => ({ lookup: (...args: unknown[]) => mockLookup(...args) }))
jest.mock('@/lib/ingest/db', () => ({
  getIngestPool: () => ({
    query: (...args: unknown[]) => mockPoolQuery(...args),
    connect: (...args: unknown[]) => mockPoolConnect(...args),
  }),
}))
jest.mock('@supabase/supabase-js', () => ({
  createClient: (...args: unknown[]) => mockCreateClient(...args),
}))

import {
  AVATAR_MIRROR_CANDIDATES_SQL,
  AVATAR_MIRROR_DEADLINE_MS,
  AVATAR_MIRROR_MAX_CONSECUTIVE_UPLOAD_FAILURES,
  AVATAR_MIRROR_PACING_MS,
  avatarMirrorObjectPath,
  downloadAvatar,
  processAvatarMirror,
  runAvatarMirror,
  type AvatarDownload,
  type AvatarMirrorDeps,
} from '../avatar-mirror'
import { SafeFetchError } from '@/lib/utils/safe-fetch'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3])
const MIRROR_BASE = 'https://proj.supabase.co/storage/v1/object/public/trader-avatars'

interface TraderRow {
  id: number
  source_slug: string
  exchange_trader_id: string
  avatar_url_origin: string | null
  avatar_url_mirror: string | null
  best_rank: number
  meta: Record<string, string>
}

function trader(id: number, bestRank: number, overrides: Partial<TraderRow> = {}): TraderRow {
  return {
    id,
    source_slug: 'bybit',
    exchange_trader_id: `t${id}`,
    avatar_url_origin: `https://s1.bycsi.com/app/user/${id}.png`,
    avatar_url_mirror: null,
    best_rank: bestRank,
    meta: {},
    ...overrides,
  }
}

/** In-memory arena.traders that honours the predicates the SQL states. */
function harness(table: TraderRow[], overrides: Partial<AvatarMirrorDeps> = {}) {
  const clientQuery = jest.fn(async (text: string) => {
    if (text !== AVATAR_MIRROR_CANDIDATES_SQL) return { rows: [] }
    return {
      rows: table
        .filter(
          (row) =>
            row.avatar_url_origin !== null &&
            row.avatar_url_mirror === null &&
            row.meta.avatar_mirror_failed_at === undefined
        )
        .map((row) => ({ ...row })),
    }
  })
  const release = jest.fn()
  const query = jest.fn(async (text: string, values: readonly unknown[]) => {
    const row = table.find((candidate) => candidate.id === values[0])
    if (!row || row.avatar_url_mirror !== null) return { rowCount: 0 }
    if (text.includes('SET avatar_url_mirror')) row.avatar_url_mirror = String(values[1])
    else row.meta.avatar_mirror_failed_at = 'now'
    return { rowCount: 1 }
  })
  let clock = 0
  const deps: AvatarMirrorDeps = {
    connect: async () => ({ query: clientQuery as never, release }),
    query,
    download: jest.fn(
      async (): Promise<AvatarDownload> => ({
        ok: true,
        bytes: PNG,
        mime: 'image/png',
        extension: 'png',
      })
    ),
    upload: jest.fn(async (path: string) => `${MIRROR_BASE}/${path}`),
    sleep: jest.fn(async () => undefined),
    now: () => clock,
    batchSize: 2,
    rankDepth: 2000,
    ...overrides,
  }
  return {
    deps,
    clientQuery,
    release,
    query,
    advance: (ms: number) => {
      clock += ms
    },
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

describe('board candidate SQL', () => {
  it('reads only the public ranked view, each season down to a rank with a hard row cap (#1641)', () => {
    const sql = AVATAR_MIRROR_CANDIDATES_SQL
    expect(sql.match(/FROM public\.public_ranked_leaderboard/g)).toHaveLength(3)
    // Depth is a rank, not a row count: the view has several rows per rank.
    expect(sql.match(/rank IS NOT NULL AND rank <= \$1::int/g)).toHaveLength(3)
    expect(sql.match(/ORDER BY rank LIMIT \$1::int \* 4\)/g)).toHaveLength(3)
    for (const season of ["'7D'", "'30D'", "'90D'"]) expect(sql).toContain(season)
    expect(sql).not.toMatch(/leaderboard_ranks\b/)
  })

  it('selects only unmirrored traders outside the failure back-off, best rank first', () => {
    const sql = AVATAR_MIRROR_CANDIDATES_SQL
    expect(sql).toContain('t.avatar_url_origin IS NOT NULL')
    expect(sql).toContain('t.avatar_url_mirror IS NULL')
    expect(sql).toContain("t.meta->>'avatar_mirror_failed_at'")
    expect(sql).toContain('make_interval(hours => $2::int)')
    expect(sql).toMatch(/ORDER BY b\.best_rank, t\.id\s*$/)
  })

  it('matches the board by public source name, not only by slug', () => {
    // gate_futures is published as gateio, bybit_copytrade as bybit, ...: the
    // public name is meta.legacy_platform when set. A slug-only join would
    // never mirror those sources.
    const sql = AVATAR_MIRROR_CANDIDATES_SQL
    expect(sql).toContain(
      "COALESCE(NULLIF(pg_catalog.btrim(s.meta->>'legacy_platform'), ''), s.slug) = b.source"
    )
    expect(sql).not.toMatch(/ON s\.slug = b\.source/)
  })
})

describe('runAvatarMirror', () => {
  it('reads candidates in a read-only transaction with a statement timeout', async () => {
    const h = harness([])
    await runAvatarMirror(h.deps)
    expect(h.clientQuery.mock.calls.map((call) => call[0])).toEqual([
      'BEGIN READ ONLY',
      'SET LOCAL statement_timeout = 30000',
      AVATAR_MIRROR_CANDIDATES_SQL,
      'COMMIT',
    ])
    expect(h.clientQuery.mock.calls[2][1]).toEqual([2000, 24])
    expect(h.release).toHaveBeenCalledTimes(1)
  })

  it('mirrors at most one batch per run, best rank first, and paces the downloads', async () => {
    const table = [trader(1, 30), trader(2, 1), trader(3, 2), trader(4, 9)]
    const h = harness(table)
    const result = await runAvatarMirror(h.deps)

    expect(result).toMatchObject({ mirrored: 2, failed: 0, selected: 2, deferred: 2 })
    expect((h.deps.download as jest.Mock).mock.calls.map(([url]) => String(url))).toEqual([
      'https://s1.bycsi.com/app/user/2.png',
      'https://s1.bycsi.com/app/user/3.png',
    ])
    expect(h.deps.sleep).toHaveBeenCalledTimes(1)
    expect(h.deps.sleep).toHaveBeenCalledWith(AVATAR_MIRROR_PACING_MS)
    expect(table.find((row) => row.id === 2)?.avatar_url_mirror).toBe(
      `${MIRROR_BASE}/${avatarMirrorObjectPath('bybit', 't2', 'png')}`
    )
    expect(table.find((row) => row.id === 1)?.avatar_url_mirror).toBeNull()
  })

  it('is idempotent: mirrored traders are never downloaded again', async () => {
    const table = [trader(1, 1), trader(2, 2), trader(3, 3, { avatar_url_mirror: 'existing' })]
    const h = harness(table)

    await runAvatarMirror(h.deps)
    expect(h.deps.download).toHaveBeenCalledTimes(2)
    expect(table[2].avatar_url_mirror).toBe('existing')

    const second = await runAvatarMirror(h.deps)
    expect(second).toMatchObject({ mirrored: 0, failed: 0, selected: 0 })
    expect(h.deps.download).toHaveBeenCalledTimes(2)
    expect(h.deps.upload).toHaveBeenCalledTimes(2)
  })

  it('never downloads default avatars or non-allowlisted hosts', async () => {
    const table = [
      trader(1, 1, { avatar_url_origin: 'https://s1.bycsi.com/deadpool/image-1.png' }),
      trader(2, 2, { avatar_url_origin: 'https://cdn.unknown-exchange.test/2.png' }),
      trader(3, 3, { avatar_url_origin: 'http://s1.bycsi.com/app/user/3.png' }),
    ]
    const h = harness(table)
    const result = await runAvatarMirror(h.deps)

    expect(h.deps.download).not.toHaveBeenCalled()
    expect(h.query).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      mirrored: 0,
      selected: 0,
      skippedDefault: 1,
      skippedHosts: { 'cdn.unknown-exchange.test': 1, 's1.bycsi.com': 1 },
    })
  })

  it('stamps a failed download so the next run does not retry it', async () => {
    const table = [trader(1, 1), trader(2, 2)]
    const download = jest
      .fn<Promise<AvatarDownload>, [URL]>()
      .mockResolvedValueOnce({ ok: false, reason: 'http_404' })
      .mockRejectedValueOnce(new SafeFetchError('blocked', 'host evil.test not allowlisted'))
    const h = harness(table, { download })

    const result = await runAvatarMirror(h.deps)
    expect(result).toMatchObject({ mirrored: 0, failed: 2 })
    expect(h.deps.upload).not.toHaveBeenCalled()
    expect(h.query.mock.calls.map((call) => call[1])).toEqual([
      [1, 'http_404'],
      [2, 'fetch_blocked'],
    ])

    await runAvatarMirror(h.deps)
    expect(download).toHaveBeenCalledTimes(2)
  })

  it('does not stamp the trader when our own Storage fails, and stops after repeated failures', async () => {
    const table = Array.from({ length: 8 }, (_unused, index) => trader(index + 1, index + 1))
    const upload = jest.fn(async () => {
      throw new Error('upload failed: bucket unavailable')
    })
    const h = harness(table, { upload, batchSize: 8 })

    const result = await runAvatarMirror(h.deps)
    expect(result.stoppedBy).toBe('storage_failures')
    expect(result.failed).toBe(AVATAR_MIRROR_MAX_CONSECUTIVE_UPLOAD_FAILURES)
    expect(upload).toHaveBeenCalledTimes(AVATAR_MIRROR_MAX_CONSECUTIVE_UPLOAD_FAILURES)
    expect(h.query).not.toHaveBeenCalled()
    expect(console.error).toHaveBeenCalled()
  })

  it('stops at the run deadline and leaves the rest for the next run', async () => {
    const table = [trader(1, 1), trader(2, 2), trader(3, 3)]
    const h = harness(table, { batchSize: 3 })
    ;(h.deps.download as jest.Mock).mockImplementation(async () => {
      h.advance(AVATAR_MIRROR_DEADLINE_MS)
      return { ok: true, bytes: PNG, mime: 'image/png', extension: 'png' }
    })

    const result = await runAvatarMirror(h.deps)
    expect(result).toMatchObject({ mirrored: 1, stoppedBy: 'deadline', deferred: 2 })
    expect(h.deps.download).toHaveBeenCalledTimes(1)
  })

  it('logs and rethrows a failed candidate read', async () => {
    const h = harness([])
    h.clientQuery.mockImplementation(async (text: string) => {
      if (text === AVATAR_MIRROR_CANDIDATES_SQL) throw new Error('statement timeout')
      return { rows: [] }
    })
    await expect(runAvatarMirror(h.deps)).rejects.toThrow('statement timeout')
    expect(console.error).toHaveBeenCalledWith(
      '[avatar-mirror] board candidate read failed:',
      'statement timeout'
    )
    expect(h.clientQuery).toHaveBeenCalledWith('ROLLBACK')
    expect(h.release).toHaveBeenCalledTimes(1)
  })

  it('logs and rethrows a failed mirror URL write instead of continuing', async () => {
    const table = [trader(1, 1), trader(2, 2)]
    const h = harness(table)
    h.query.mockRejectedValueOnce(new Error('connection terminated'))

    await expect(runAvatarMirror(h.deps)).rejects.toThrow('connection terminated')
    expect(console.error).toHaveBeenCalledWith(
      '[avatar-mirror] mirror URL write for bybit/t1 failed:',
      'connection terminated'
    )
    expect(h.deps.download).toHaveBeenCalledTimes(1)
  })
})

describe('avatarMirrorObjectPath', () => {
  it('is stable per trader and never contains the raw trader id', () => {
    const path = avatarMirrorObjectPath('bybit', '../../etc/passwd', 'png')
    expect(path).toMatch(/^bybit\/[0-9a-f]{40}\.png$/)
    expect(avatarMirrorObjectPath('bybit', '../../etc/passwd', 'png')).toBe(path)
  })

  it('refuses an unexpected source slug', () => {
    expect(() => avatarMirrorObjectPath('../other-bucket', 't1', 'png')).toThrow(
      'unexpected source slug'
    )
  })
})

describe('downloadAvatar', () => {
  let fetchMock: jest.SpiedFunction<typeof fetch>
  beforeEach(() => {
    // Restored by the file-level afterEach(jest.restoreAllMocks).
    fetchMock = jest.spyOn(global, 'fetch')
    mockLookup.mockReset()
    mockLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
  })

  const origin = new URL('https://s1.bycsi.com/app/user/1.png')
  const image = (body: Uint8Array, type = 'image/png', status = 200) =>
    new Response(body, { status, headers: { 'content-type': type } })

  it('returns validated bytes with the type taken from the magic bytes', async () => {
    fetchMock.mockResolvedValueOnce(image(PNG, 'image/jpeg'))
    await expect(downloadAvatar(origin)).resolves.toMatchObject({
      ok: true,
      mime: 'image/png',
      extension: 'png',
    })
    expect(fetchMock.mock.calls[0][1]?.redirect).toBe('manual')
  })

  it('mirrors a PNG served as application/octet-stream, typed from the bytes (#951)', async () => {
    fetchMock.mockResolvedValueOnce(image(PNG, 'application/octet-stream'))
    await expect(downloadAvatar(origin)).resolves.toMatchObject({
      ok: true,
      mime: 'image/png',
      extension: 'png',
    })
  })

  it('rejects a non-image content type without storing anything', async () => {
    fetchMock.mockResolvedValueOnce(image(PNG, 'text/html'))
    await expect(downloadAvatar(origin)).resolves.toEqual({
      ok: false,
      reason: 'not_image_content_type',
    })
  })

  it('rejects bytes that are not a raster image', async () => {
    fetchMock.mockResolvedValueOnce(image(new TextEncoder().encode('<html>blocked</html>')))
    await expect(downloadAvatar(origin)).resolves.toEqual({
      ok: false,
      reason: 'not_a_raster_image',
    })
  })

  it('rejects a non-200 response', async () => {
    fetchMock.mockResolvedValueOnce(image(PNG, 'image/png', 404))
    await expect(downloadAvatar(origin)).resolves.toEqual({ ok: false, reason: 'http_404' })
  })

  it('rejects a body over the cap while streaming', async () => {
    fetchMock.mockResolvedValueOnce(image(new Uint8Array(2 * 1024 * 1024 + 1)))
    await expect(downloadAvatar(origin)).rejects.toMatchObject({ code: 'too_large' })
  })

  it('refuses a redirect to a host that is not allowlisted', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: 'https://evil.test/a.png' } })
    )
    await expect(downloadAvatar(origin)).rejects.toMatchObject({ code: 'blocked' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('refuses a redirect to plain http on an allowlisted host', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: 'http://s1.bycsi.com/a.png' } })
    )
    await expect(downloadAvatar(origin)).rejects.toMatchObject({ code: 'blocked' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('refuses an allowlisted host that resolves to a private address', async () => {
    mockLookup.mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 }])
    await expect(downloadAvatar(origin)).rejects.toMatchObject({ code: 'blocked' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('processAvatarMirror', () => {
  const ENV_KEYS = [
    'AVATAR_MIRROR_ENABLED',
    'AVATAR_MIRROR_BATCH',
    'AVATAR_MIRROR_RANK_DEPTH',
    'NEXT_PUBLIC_SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
  ]
  const saved: Record<string, string | undefined> = {}
  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key]
      delete process.env[key]
    }
  })
  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  })

  it.each([undefined, '0', 'true', ''])(
    'touches nothing when AVATAR_MIRROR_ENABLED is %p',
    async (value) => {
      if (value !== undefined) process.env.AVATAR_MIRROR_ENABLED = value
      await expect(processAvatarMirror({} as Job)).resolves.toEqual({
        mirrored: 0,
        failed: 0,
        skipped: 'disabled',
      })
      expect(mockPoolConnect).not.toHaveBeenCalled()
      expect(mockPoolQuery).not.toHaveBeenCalled()
      expect(mockCreateClient).not.toHaveBeenCalled()
    }
  )

  it('fails before any database read when Storage credentials are missing', async () => {
    process.env.AVATAR_MIRROR_ENABLED = '1'
    await expect(processAvatarMirror({} as Job)).rejects.toThrow(
      'NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set'
    )
    expect(mockPoolConnect).not.toHaveBeenCalled()
  })

  it('caps the configured batch and rank depth', async () => {
    process.env.AVATAR_MIRROR_ENABLED = '1'
    process.env.AVATAR_MIRROR_BATCH = '999999'
    process.env.AVATAR_MIRROR_RANK_DEPTH = '999999'
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proj.supabase.co'
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key'
    mockCreateClient.mockReturnValue({ storage: { from: jest.fn() } })
    const clientQuery = jest.fn(async () => ({ rows: [] }))
    mockPoolConnect.mockResolvedValue({ query: clientQuery, release: jest.fn() })

    await expect(processAvatarMirror({} as Job)).resolves.toMatchObject({ selected: 0 })
    expect(clientQuery).toHaveBeenCalledWith(AVATAR_MIRROR_CANDIDATES_SQL, [5000, 24])
  })

  it('rejects a malformed batch setting', async () => {
    process.env.AVATAR_MIRROR_ENABLED = '1'
    process.env.AVATAR_MIRROR_BATCH = '-5'
    await expect(processAvatarMirror({} as Job)).rejects.toThrow('expected a positive integer')
  })
})
