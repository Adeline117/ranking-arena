import { encodeColumnarScoreBundle } from '../columnar-score-bundle'
import type { RankPublicationSqlExecutor } from '../pg-rpc-client'
import {
  pgTextArrayLiteral,
  planPublicationBundleSegments,
  readSegmentedPublicationBundle,
  SOURCE_PUBLICATION_SEGMENT_PLAN_RPC,
  SOURCE_PUBLICATION_SEGMENT_RPC,
} from '../read-segmented-publication-bundle'

describe('planPublicationBundleSegments', () => {
  const limit1000 = () => 1000

  it('batches whole platforms in plan order up to the row budget', () => {
    const segments = planPublicationBundleSegments(
      [
        { platform: 'a', boardCounts: [400, 300] },
        { platform: 'b', boardCounts: [900] },
        { platform: 'c', boardCounts: [] },
        { platform: 'd', boardCounts: [5000] },
        { platform: 'e', boardCounts: [10] },
      ],
      limit1000,
      2000
    )
    expect(segments).toEqual([
      // a (700) + b (900) + c (0) fit; d counts min(5000, 1000) = 1000 and does not.
      {
        platforms: ['a', 'b', 'c'],
        rankAfter: null,
        rankUpto: null,
        perPlatformLimit: 1000,
        expectedRows: 1600,
      },
      {
        platforms: ['d', 'e'],
        rankAfter: null,
        rankUpto: null,
        perPlatformLimit: 1000,
        expectedRows: 1010,
      },
    ])
  })

  it('reads a platform above the budget in ascending rank windows, the last open-ended', () => {
    const segments = planPublicationBundleSegments(
      [
        { platform: 'small', boardCounts: [100] },
        { platform: 'big', boardCounts: [32000, 500] },
        { platform: 'tail', boardCounts: [50] },
      ],
      () => 7000,
      3000
    )
    expect(segments.map((s) => [s.platforms.join(','), s.rankAfter, s.rankUpto])).toEqual([
      ['small', null, null],
      ['big', null, 1500],
      ['big', 1500, 3000],
      ['big', 3000, 4500],
      ['big', 4500, 6000],
      ['big', 6000, null],
      ['tail', null, null],
    ])
    expect(segments.every((segment) => segment.expectedRows <= 3000)).toBe(true)
  })

  it('starts a new call when the rank limit changes, so one call has one limit', () => {
    const segments = planPublicationBundleSegments(
      [
        { platform: 'a', boardCounts: [10] },
        { platform: 'b', boardCounts: [10] },
        { platform: 'c', boardCounts: [10] },
      ],
      (platform) => (platform === 'b' ? 3000 : 1000),
      3000
    )
    expect(segments.map((s) => [s.platforms, s.perPlatformLimit])).toEqual([
      [['a'], 1000],
      [['b'], 3000],
      [['c'], 1000],
    ])
  })

  it('refuses an invalid limit or budget', () => {
    expect(() =>
      planPublicationBundleSegments([{ platform: 'a', boardCounts: [1] }], () => 0, 10)
    ).toThrow(/limit of a/)
    expect(() => planPublicationBundleSegments([], () => 1, 0)).toThrow(/rowBudget/)
  })
})

describe('pgTextArrayLiteral', () => {
  it('quotes every element and escapes quotes and backslashes', () => {
    expect(pgTextArrayLiteral(['a', 'b_c'])).toBe('{"a","b_c"}')
    expect(pgTextArrayLiteral(['x"y', 'z\\w'])).toBe('{"x\\"y","z\\\\w"}')
    expect(pgTextArrayLiteral([])).toBe('{}')
    expect(pgTextArrayLiteral(null)).toBeNull()
  })
})

