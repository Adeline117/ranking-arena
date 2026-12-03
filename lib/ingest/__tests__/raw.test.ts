import { createHash } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'

const mockUpload = jest.fn()
const mockDownload = jest.fn()
const mockRemove = jest.fn()
const mockQuery = jest.fn()
const mockClientQuery = jest.fn()
const mockClientRelease = jest.fn()

jest.mock('@supabase/supabase-js', () => ({
  createClient: jest.fn(() => ({
    storage: {
      from: jest.fn(() => ({ upload: mockUpload, download: mockDownload, remove: mockRemove })),
    },
  })),
}))

jest.mock('@/lib/ingest/db', () => ({
  getIngestPool: jest.fn(() => ({ query: mockQuery })),
  ingestClientConnect: jest.fn(async () => ({
    query: mockClientQuery,
    release: mockClientRelease,
  })),
}))

import {
  type IngestTransactionRunner,
  RAW_JSON_STRINGIFY_CONTRACT,
  LeaderboardTrustRawReadError,
  cleanupRawObjects,
  readAttemptBoundLeaderboardTrustRawPayload,
  readLeaderboardIdentityEvidenceRawPayload,
  readRawObject,
  writeRawObject,
} from '@/lib/ingest/raw'
import type { IngestQueryExecutor } from '@/lib/ingest/db'
import { STRICT_CANONICAL_JSON_CONTRACT } from '@/lib/ingest/strict-canonical-json'

const input = {
  sourceId: 7,
  sourceSlug: 'test_source',
  jobType: 'tier_b',
  traderId: 11,
  timeframe: 30,
  payload: { roi: 12.5 },
}

