/** @jest-environment node */
import { validateWorkerDbFencedWriteStatement } from '../db-fenced-write-contract'
import {
  LEADERBOARD_IDENTITY_EVIDENCE_RAW_POINTER_SQL,
  readLeaderboardIdentityEvidenceRawPayload,
} from '../raw'

const input = {
  sourceId: 7,
  timeframe: 7 as const,
  sourceRunId: 'a'.repeat(64),
  expectedPayloadSha256: 'b'.repeat(64),
}

function runner(rows: unknown[]) {
  const query = jest.fn(async () => ({ rows }))
  return {
    query,
    run: async <T>(operation: (transaction: never) => Promise<T>) => operation({ query } as never),
  }
}

describe('readLeaderboardIdentityEvidenceRawPayload (#772)', () => {
  it('locates the object by source, window and source run with a read-only fenced statement', async () => {
    const { query, run } = runner([])

    await expect(readLeaderboardIdentityEvidenceRawPayload(input, run)).rejects.toThrow(
      'no evidence object recorded for this source run'
    )

    expect(query).toHaveBeenCalledWith(LEADERBOARD_IDENTITY_EVIDENCE_RAW_POINTER_SQL, [
      7,
      7,
      'a'.repeat(64),
    ])
    expect(LEADERBOARD_IDENTITY_EVIDENCE_RAW_POINTER_SQL).toContain(
      "job_type = 'tier_a_identity_evidence'"
    )
    expect(LEADERBOARD_IDENTITY_EVIDENCE_RAW_POINTER_SQL).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|FOR UPDATE)\b/
    )
    expect(
      validateWorkerDbFencedWriteStatement(LEADERBOARD_IDENTITY_EVIDENCE_RAW_POINTER_SQL)
    ).toBe(LEADERBOARD_IDENTITY_EVIDENCE_RAW_POINTER_SQL.trim())
  })

  it.each([
    ['a quarantined object', { quarantined: true }],
    ['an object without strict canonical integrity', { meta: { raw_integrity: {} } }],
    ['an invalid id', { id: '0' }],
  ])('refuses %s before downloading anything', async (_label, overrides) => {
    const { run } = runner([
      {
        id: '41',
        storage_path: 'mexc_futures/tier_a_identity_evidence/x.json.gz',
        bytes: 10,
        content_hash: 'b'.repeat(64),
        quarantined: false,
        meta: {
          raw_integrity: { serialization_contract: 'arena.strict-canonical-json@1' },
        },
        ...overrides,
      },
    ])

    await expect(readLeaderboardIdentityEvidenceRawPayload(input, run)).rejects.toThrow(
      'pointer row is not a readable strict-canonical evidence object'
    )
  })

  it.each([
    ['source id', { sourceId: 0 }],
    ['window', { timeframe: 14 }],
    ['source run', { sourceRunId: 'xyz' }],
    ['payload hash', { expectedPayloadSha256: 'B'.repeat(64) }],
  ])('rejects an invalid %s without querying', async (_label, overrides) => {
    const { query, run } = runner([])

    await expect(
      readLeaderboardIdentityEvidenceRawPayload({ ...input, ...overrides } as never, run)
    ).rejects.toThrow('invalid read request')
    expect(query).not.toHaveBeenCalled()
  })

  it('requires a claimed transaction runner', async () => {
    await expect(
      readLeaderboardIdentityEvidenceRawPayload(input, undefined as never)
    ).rejects.toThrow('requires a claimed transaction runner')
  })
})