describe('readSegmentedPublicationBundle', () => {
  const row = (platform: string, rank: number) => ({
    platform,
    board_rank: rank,
    trader_key: `${platform}-${rank}`,
  })
  const board = (platform: string) => ({ registry_slug: platform, filter_source: platform })

  function executor(options: {
    plan?: Record<string, unknown>
    segment?: (args: unknown[]) => {
      scoreRows: Record<string, unknown>[]
      physicalBoards: unknown[]
    }
  }) {
    const calls: Array<{ text: string; values: unknown[] }> = []
    const tx: RankPublicationSqlExecutor = {
      async query(text, values) {
        calls.push({ text, values: [...(values ?? [])] })
        if (text.includes(SOURCE_PUBLICATION_SEGMENT_PLAN_RPC)) {
          return {
            rows: [
              {
                result: {
                  window: '90D',
                  snapshotNow: '2026-11-30T12:00:00.000000Z',
                  transactionIsolation: 'repeatable read',
                  transactionReadOnly: 'on',
                  platforms: [
                    { platform: 'a', boardCounts: [2] },
                    { platform: 'b', boardCounts: [3] },
                  ],
                  ...options.plan,
                },
              },
            ] as never[],
            rowCount: 1,
          }
        }
        if (text.includes(SOURCE_PUBLICATION_SEGMENT_RPC)) {
          const bundle = options.segment?.(values ? [...values] : []) ?? {
            scoreRows: [],
            physicalBoards: [],
          }
          return { rows: [{ result: encodeColumnarScoreBundle(bundle) }] as never[], rowCount: 1 }
        }
        return { rows: [], rowCount: 0 }
      },
    }
    return { tx, calls }
  }

  // args: window, limit, max age, platforms, excluded, rank after, rank upto
  const byPlatforms = (args: unknown[]) => {
    const platforms = args[3] as string | null
    if (platforms === null) return { scoreRows: [], physicalBoards: [] }
    const names = platforms
      .slice(1, -1)
      .split(',')
      .map((name) => name.slice(1, -1))
    return {
      scoreRows: names.flatMap((name) =>
        name === 'a' ? [row('a', 1), row('a', 2)] : [row('b', 1)]
      ),
      physicalBoards: names.map(board),
    }
  }

  it('merges the segments in order and checks the remainder', async () => {
    const { tx, calls } = executor({ segment: byPlatforms })
    const read = await readSegmentedPublicationBundle(tx, '90D', { rowBudget: 3 })
    expect(read.segments.map((segment) => segment.platforms)).toEqual([['a'], ['b']])
    expect(read.bundle.scoreRows).toEqual([row('a', 1), row('a', 2), row('b', 1)])
    expect(read.bundle.physicalBoards).toEqual([board('a'), board('b')])
    expect(read.snapshotNow.toISOString()).toBe('2026-11-30T12:00:00.000Z')
    expect(read.calls).toBe(4)
    expect(read.callMs).toHaveLength(read.calls)
    for (const ms of read.callMs) expect(ms).toBeGreaterThanOrEqual(0)
    const remainder = calls[calls.length - 1]
    expect(remainder.values.slice(3)).toEqual([null, '{"a","b"}', null, null])
  })

  it('hands the timings of the calls made so far to onFailedRead before failing', async () => {
    const failed: number[][] = []
    const { tx } = executor({
      segment: (args) =>
        args[3] === null
          ? { scoreRows: [row('z', 1)], physicalBoards: [board('z')] }
          : byPlatforms(args),
    })
    await expect(
      readSegmentedPublicationBundle(tx, '90D', {
        onFailedRead: (callMs) => failed.push(callMs),
      })
    ).rejects.toMatchObject({ code: 'segment_incomplete' })
    expect(failed).toHaveLength(1)
    expect(failed[0].length).toBeGreaterThanOrEqual(2)
    for (const ms of failed[0]) expect(ms).toBeGreaterThanOrEqual(0)
  })

  it('refuses outside a REPEATABLE READ READ ONLY transaction', async () => {
    const { tx, calls } = executor({ plan: { transactionIsolation: 'read committed' } })
    await expect(readSegmentedPublicationBundle(tx, '90D')).rejects.toMatchObject({
      code: 'snapshot_required',
    })
    expect(calls).toHaveLength(1)
    const readWrite = executor({ plan: { transactionReadOnly: 'off' } })
    await expect(readSegmentedPublicationBundle(readWrite.tx, '90D')).rejects.toMatchObject({
      code: 'snapshot_required',
    })
  })

  it('fails when the remainder is not empty (the plan missed a platform)', async () => {
    const { tx } = executor({
      segment: (args) =>
        args[3] === null
          ? { scoreRows: [row('z', 1)], physicalBoards: [board('z')] }
          : byPlatforms(args),
    })
    await expect(readSegmentedPublicationBundle(tx, '90D')).rejects.toMatchObject({
      code: 'segment_incomplete',
    })
  })

  it('fails when a segment returns a row of another platform', async () => {
    const { tx } = executor({
      segment: (args) =>
        args[3] === null
          ? { scoreRows: [], physicalBoards: [] }
          : { scoreRows: [row('b', 1)], physicalBoards: [] },
    })
    await expect(readSegmentedPublicationBundle(tx, '90D', { rowBudget: 2 })).rejects.toMatchObject(
      {
        code: 'segment_incomplete',
      }
    )
  })

  it('fails when a later rank window returns physical boards', async () => {
    const { tx } = executor({
      plan: { platforms: [{ platform: 'a', boardCounts: [10] }] },
      segment: (args) =>
        args[3] === null
          ? { scoreRows: [], physicalBoards: [] }
          : { scoreRows: [], physicalBoards: [board('a')] },
    })
    await expect(readSegmentedPublicationBundle(tx, '90D', { rowBudget: 5 })).rejects.toMatchObject(
      {
        code: 'segment_incomplete',
      }
    )
  })

  it('fails on a malformed or duplicate plan entry', async () => {
    const duplicate = executor({
      plan: {
        platforms: [
          { platform: 'a', boardCounts: [1] },
          { platform: 'a', boardCounts: [1] },
        ],
      },
    })
    await expect(readSegmentedPublicationBundle(duplicate.tx, '90D')).rejects.toMatchObject({
      code: 'rpc_error',
    })
    const negative = executor({ plan: { platforms: [{ platform: 'a', boardCounts: [-1] }] } })
    await expect(readSegmentedPublicationBundle(negative.tx, '90D')).rejects.toMatchObject({
      code: 'rpc_error',
    })
    const otherWindow = executor({ plan: { window: '7D' } })
    await expect(readSegmentedPublicationBundle(otherWindow.tx, '90D')).rejects.toMatchObject({
      code: 'rpc_error',
    })
  })

  it('surfaces a database error of a segment as rpc_error', async () => {
    const tx: RankPublicationSqlExecutor = {
      async query(text) {
        if (text.includes(SOURCE_PUBLICATION_SEGMENT_PLAN_RPC)) {
          return {
            rows: [
              {
                result: {
                  window: '90D',
                  snapshotNow: '2026-11-30T12:00:00.000000Z',
                  transactionIsolation: 'repeatable read',
                  transactionReadOnly: 'on',
                  platforms: [{ platform: 'a', boardCounts: [1] }],
                },
              },
            ] as never[],
            rowCount: 1,
          }
        }
        throw Object.assign(new Error('canceling statement due to statement timeout'), {
          code: '57014',
        })
      },
    }
    await expect(readSegmentedPublicationBundle(tx, '90D')).rejects.toMatchObject({
      code: 'rpc_error',
      message: expect.stringContaining('57014'),
    })
  })
})