describe('writeRawObject storage retries', () => {
  beforeAll(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key'
  })

  beforeEach(() => {
    jest.useFakeTimers()
    jest.clearAllMocks()
    mockQuery.mockResolvedValue({ rows: [{ id: 42 }] })
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('retries a transient Storage timeout before publishing the pointer row', async () => {
    mockUpload
      .mockResolvedValueOnce({
        error: { message: 'The connection to the database timed out', statusCode: '500' },
      })
      .mockResolvedValueOnce({ error: null })

    const result = writeRawObject(input)
    await jest.advanceTimersByTimeAsync(750)

    await expect(result).resolves.toEqual({
      id: 42,
      storagePath: expect.stringMatching(/\.json\.gz$/),
      contentHash: 'f2d0bb204039f952e467902406c9f5d82f6a1567c329df3be83af227a4fb76f0',
    })
    expect(mockUpload).toHaveBeenCalledTimes(2)
    expect(mockQuery).toHaveBeenCalledTimes(1)
  })

  it('uploads before invoking one caller transaction and uses only its executor', async () => {
    const events: string[] = []
    mockUpload.mockImplementationOnce(async () => {
      events.push('upload')
      return { error: null }
    })
    const executorQuery = jest.fn(async () => {
      events.push('pointer')
      return { rows: [{ id: 84 }] }
    })
    const transaction = { query: executorQuery } as unknown as IngestQueryExecutor
    const runTransaction = jest.fn(
      async <T>(operation: (executor: IngestQueryExecutor) => Promise<T>): Promise<T> => {
        events.push('runner')
        return operation(transaction)
      }
    ) as IngestTransactionRunner

    await expect(writeRawObject(input, runTransaction)).resolves.toEqual({
      id: 84,
      storagePath: expect.stringMatching(/\.json\.gz$/),
      contentHash: 'f2d0bb204039f952e467902406c9f5d82f6a1567c329df3be83af227a4fb76f0',
    })

    expect(events).toEqual(['upload', 'runner', 'pointer'])
    expect(runTransaction).toHaveBeenCalledTimes(1)
    expect(executorQuery).toHaveBeenCalledTimes(1)
    expect(mockQuery).not.toHaveBeenCalled()
  })

  it('rejects every Tier-A raw job type without a claimed runner before Storage I/O', async () => {
    const unsafeWriteRawObject = writeRawObject as unknown as (value: unknown) => Promise<unknown>

    for (const jobType of ['tier_a', 'tier_a_manifest', 'tier_a_failure']) {
      await expect(unsafeWriteRawObject({ ...input, jobType })).rejects.toThrow(
        'requires a claimed transaction runner'
      )
    }

    expect(mockUpload).not.toHaveBeenCalled()
    expect(mockQuery).not.toHaveBeenCalled()
  })

  it.each(['tier_b', 'tier_b_series', 'tier_c', 'tier_d', 'bots', 'history:trades'] as const)(
    'keeps direct RAW compatibility for %s',
    async (jobType) => {
      mockUpload.mockResolvedValueOnce({ error: null })

      await expect(writeRawObject({ ...input, jobType })).resolves.toEqual(
        expect.objectContaining({ id: 42 })
      )

      expect(mockQuery).toHaveBeenCalledTimes(1)
    }
  )

  it('does not repeat or fall back when the caller transaction rejects after pointer SQL', async () => {
    mockUpload.mockResolvedValueOnce({ error: null })
    const executorQuery = jest.fn(async () => ({ rows: [{ id: 84 }] }))
    const transaction = { query: executorQuery } as unknown as IngestQueryExecutor
    const failure = new Error('caller transaction failed')
    let operationCalls = 0
    const runTransaction: IngestTransactionRunner = async (operation) => {
      operationCalls += 1
      await operation(transaction)
      throw failure
    }

    await expect(writeRawObject(input, runTransaction)).rejects.toBe(failure)

    expect(operationCalls).toBe(1)
    expect(executorQuery).toHaveBeenCalledTimes(1)
    expect(mockQuery).not.toHaveBeenCalled()
  })

  it('treats an already-exists response after a timeout as an idempotent success', async () => {
    mockUpload
      .mockResolvedValueOnce({ error: { message: 'Gateway timeout', statusCode: 504 } })
      .mockResolvedValueOnce({ error: { message: 'The resource already exists', statusCode: 409 } })

    const result = writeRawObject(input)
    await jest.advanceTimersByTimeAsync(750)

    await expect(result).resolves.toEqual({
      id: 42,
      storagePath: expect.stringMatching(/\.json\.gz$/),
      contentHash: 'f2d0bb204039f952e467902406c9f5d82f6a1567c329df3be83af227a4fb76f0',
    })
    expect(mockUpload).toHaveBeenCalledTimes(2)
    expect(mockQuery).toHaveBeenCalledTimes(1)
  })

  it('fails immediately for a permanent Storage rejection', async () => {
    const runTransaction = jest.fn() as unknown as IngestTransactionRunner
    mockUpload.mockResolvedValueOnce({
      error: { message: 'Invalid bucket', statusCode: 400 },
    })

    await expect(writeRawObject(input, runTransaction)).rejects.toThrow('Invalid bucket')
    expect(mockUpload).toHaveBeenCalledTimes(1)
    expect(runTransaction).not.toHaveBeenCalled()
    expect(mockQuery).not.toHaveBeenCalled()
  })

  it('publishes a full SHA-256 checksum and computed integrity metadata', async () => {
    mockUpload.mockResolvedValueOnce({ error: null })
    const expectedJson = '{"roi":12.5}'
    const expectedHash = 'f2d0bb204039f952e467902406c9f5d82f6a1567c329df3be83af227a4fb76f0'

    await expect(
      writeRawObject({
        ...input,
        meta: {
          surface: 'board',
          pageCount: 2,
          raw_integrity: { version: 999, compressed_bytes: -1 },
        },
      })
    ).resolves.toEqual({
      id: 42,
      storagePath: expect.stringMatching(new RegExp(`_${expectedHash}\\.json\\.gz$`)),
      contentHash: expectedHash,
    })

    const [storagePath, compressedPayload, uploadOptions] = mockUpload.mock.calls[0]
    expect(storagePath).toMatch(new RegExp(`_${expectedHash}\\.json\\.gz$`))
    expect(uploadOptions).toEqual({ contentType: 'application/gzip', upsert: false })
    expect(gunzipSync(compressedPayload).toString('utf8')).toBe(expectedJson)

    const queryArgs = mockQuery.mock.calls[0][1]
    expect(queryArgs[4]).toBe(storagePath)
    expect(queryArgs[5]).toBe(compressedPayload.byteLength)
    expect(queryArgs[6]).toBe(expectedHash)
    expect(JSON.parse(queryArgs[7])).toEqual({
      surface: 'board',
      pageCount: 2,
      raw_integrity: {
        version: 1,
        content_type: 'application/json',
        encoding: 'utf-8',
        compression: 'gzip',
        hash_algorithm: 'sha256',
        hash_scope: 'json_utf8',
        serialization_contract: RAW_JSON_STRINGIFY_CONTRACT,
        compressed_bytes: compressedPayload.byteLength,
        uncompressed_bytes: Buffer.byteLength(expectedJson, 'utf8'),
      },
    })
  })

  it('hashes and uploads the exact strict canonical UTF-8 bytes', async () => {
    mockUpload.mockResolvedValueOnce({ error: null })
    const payload = { a: 1, Z: 2 }
    const expectedJson = '{"Z":2,"a":1}'
    const expectedHash = fullHash(Buffer.from(expectedJson, 'utf8'))

    await expect(
      writeRawObject({
        ...input,
        payload,
        serialization: STRICT_CANONICAL_JSON_CONTRACT,
      })
    ).resolves.toEqual({
      id: 42,
      storagePath: expect.stringMatching(new RegExp(`_${expectedHash}\\.json\\.gz$`)),
      contentHash: expectedHash,
    })

    const [, compressedPayload] = mockUpload.mock.calls[0]
    expect(gunzipSync(compressedPayload).toString('utf8')).toBe(expectedJson)
    const queryMeta = JSON.parse(mockQuery.mock.calls[0][1][7])
    expect(queryMeta.raw_integrity.serialization_contract).toBe(STRICT_CANONICAL_JSON_CONTRACT)
  })

  it.each([
    ['undefined', { value: undefined }],
    ['negative zero', { value: -0 }],
    ['date', { value: new Date(0) }],
  ])('rejects strict canonical %s before Storage or DB writes', async (_label, payload) => {
    await expect(
      writeRawObject({
        ...input,
        payload,
        serialization: STRICT_CANONICAL_JSON_CONTRACT,
      })
    ).rejects.toThrow('strict canonical JSON rejects')

    expect(mockUpload).not.toHaveBeenCalled()
    expect(mockQuery).not.toHaveBeenCalled()
  })

  it.each([
    ['unknown', 'arena.unknown-json@1'],
    ['null', null],
  ])('rejects %s runtime serialization contract before Storage', async (_label, contract) => {
    await expect(
      writeRawObject({
        ...input,
        serialization: contract as never,
      })
    ).rejects.toThrow('unsupported RAW serialization contract')
    expect(mockUpload).not.toHaveBeenCalled()
  })
})

function asDownloadBody(payload: Buffer) {
  return {
    arrayBuffer: async () =>
      payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength),
  }
}

function fullHash(payload: Buffer): string {
  return createHash('sha256').update(payload).digest('hex')
}

function integrityMetadata(jsonBytes: Buffer, gz: Buffer, overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    content_type: 'application/json',
    encoding: 'utf-8',
    compression: 'gzip',
    hash_algorithm: 'sha256',
    hash_scope: 'json_utf8',
    compressed_bytes: gz.byteLength,
    uncompressed_bytes: jsonBytes.byteLength,
    ...overrides,
  }
}

function mockRawPointer({
  json = '{"roi":12.5}',
  contentHash,
  bytes,
  meta = {},
  compressed,
}: {
  json?: string
  contentHash?: string
  bytes?: number
  meta?: unknown
  compressed?: Buffer
} = {}) {
  const jsonBytes = Buffer.from(json, 'utf8')
  const gz = compressed ?? gzipSync(jsonBytes)
  mockQuery.mockResolvedValueOnce({
    rows: [
      {
        storage_path: 'test_source/tier_b/raw.json.gz',
        bytes: bytes ?? gz.byteLength,
        content_hash: contentHash ?? fullHash(jsonBytes),
        meta,
      },
    ],
  })
  mockDownload.mockResolvedValueOnce({ data: asDownloadBody(gz), error: null })
  return { gz, jsonBytes }
}

describe('readRawObject integrity verification', () => {
  beforeAll(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key'
  })

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('accepts a fully verified 64-character SHA-256 payload', async () => {
    const json = '{"roi":12.5}'
    const jsonBytes = Buffer.from(json, 'utf8')
    const gz = gzipSync(jsonBytes)
    mockRawPointer({
      json,
      compressed: gz,
      meta: {
        surface: 'board',
        raw_integrity: integrityMetadata(jsonBytes, gz),
      },
    })

    await expect(readRawObject(42)).resolves.toEqual({ roi: 12.5 })
  })

  it('accepts exact strict canonical bytes and rejects reordered equivalents', async () => {
    const canonicalJson = '{"Z":2,"a":1}'
    const canonicalBytes = Buffer.from(canonicalJson, 'utf8')
    const canonicalGz = gzipSync(canonicalBytes)
    mockRawPointer({
      json: canonicalJson,
      compressed: canonicalGz,
      meta: {
        raw_integrity: integrityMetadata(canonicalBytes, canonicalGz, {
          serialization_contract: STRICT_CANONICAL_JSON_CONTRACT,
        }),
      },
    })
    await expect(readRawObject(42)).resolves.toEqual({ Z: 2, a: 1 })

    const reorderedJson = '{"a":1,"Z":2}'
    const reorderedBytes = Buffer.from(reorderedJson, 'utf8')
    const reorderedGz = gzipSync(reorderedBytes)
    mockRawPointer({
      json: reorderedJson,
      compressed: reorderedGz,
      meta: {
        raw_integrity: integrityMetadata(reorderedBytes, reorderedGz, {
          serialization_contract: STRICT_CANONICAL_JSON_CONTRACT,
        }),
      },
    })
    await expect(readRawObject(42)).rejects.toThrow('strict canonical serialization mismatch')
  })

  it('rejects an unknown stored serialization contract', async () => {
    const json = '{"roi":12.5}'
    const jsonBytes = Buffer.from(json, 'utf8')
    const gz = gzipSync(jsonBytes)
    mockRawPointer({
      json,
      compressed: gz,
      meta: {
        raw_integrity: integrityMetadata(jsonBytes, gz, {
          serialization_contract: 'arena.unknown-json@1',
        }),
      },
    })

    await expect(readRawObject(42)).rejects.toThrow('raw_integrity.serialization_contract mismatch')
  })

  it('accepts the historical 32-character SHA-256 prefix', async () => {
    const jsonBytes = Buffer.from('{"roi":12.5}', 'utf8')
    mockRawPointer({ contentHash: fullHash(jsonBytes).slice(0, 32) })

    await expect(readRawObject(42)).resolves.toEqual({ roi: 12.5 })
  })

  it('rejects a compressed byte-count mismatch before decompression', async () => {
    const { gz } = mockRawPointer({ bytes: 1 })

    await expect(readRawObject(42)).rejects.toThrow(
      `compressed byte count mismatch (expected 1, received ${gz.byteLength})`
    )
  })

  it('rejects a non-gzip object even when its stored size matches', async () => {
    mockRawPointer({ compressed: Buffer.from('not gzip') })

    await expect(readRawObject(42)).rejects.toThrow('invalid gzip header')
  })

  it('rejects a corrupted gzip trailer', async () => {
    const gz = gzipSync(Buffer.from('{"roi":12.5}', 'utf8'))
    gz[gz.length - 1] ^= 0xff
    mockRawPointer({ compressed: gz })

    await expect(readRawObject(42)).rejects.toThrow('gzip payload or trailer is corrupt')
  })

  it('rejects integrity metadata with a wrong uncompressed size', async () => {
    const json = '{"roi":12.5}'
    const jsonBytes = Buffer.from(json, 'utf8')
    const gz = gzipSync(jsonBytes)
    mockRawPointer({
      json,
      compressed: gz,
      meta: {
        raw_integrity: integrityMetadata(jsonBytes, gz, { uncompressed_bytes: 99 }),
      },
    })

    await expect(readRawObject(42)).rejects.toThrow('raw_integrity.uncompressed_bytes mismatch')
  })

  it.each([
    ['full SHA-256', '0'.repeat(64)],
    ['legacy SHA-256 prefix', '0'.repeat(32)],
  ])('rejects a mismatched %s', async (_label, contentHash) => {
    mockRawPointer({ contentHash })

    await expect(readRawObject(42)).rejects.toThrow('SHA-256 checksum mismatch')
  })

  it.each(['abc', 'A'.repeat(64), '0'.repeat(48), 'g'.repeat(64)])(
    'rejects malformed stored checksum %s',
    async (contentHash) => {
      mockRawPointer({ contentHash })

      await expect(readRawObject(42)).rejects.toThrow('stored SHA-256 format is invalid')
    }
  )

  it('does not parse JSON until every integrity check passes', async () => {
    const json = 'not-json'
    const jsonBytes = Buffer.from(json, 'utf8')
    mockRawPointer({ json, contentHash: fullHash(jsonBytes) })

    await expect(readRawObject(42)).rejects.toThrow('payload is not valid JSON')
  })

  it('rejects non-UTF-8 bytes after their checksum is verified', async () => {
    const invalidUtf8 = Buffer.from([0xff, 0xfe, 0xfd])
    mockRawPointer({
      compressed: gzipSync(invalidUtf8),
      contentHash: fullHash(invalidUtf8),
    })

    await expect(readRawObject(42)).rejects.toThrow('payload is not valid UTF-8')
  })
})

describe('cleanupRawObjects fail-closed garbage collection', () => {
  function useRawGcQueryPlan({
    acquired = true,
    pending = [],
    afterRetire = [],
    retireError,
    acknowledgementError,
    unlockError,
  }: {
    acquired?: boolean
    pending?: string[]
    afterRetire?: string[]
    retireError?: Error
    acknowledgementError?: Error
    unlockError?: Error
  } = {}) {
    let queueReads = 0
    mockClientQuery.mockImplementation(async (sqlInput: unknown) => {
      const sql = String(sqlInput)
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ acquired }] }
      if (sql.includes("to_regclass('arena.metric_trust_runs')"))
        return { rows: [{ present: true }] }
      if (sql.includes('pg_advisory_unlock')) {
        if (unlockError) throw unlockError
        return { rows: [{ unlocked: true }] }
      }
      if (sql.includes('SELECT storage_path')) {
        const paths = queueReads++ === 0 ? pending : afterRetire
        return { rows: paths.map((storage_path) => ({ storage_path })) }
      }
      if (sql.includes('WITH candidates AS MATERIALIZED')) {
        if (retireError) throw retireError
        return { rows: [], rowCount: afterRetire.length }
      }
      if (sql.includes('UPDATE arena.raw_object_gc_queue')) {
        return { rows: [], rowCount: pending.length }
      }
      if (sql.includes('DELETE FROM arena.raw_object_gc_queue')) {
        if (acknowledgementError) throw acknowledgementError
        return { rows: [], rowCount: pending.length || afterRetire.length }
      }
      throw new Error(`Unexpected RAW GC SQL: ${sql}`)
    })
  }

  function rawGcQueryIndex(fragment: string): number {
    return mockClientQuery.mock.calls.findIndex(([sql]) => String(sql).includes(fragment))
  }

  beforeAll(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key'
  })

  beforeEach(() => {
    jest.clearAllMocks()
    mockClientQuery.mockReset()
    mockClientRelease.mockReset()
    mockRemove.mockReset()
    useRawGcQueryPlan()
  })

  it('atomically queues and deletes DB evidence before removing its Storage object', async () => {
    useRawGcQueryPlan({ afterRetire: ['raw/older.json.gz', 'raw/newer.json.gz'] })
    mockRemove.mockResolvedValueOnce({ error: null })

    await expect(cleanupRawObjects(30)).resolves.toBe(2)

    const retireIndex = rawGcQueryIndex('WITH candidates AS MATERIALIZED')
    const retireSql = String(mockClientQuery.mock.calls[retireIndex][0])
    expect(retireSql).toContain('INSERT INTO arena.raw_object_gc_queue')
    expect(retireSql).toContain('DELETE FROM arena.raw_objects AS raw')
    expect(retireSql).toContain('FOR UPDATE OF raw_candidate SKIP LOCKED')
    expect(retireSql).toContain('ORDER BY raw_candidate.fetched_at, raw_candidate.id')
    // Metric-trust evidence pins its RAW objects (no cascade loss after 30 days).
    expect(retireSql).toContain('FROM arena.metric_trust_runs AS run')
    expect(retireSql).toContain('FROM arena.metric_trust_artifacts AS artifact')
    expect(retireSql).toContain('LIMIT 500')
    expect(mockClientQuery.mock.calls[retireIndex][1]).toEqual([30])
    expect(mockClientQuery.mock.invocationCallOrder[retireIndex]).toBeLessThan(
      mockRemove.mock.invocationCallOrder[0]
    )
    expect(mockRemove).toHaveBeenCalledWith(['raw/older.json.gz', 'raw/newer.json.gz'])
    expect(rawGcQueryIndex('DELETE FROM arena.raw_object_gc_queue')).toBeGreaterThan(retireIndex)
    expect(rawGcQueryIndex('pg_advisory_unlock')).toBeGreaterThan(retireIndex)
    expect(mockClientRelease).toHaveBeenCalledTimes(1)
  })

  it('drains a prior durable queue before retiring more DB evidence', async () => {
    useRawGcQueryPlan({ pending: ['raw/retry.json.gz'] })
    mockRemove.mockResolvedValueOnce({ error: null })

    await expect(cleanupRawObjects()).resolves.toBe(1)

    expect(mockClientQuery).toHaveBeenCalledTimes(4)
    expect(rawGcQueryIndex('SELECT storage_path')).toBeGreaterThanOrEqual(0)
    expect(rawGcQueryIndex('DELETE FROM arena.raw_object_gc_queue')).toBeGreaterThanOrEqual(0)
    expect(
      mockClientQuery.mock.calls.some(([sql]) =>
        String(sql).includes('DELETE FROM arena.raw_objects')
      )
    ).toBe(false)
    expect(mockClientRelease).toHaveBeenCalledTimes(1)
  })

  it('does not touch Storage when durable queueing or DB deletion fails', async () => {
    useRawGcQueryPlan({ retireError: new Error('database transaction failed') })

    await expect(cleanupRawObjects()).rejects.toThrow('database transaction failed')
    expect(mockRemove).not.toHaveBeenCalled()
    expect(rawGcQueryIndex('pg_advisory_unlock')).toBeGreaterThanOrEqual(0)
    expect(mockClientRelease).toHaveBeenCalledTimes(1)
  })

  it('retains and annotates the durable queue when Storage deletion fails', async () => {
    useRawGcQueryPlan({ pending: ['raw/retry.json.gz'] })
    mockRemove.mockResolvedValueOnce({ error: { message: 'Storage unavailable' } })

    await expect(cleanupRawObjects()).rejects.toThrow(
      'RAW cleanup remove failed; durable queue retained: Storage unavailable'
    )

    const updateIndex = rawGcQueryIndex('attempts = attempts + 1')
    expect(updateIndex).toBeGreaterThanOrEqual(0)
    expect(mockClientQuery.mock.calls[updateIndex][1]).toEqual([
      ['raw/retry.json.gz'],
      'Storage unavailable',
    ])
    expect(
      mockClientQuery.mock.calls.some(([sql]) =>
        String(sql).includes('DELETE FROM arena.raw_object_gc_queue')
      )
    ).toBe(false)
    expect(mockClientRelease).toHaveBeenCalledTimes(1)
  })

  it.each([[''], ['   '], [undefined]])(
    'records a non-blank last_error when Storage returns message %p',
    async (storageMessage) => {
      useRawGcQueryPlan({ pending: ['raw/retry.json.gz'] })
      mockRemove.mockResolvedValueOnce({ error: { message: storageMessage } })

      await expect(cleanupRawObjects()).rejects.toThrow(
        'RAW cleanup remove failed; durable queue retained: unknown Storage error'
      )

      const updateIndex = rawGcQueryIndex('attempts = attempts + 1')
      expect(updateIndex).toBeGreaterThanOrEqual(0)
      const lastError = mockClientQuery.mock.calls[updateIndex][1][1] as string
      expect(lastError.trim()).not.toBe('')
      expect(lastError).toBe('unknown Storage error')
    }
  )

  it('keeps the durable queue when Storage succeeds but acknowledgement fails', async () => {
    useRawGcQueryPlan({
      pending: ['raw/retry.json.gz'],
      acknowledgementError: new Error('acknowledgement failed'),
    })
    mockRemove.mockResolvedValueOnce({ error: null })

    await expect(cleanupRawObjects()).rejects.toThrow('acknowledgement failed')
    expect(mockRemove).toHaveBeenCalledTimes(1)
    expect(mockClientRelease).toHaveBeenCalledTimes(1)
  })

  it('returns zero without calling Storage when there is no pending or expired RAW', async () => {
    await expect(cleanupRawObjects()).resolves.toBe(0)
    expect(mockRemove).not.toHaveBeenCalled()
    expect(mockClientRelease).toHaveBeenCalledTimes(1)
  })

  it('does not claim or remove outbox work while another node holds the GC lock', async () => {
    useRawGcQueryPlan({ acquired: false })

    await expect(cleanupRawObjects()).resolves.toBe(0)

    expect(mockClientQuery).toHaveBeenCalledTimes(1)
    expect(String(mockClientQuery.mock.calls[0][0])).toContain('pg_try_advisory_lock')
    expect(mockRemove).not.toHaveBeenCalled()
    expect(mockClientRelease).toHaveBeenCalledTimes(1)
  })

  it('destroys a pooled session when explicit advisory unlock fails', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    useRawGcQueryPlan({
      pending: ['raw/retry.json.gz'],
      unlockError: new Error('unlock query cancelled'),
    })
    mockRemove.mockResolvedValueOnce({ error: null })

    try {
      await expect(cleanupRawObjects()).resolves.toBe(1)
    } finally {
      errorSpy.mockRestore()
    }

    expect(mockClientRelease).toHaveBeenCalledWith(true)
  })
})

describe('readAttemptBoundLeaderboardTrustRawPayload', () => {
  const payload = [{ fetchedAt: '2026-11-27T00:00:00.000Z', pageIndex: 1, payload: { a: 1 } }]
  const json = JSON.stringify(payload)
  const jsonBytes = Buffer.from(json, 'utf8')
  const gz = gzipSync(jsonBytes)
  const contentHash = fullHash(jsonBytes)
  const sourceRunId = 'e'.repeat(64)
  const storagePath = `bybit_mt5/tier_a_trust/${sourceRunId}/source_payload_${contentHash}.json.gz`
  const request = {
    rawObjectId: 501,
    role: 'source_payload' as const,
    expectedSourceId: 7,
    expectedTimeframe: 7 as const,
    expectedSourceRunId: sourceRunId,
    expectedContentHash: contentHash,
    expectedStoragePath: storagePath,
  }

  function pointer(overrides: Record<string, unknown> = {}) {
    return {
      id: 501,
      source_id: 7,
      job_type: 'tier_a',
      trader_id: null,
      timeframe: 7,
      fetched_at: '2026-11-27 00:00:00+00',
      storage_path: storagePath,
      bytes: gz.byteLength,
      content_hash: contentHash,
      quarantined: false,
      meta: {
        raw_integrity: integrityMetadata(jsonBytes, gz, {
          serialization_contract: STRICT_CANONICAL_JSON_CONTRACT,
        }),
      },
      source_run_id: sourceRunId,
      trust_artifact_role: 'source_payload',
      ...overrides,
    }
  }

  function runner(rows: unknown[]) {
    const executorQuery = jest.fn(async () => ({ rows }))
    const transaction = { query: executorQuery } as unknown as IngestQueryExecutor
    const runTransaction = jest.fn(
      async <T>(operation: (executor: IngestQueryExecutor) => Promise<T>): Promise<T> =>
        operation(transaction)
    ) as IngestTransactionRunner
    return { runTransaction, executorQuery }
  }

  beforeAll(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key'
  })

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('reads the exact bound trust artifact through the caller runner only', async () => {
    const { runTransaction, executorQuery } = runner([pointer()])
    mockDownload.mockResolvedValueOnce({ data: asDownloadBody(gz), error: null })

    await expect(
      readAttemptBoundLeaderboardTrustRawPayload(request, runTransaction)
    ).resolves.toEqual(payload)
    expect(runTransaction).toHaveBeenCalledTimes(1)
    expect(executorQuery).toHaveBeenCalledTimes(1)
    expect(String((executorQuery.mock.calls[0] as unknown[])[0])).not.toMatch(
      /FOR UPDATE|INSERT|UPDATE /
    )
    expect(mockQuery).not.toHaveBeenCalled()
  })

  it('reports a pointer hash that differs from the outcome as hash_mismatch before download', async () => {
    const { runTransaction } = runner([pointer({ content_hash: 'f'.repeat(64) })])

    await expect(
      readAttemptBoundLeaderboardTrustRawPayload(request, runTransaction)
    ).rejects.toMatchObject({ failure: 'hash_mismatch' })
    expect(mockDownload).not.toHaveBeenCalled()
  })

  it('reports stored bytes that differ from the recorded hash as hash_mismatch', async () => {
    const tamperedBytes = Buffer.from(json.replace('"a":1', '"a":2'), 'utf8')
    const tampered = gzipSync(tamperedBytes)
    const { runTransaction } = runner([
      pointer({
        bytes: tampered.byteLength,
        meta: {
          raw_integrity: integrityMetadata(tamperedBytes, tampered, {
            serialization_contract: STRICT_CANONICAL_JSON_CONTRACT,
          }),
        },
      }),
    ])
    mockDownload.mockResolvedValueOnce({ data: asDownloadBody(tampered), error: null })

    const failure = readAttemptBoundLeaderboardTrustRawPayload(request, runTransaction)
    await expect(failure).rejects.toBeInstanceOf(LeaderboardTrustRawReadError)
    await expect(failure).rejects.toMatchObject({ failure: 'hash_mismatch' })
  })

  it.each([
    ['a missing pointer', []],
    ['a foreign role', [pointer({ trust_artifact_role: 'population_manifest' })]],
    ['a foreign source run', [pointer({ source_run_id: 'a'.repeat(64) })]],
    ['a quarantined pointer', [pointer({ quarantined: true })]],
    ['a different path', [pointer({ storage_path: 'other.json.gz' })]],
    [
      'a non-canonical serialization',
      [pointer({ meta: { raw_integrity: integrityMetadata(jsonBytes, gz) } })],
    ],
  ])('rejects %s as unreadable', async (_label, rows) => {
    const { runTransaction } = runner(rows)

    await expect(
      readAttemptBoundLeaderboardTrustRawPayload(request, runTransaction)
    ).rejects.toMatchObject({ failure: 'unreadable' })
    expect(mockDownload).not.toHaveBeenCalled()
  })

  it('reports a failed download as unreadable', async () => {
    const { runTransaction } = runner([pointer()])
    mockDownload.mockResolvedValueOnce({ data: null, error: { message: 'gone' } })

    await expect(
      readAttemptBoundLeaderboardTrustRawPayload(request, runTransaction)
    ).rejects.toMatchObject({ failure: 'unreadable' })
  })
})

describe('readLeaderboardIdentityEvidenceRawPayload bound hash (#772)', () => {
  const roster = { code: 0, data: { traders: [{ uid: '82064252' }] }, success: true }
  const jsonBytes = Buffer.from(JSON.stringify(roster), 'utf8')
  const gz = gzipSync(jsonBytes)
  const boundSha256 = fullHash(jsonBytes)
  const request = {
    sourceId: 7,
    timeframe: 7 as const,
    sourceRunId: 'e'.repeat(64),
    expectedPayloadSha256: boundSha256,
  }

  function runner() {
    const executorQuery = jest.fn(async () => ({
      rows: [
        {
          id: '901',
          storage_path: `mexc_futures/tier_a_identity_evidence/2026/12/03/1_${boundSha256}.json.gz`,
          bytes: gz.byteLength,
          content_hash: boundSha256,
          quarantined: false,
          meta: {
            raw_integrity: integrityMetadata(jsonBytes, gz, {
              serialization_contract: STRICT_CANONICAL_JSON_CONTRACT,
            }),
          },
        },
      ],
    }))
    const transaction = { query: executorQuery } as unknown as IngestQueryExecutor
    return (async <T>(operation: (executor: IngestQueryExecutor) => Promise<T>): Promise<T> =>
      operation(transaction)) as IngestTransactionRunner
  }

  beforeAll(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key'
  })

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('returns the stored response when its bytes hash to the value the manifest bound', async () => {
    mockDownload.mockResolvedValueOnce({ data: asDownloadBody(gz), error: null })

    await expect(readLeaderboardIdentityEvidenceRawPayload(request, runner())).resolves.toEqual(
      roster
    )
  })

  it('refuses an intact object whose bytes are not the response the manifest bound', async () => {
    // The object passes its own checksum; only the manifest hash differs
    // (another roster stored under the same source run).
    mockDownload.mockResolvedValueOnce({ data: asDownloadBody(gz), error: null })

    await expect(
      readLeaderboardIdentityEvidenceRawPayload(
        { ...request, expectedPayloadSha256: 'f'.repeat(64) },
        runner()
      )
    ).rejects.toThrow('stored bytes differ from the response the manifest bound')
  })
})
