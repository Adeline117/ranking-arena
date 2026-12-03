import { createHash } from 'node:crypto'

import {
  LEADERBOARD_ACQUISITION_ATTEMPT_BINDING_CONTRACT,
  LEADERBOARD_ACQUISITION_MANIFEST_CONTRACT,
  LEADERBOARD_ACQUISITION_MANIFEST_V3_CONTRACT,
  LEADERBOARD_ACQUISITION_MANIFEST_V4_CONTRACT,
  LEADERBOARD_IDENTITY_EVIDENCE_CONTRACT,
  LEADERBOARD_PARTITIONED_NUMERIC_AGGREGATION_CONTRACT,
  LEADERBOARD_PARTITIONED_NUMERIC_PARSER_PAGE_CONTRACT,
  buildLeaderboardAcquisitionManifest,
  buildLeaderboardAcquisitionManifestV3,
  buildLeaderboardAcquisitionManifestV4,
  parseLeaderboardAcquisitionManifest,
  parseLeaderboardAcquisitionManifestV3,
  parseLeaderboardAcquisitionManifestV4,
  projectPartitionedNumericParserPage,
  type BuildLeaderboardAcquisitionManifestInput,
  type BuildLeaderboardAcquisitionManifestV3Input,
  type BuildLeaderboardAcquisitionManifestV4Input,
  type LeaderboardAcquisitionReportEvidence,
} from '@/lib/ingest/acquisition-manifest'
import { strictCanonicalSha256 } from '@/lib/ingest/strict-canonical-json'

const GIT_SHA = 'a'.repeat(40)
const REQUEST_SHA_1 = 'b'.repeat(64)
const REQUEST_SHA_2 = 'c'.repeat(64)
const CURSOR_SHA_1 = 'd'.repeat(64)
const CURSOR_SHA_2 = 'e'.repeat(64)
const REQUEST_SHA_3 = 'f'.repeat(64)

const reported = (value: number): LeaderboardAcquisitionReportEvidence => ({
  state: 'reported',
  value,
})
const notReported = (): LeaderboardAcquisitionReportEvidence => ({ state: 'not_reported' })
const reports = (
  population: LeaderboardAcquisitionReportEvidence,
  pageCount: LeaderboardAcquisitionReportEvidence,
  currentPage: LeaderboardAcquisitionReportEvidence = notReported(),
  pageSize: LeaderboardAcquisitionReportEvidence = notReported()
) => ({
  population,
  page_count: pageCount,
  current_page: currentPage,
  page_size: pageSize,
})

function input(
  overrides: Partial<BuildLeaderboardAcquisitionManifestInput> = {}
): BuildLeaderboardAcquisitionManifestInput {
  const source_pages: BuildLeaderboardAcquisitionManifestInput['source_pages'] = [
    {
      raw_page: {
        pageIndex: 1,
        payload: { data: [{ id: 'one' }, { id: 'two' }], total: 3 },
        url: 'https://example.test/board?page=1',
        fetchedAt: '2026-07-21T10:00:01.000Z',
      },
      source_row_count: 2,
      request_sha256: REQUEST_SHA_1,
      http_status: 200,
      pagination_position: { kind: 'page_index', request_page_index: 1 },
      source_reports: reports(reported(3), notReported()),
    },
    {
      raw_page: {
        pageIndex: 2,
        payload: { data: [{ id: 'three' }], total: 3 },
        url: 'https://example.test/board?page=2',
        fetchedAt: '2026-07-21T10:00:02.000Z',
      },
      source_row_count: 1,
      request_sha256: REQUEST_SHA_2,
      http_status: 200,
      pagination_position: { kind: 'page_index', request_page_index: 2 },
      source_reports: reports(reported(3), notReported()),
    },
  ]

  return {
    source: {
      id: 1,
      slug: 'binance_futures',
      adapter_slug: 'binance',
      configured_page_size: 2,
      configured_pagination_kind: 'numeric',
    },
    surface: 'tier_a_leaderboard',
    timeframe: 30,
    started_at: '2026-07-21T10:00:00.000Z',
    completed_at: '2026-07-21T10:00:03.000Z',
    runner_git_sha: GIT_SHA,
    observation_cycle_id: 'tier-a:binance_futures:job-1:1784628000000',
    capture_evidence_state: 'verified',
    termination_reason: 'reported_population_reached',
    capture_config: { caller_page_cap: null, safety_page_cap: 5_000 },
    source_pages,
    parse_pages: source_pages.map((page) => page.raw_page),
    parser_transformation: {
      kind: 'identity_projection',
      source_page_ordinals: [1, 2],
    },
    accepted_population: 3,
    rejected_row_count: 0,
    ...overrides,
  }
}

function unavailableInput(): BuildLeaderboardAcquisitionManifestInput {
  const base = input()
  return {
    ...base,
    runner_git_sha: null,
    capture_evidence_state: 'unavailable',
    termination_reason: 'unknown',
    source_pages: base.source_pages.map((page) => ({
      ...page,
      request_sha256: null,
      http_status: null,
      pagination_position: null,
      source_reports: null,
    })),
  }
}

function v3Input(
  overrides: Partial<BuildLeaderboardAcquisitionManifestV3Input> = {}
): BuildLeaderboardAcquisitionManifestV3Input {
  return {
    ...input(),
    acquisition_attempt: {
      binding_contract: LEADERBOARD_ACQUISITION_ATTEMPT_BINDING_CONTRACT,
      attempt_id: '00000000-0000-4000-8000-000000000001',
      attempt_seq: 41,
    },
    ...overrides,
  }
}

function v4Input(
  overrides: Partial<BuildLeaderboardAcquisitionManifestV4Input> = {}
): BuildLeaderboardAcquisitionManifestV4Input {
  const sourcePages: BuildLeaderboardAcquisitionManifestV4Input['source_pages'] = [
    {
      raw_page: {
        pageIndex: 1,
        payload: {
          code: '00000',
          data: {
            list: Array.from({ length: 20 }, (_, index) => ({ strategyId: `grid-${index + 1}` })),
            totalRecord: '21',
          },
        },
        url: 'https://api.bitget.com/api/v2/copy/mix-broker/query-bots',
        fetchedAt: '2026-07-21T10:00:01.000Z',
      },
      source_row_count: 20,
      request_sha256: REQUEST_SHA_1,
      http_status: 200,
      pagination_position: {
        kind: 'partitioned_page_index',
        partition_ordinal: 1,
        partition_id: 'futures_grid',
        request_page_index: 1,
      },
      source_reports: reports(reported(21), notReported(), reported(1), reported(20)),
    },
    {
      raw_page: {
        pageIndex: 2,
        payload: {
          code: '00000',
          data: { list: [{ strategyId: 'grid-21' }], totalRecord: '21' },
        },
        url: 'https://api.bitget.com/api/v2/copy/mix-broker/query-bots',
        fetchedAt: '2026-07-21T10:00:02.000Z',
      },
      source_row_count: 1,
      request_sha256: REQUEST_SHA_2,
      http_status: 200,
      pagination_position: {
        kind: 'partitioned_page_index',
        partition_ordinal: 1,
        partition_id: 'futures_grid',
        request_page_index: 2,
      },
      source_reports: reports(reported(21), notReported(), reported(2), reported(20)),
    },
    {
      raw_page: {
        pageIndex: 3,
        payload: {
          code: '00000',
          data: {
            list: [
              { strategyId: 'martingale-1' },
              { strategyId: 'martingale-2' },
              { strategyId: 'martingale-3' },
            ],
            totalRecord: '3',
          },
        },
        url: 'https://api.bitget.com/api/v2/copy/mix-broker/query-bots',
        fetchedAt: '2026-07-21T10:00:03.000Z',
      },
      source_row_count: 3,
      request_sha256: REQUEST_SHA_3,
      http_status: 200,
      pagination_position: {
        kind: 'partitioned_page_index',
        partition_ordinal: 2,
        partition_id: 'futures_martingale',
        request_page_index: 1,
      },
      source_reports: reports(reported(3), notReported(), reported(1), reported(20)),
    },
  ]
  const parserTransformation: BuildLeaderboardAcquisitionManifestV4Input['parser_transformation'] =
    {
      kind: 'partitioned_numeric_projection',
      source_page_ordinals: [1, 2, 3],
      algorithm_contract: LEADERBOARD_PARTITIONED_NUMERIC_PARSER_PAGE_CONTRACT,
      page_bindings: [
        {
          source_page_ordinal: 1,
          partition_ordinal: 1,
          partition_id: 'futures_grid',
          request_page_index: 1,
          request_page_size: 20,
        },
        {
          source_page_ordinal: 2,
          partition_ordinal: 1,
          partition_id: 'futures_grid',
          request_page_index: 2,
          request_page_size: 20,
        },
        {
          source_page_ordinal: 3,
          partition_ordinal: 2,
          partition_id: 'futures_martingale',
          request_page_index: 1,
          request_page_size: 20,
        },
      ],
    }

  return {
    source: {
      id: 13,
      slug: 'bitget_bots_futures',
      adapter_slug: 'bitget_bots',
      configured_page_size: 20,
      configured_pagination_kind: 'numeric',
      configured_partition_ids: ['futures_grid', 'futures_martingale'],
    },
    surface: 'tier_a_leaderboard',
    timeframe: 30,
    started_at: '2026-07-21T10:00:00.000Z',
    completed_at: '2026-07-21T10:00:04.000Z',
    runner_git_sha: GIT_SHA,
    observation_cycle_id: 'tier-a:bitget_bots_futures:job-1:1784628000000',
    capture_evidence_state: 'verified',
    termination_reason: 'reported_population_reached',
    capture_config: { caller_page_cap: null, safety_page_cap: 10_000 },
    source_pages: sourcePages,
    parse_pages: sourcePages.map((page, index) =>
      projectPartitionedNumericParserPage(page.raw_page, parserTransformation.page_bindings[index]!)
    ),
    parser_transformation: parserTransformation,
    accepted_population: 24,
    rejected_row_count: 0,
    acquisition_attempt: {
      binding_contract: LEADERBOARD_ACQUISITION_ATTEMPT_BINDING_CONTRACT,
      attempt_id: '00000000-0000-4000-8000-000000000004',
      attempt_seq: 44,
    },
    pagination_topology: {
      kind: 'partitioned_numeric',
      aggregation_contract: LEADERBOARD_PARTITIONED_NUMERIC_AGGREGATION_CONTRACT,
      rank_scope: 'partition_local_concatenated_for_storage',
      partitions: [
        {
          partition_id: 'futures_grid',
          source_page_ordinals: [1, 2],
          parser_page_ordinals: [1, 2],
          termination_reason: 'reported_population_reached',
          capture_config: { caller_page_cap: null, safety_page_cap: 5_000 },
        },
        {
          partition_id: 'futures_martingale',
          source_page_ordinals: [3],
          parser_page_ordinals: [3],
          termination_reason: 'reported_population_reached',
          capture_config: { caller_page_cap: null, safety_page_cap: 5_000 },
        },
      ],
    },
    ...overrides,
  }
}

describe('leaderboard acquisition manifest', () => {
  it('builds a total-only Binance manifest without inventing a page-count report', () => {
    const built = buildLeaderboardAcquisitionManifest(input())

    expect(built.manifest.data_contract).toBe('arena.ingest.leaderboard-acquisition-manifest@2')
    expect(LEADERBOARD_ACQUISITION_MANIFEST_CONTRACT).toBe(
      'arena.ingest.leaderboard-acquisition-manifest@2'
    )
    expect(built.manifest).not.toHaveProperty('sourceRunId')
    expect(built.manifest).not.toHaveProperty('source_run_id')
    expect(built.manifest.population.reports).toEqual({
      population: { state: 'consistent', value: 3 },
      page_count: { state: 'unknown', value: null },
    })
    expect(built.manifest.assessment).toEqual({
      acquisition_state: 'complete',
      population_state: 'verified',
    })
  })

  it('binds source pages and normalized parser inputs separately', () => {
    const original = buildLeaderboardAcquisitionManifest(input())
    const normalized = input({
      parse_pages: [
        {
          pageIndex: 1,
          payload: { normalized: ['one', 'two', 'three'] },
          url: 'https://example.test/derived/board',
          fetchedAt: '2026-07-21T10:00:02.000Z',
        },
      ],
      parser_transformation: {
        kind: 'dedupe_rechunk',
        source_page_ordinals: [1, 2],
        algorithm_contract: 'arena.test.normalize-board@1',
        output_row_count: 3,
        output_page_size: 3,
      },
    })
    const changed = buildLeaderboardAcquisitionManifest(normalized)

    expect(changed.manifest.source_pages.map((page) => page.payload.sha256)).toEqual(
      original.manifest.source_pages.map((page) => page.payload.sha256)
    )
    expect(changed.manifest.parser_input).not.toEqual(original.manifest.parser_input)
    expect(changed.sourceRunId).not.toBe(original.sourceRunId)

    const parserReject = input({
      accepted_population: 2,
      rejected_row_count: 1,
      parser_transformation: {
        kind: 'dedupe_rechunk',
        source_page_ordinals: [1, 2],
        algorithm_contract: 'arena.test.normalize-board@1',
        output_row_count: 3,
        output_page_size: 2,
      },
    })
    const rejected = buildLeaderboardAcquisitionManifest(parserReject)
    expect(rejected.manifest.parser_input.page_count).toBe(2)
    expect(rejected.manifest.assessment.population_state).toBe('partial')
  })

  it('keeps page-count-only moving-board population unknown', () => {
    const web3 = input()
    web3.source = {
      ...web3.source,
      slug: 'binance_web3',
      adapter_slug: 'binance_web3',
    }
    web3.termination_reason = 'reported_page_count_reached'
    web3.source_pages = web3.source_pages.map((page) => ({
      ...page,
      source_reports: reports(notReported(), reported(2)),
    }))
    const built = buildLeaderboardAcquisitionManifest(web3)

    expect(built.manifest.assessment).toEqual({
      acquisition_state: 'complete',
      population_state: 'unknown',
    })
    expect(built.manifest.population.reports.population).toEqual({
      state: 'unknown',
      value: null,
    })
  })

  it('rejects known continuation evidence for a short or total-reached claim', () => {
    const movingShort = input()
    movingShort.source = { ...movingShort.source, configured_page_size: 25 }
    movingShort.termination_reason = 'short_page'
    movingShort.source_pages = movingShort.source_pages.map((page, index) => ({
      ...page,
      source_row_count: index === 0 ? 25 : 23,
      source_reports: reports(notReported(), reported(9)),
    }))
    movingShort.accepted_population = 48
    expect(buildLeaderboardAcquisitionManifest(movingShort).manifest.assessment).toEqual({
      acquisition_state: 'unknown',
      population_state: 'unknown',
    })

    const totalButMorePages = input()
    totalButMorePages.source_pages = totalButMorePages.source_pages.map((page) => ({
      ...page,
      source_reports: reports(reported(3), reported(3)),
    }))
    expect(buildLeaderboardAcquisitionManifest(totalButMorePages).manifest.assessment).toEqual({
      acquisition_state: 'unknown',
      population_state: 'unknown',
    })

    const conflictingPageCounts = input({ termination_reason: 'short_page' })
    conflictingPageCounts.source_pages = conflictingPageCounts.source_pages.map((page, index) => ({
      ...page,
      source_reports: reports(reported(3), reported(index === 0 ? 2 : 3)),
    }))
    expect(buildLeaderboardAcquisitionManifest(conflictingPageCounts).manifest.assessment).toEqual({
      acquisition_state: 'unknown',
      population_state: 'unknown',
    })

    const pastReportedEnd = input({ termination_reason: 'short_page' })
    pastReportedEnd.source_pages = pastReportedEnd.source_pages.map((page) => ({
      ...page,
      source_reports: reports(reported(3), reported(1)),
    }))
    expect(buildLeaderboardAcquisitionManifest(pastReportedEnd).manifest.assessment).toEqual({
      acquisition_state: 'unknown',
      population_state: 'unknown',
    })
  })

  it('forces both assessments unknown when capture evidence is unavailable', () => {
    const built = buildLeaderboardAcquisitionManifest(unavailableInput())

    expect(built.manifest.assessment).toEqual({
      acquisition_state: 'unknown',
      population_state: 'unknown',
    })
    expect(built.manifest.population.reports).toEqual({
      population: { state: 'unknown', value: null },
      page_count: { state: 'unknown', value: null },
    })
  })

  it('requires capture metadata when verified and clears it when unavailable', () => {
    const missing = input()
    missing.source_pages[0] = { ...missing.source_pages[0], request_sha256: null }
    expect(() => buildLeaderboardAcquisitionManifest(missing)).toThrow(
      'verified capture evidence requires request, response, pagination, and report metadata'
    )

    const unavailable = unavailableInput()
    unavailable.source_pages[0] = { ...unavailable.source_pages[0], http_status: 200 }
    expect(() => buildLeaderboardAcquisitionManifest(unavailable)).toThrow(
      'unavailable capture evidence requires null capture metadata'
    )
  })

  it('keeps mismatched upstream current/page-size reports unknown', () => {
    const mismatch = input()
    mismatch.source_pages = mismatch.source_pages.map((page) => ({
      ...page,
      source_reports: reports(reported(3), notReported(), reported(1), reported(2)),
    }))
    expect(buildLeaderboardAcquisitionManifest(mismatch).manifest.assessment).toEqual({
      acquisition_state: 'unknown',
      population_state: 'unknown',
    })

    const matching = input()
    matching.source_pages = matching.source_pages.map((page, index) => ({
      ...page,
      source_reports: reports(reported(3), notReported(), reported(index + 1), reported(2)),
    }))
    expect(buildLeaderboardAcquisitionManifest(matching).manifest.assessment).toEqual({
      acquisition_state: 'complete',
      population_state: 'verified',
    })
  })

  it('binds page limits and parser projection into the durable contract', () => {
    const base = buildLeaderboardAcquisitionManifest(input())
    const capped = buildLeaderboardAcquisitionManifest(
      input({ capture_config: { caller_page_cap: 4, safety_page_cap: 100 } })
    )
    expect(capped.sourceRunId).not.toBe(base.sourceRunId)
    expect(capped.manifest.capture_config).toEqual({
      caller_page_cap: 4,
      safety_page_cap: 100,
    })

    expect(() =>
      buildLeaderboardAcquisitionManifest(
        input({
          termination_reason: 'caller_limit',
          capture_config: { caller_page_cap: null, safety_page_cap: 100 },
        })
      )
    ).toThrow('caller_limit must bind the reached effective caller page cap')
    expect(() =>
      buildLeaderboardAcquisitionManifest(
        input({ capture_config: { caller_page_cap: 1, safety_page_cap: 100 } })
      )
    ).toThrow('source pages exceed the caller cap')

    const wrongProjection = input()
    wrongProjection.parse_pages[0] = {
      ...wrongProjection.parse_pages[0],
      payload: { changed: true },
    }
    expect(() => buildLeaderboardAcquisitionManifest(wrongProjection)).toThrow(
      'identity projection parser pages must exactly equal their cited source pages'
    )
  })

  it('supports an honestly reported empty board with pages=0', () => {
    const empty = input()
    empty.termination_reason = 'empty_page'
    empty.source_pages = [
      {
        ...empty.source_pages[0],
        raw_page: {
          ...empty.source_pages[0].raw_page,
          payload: { data: [], pages: 0, total: 0 },
        },
        source_row_count: 0,
        source_reports: reports(reported(0), reported(0)),
      },
    ]
    empty.parse_pages = [empty.source_pages[0].raw_page]
    empty.parser_transformation = {
      kind: 'identity_projection',
      source_page_ordinals: [1],
    }
    empty.accepted_population = 0
    const built = buildLeaderboardAcquisitionManifest(empty)

    expect(built.manifest.population.reports.page_count).toEqual({
      state: 'consistent',
      value: 0,
    })
    expect(built.manifest.assessment).toEqual({
      acquisition_state: 'complete',
      population_state: 'verified',
    })
  })

  it('validates a cursor chain without imposing numeric page indexes', () => {
    const cursor = input()
    cursor.source = {
      ...cursor.source,
      configured_page_size: null,
      configured_pagination_kind: 'api_cursor',
    }
    cursor.termination_reason = 'cursor_exhausted'
    cursor.source_pages = cursor.source_pages.map((page, index) => ({
      ...page,
      pagination_position:
        index === 0
          ? {
              kind: 'cursor' as const,
              request_cursor_sha256: null,
              response_next_cursor_sha256: CURSOR_SHA_1,
            }
          : {
              kind: 'cursor' as const,
              request_cursor_sha256: CURSOR_SHA_1,
              response_next_cursor_sha256: null,
            },
    }))
    expect(buildLeaderboardAcquisitionManifest(cursor).manifest.assessment).toEqual({
      acquisition_state: 'complete',
      population_state: 'verified',
    })

    const broken = JSON.parse(JSON.stringify(cursor)) as BuildLeaderboardAcquisitionManifestInput
    const position = broken.source_pages[1].pagination_position
    if (position?.kind !== 'cursor') throw new Error('bad test fixture')
    position.request_cursor_sha256 = REQUEST_SHA_2
    expect(() => buildLeaderboardAcquisitionManifest(broken)).toThrow(
      'cursor requests must bind the preceding response cursor'
    )
  })

  it('binds evidence position kind to source configuration and rejects cursor cycles', () => {
    const mismatched = input()
    mismatched.source_pages = mismatched.source_pages.map((page, index) => ({
      ...page,
      pagination_position:
        index === 0
          ? {
              kind: 'cursor' as const,
              request_cursor_sha256: null,
              response_next_cursor_sha256: CURSOR_SHA_1,
            }
          : {
              kind: 'cursor' as const,
              request_cursor_sha256: CURSOR_SHA_1,
              response_next_cursor_sha256: null,
            },
    }))
    expect(() => buildLeaderboardAcquisitionManifest(mismatched)).toThrow(
      'incompatible with configured kind numeric'
    )

    const cycle = input()
    cycle.source = { ...cycle.source, configured_pagination_kind: 'api_cursor' }
    cycle.termination_reason = 'cursor_exhausted'
    cycle.source_pages = [
      {
        ...cycle.source_pages[0],
        pagination_position: {
          kind: 'cursor',
          request_cursor_sha256: null,
          response_next_cursor_sha256: CURSOR_SHA_1,
        },
      },
      {
        ...cycle.source_pages[1],
        pagination_position: {
          kind: 'cursor',
          request_cursor_sha256: CURSOR_SHA_1,
          response_next_cursor_sha256: CURSOR_SHA_2,
        },
      },
      {
        ...cycle.source_pages[1],
        raw_page: {
          ...cycle.source_pages[1].raw_page,
          pageIndex: 3,
          url: 'https://example.test/board?cursor=e',
          fetchedAt: '2026-07-21T10:00:02.500Z',
        },
        source_row_count: 0,
        pagination_position: {
          kind: 'cursor',
          request_cursor_sha256: CURSOR_SHA_2,
          response_next_cursor_sha256: CURSOR_SHA_1,
        },
      },
    ]
    cycle.accepted_population = 3
    cycle.rejected_row_count = 0
    expect(() => buildLeaderboardAcquisitionManifest(cycle)).toThrow(
      'cursor responses must advance without cycles'
    )
  })

  it('does not accept a single snapshot contradicted by a multi-page report', () => {
    const single = input()
    single.source = {
      ...single.source,
      configured_page_size: null,
      configured_pagination_kind: null,
    }
    single.termination_reason = 'single_snapshot'
    single.source_pages = [
      {
        ...single.source_pages[0],
        pagination_position: { kind: 'single_snapshot' },
        source_reports: reports(reported(2), reported(2)),
      },
    ]
    single.parse_pages = [single.source_pages[0].raw_page]
    single.parser_transformation = {
      kind: 'identity_projection',
      source_page_ordinals: [1],
    }
    single.accepted_population = 2
    expect(buildLeaderboardAcquisitionManifest(single).manifest.assessment).toEqual({
      acquisition_state: 'unknown',
      population_state: 'unknown',
    })
  })

  it('fails closed before assigning partial states to capped runs', () => {
    const truncatedInput = (): BuildLeaderboardAcquisitionManifestInput => {
      const truncated = input({
        termination_reason: 'caller_limit',
        capture_config: { caller_page_cap: 2, safety_page_cap: 5_000 },
      })
      truncated.source_pages = truncated.source_pages.map((page) => ({
        ...page,
        source_reports: reports(reported(5), notReported()),
      }))
      truncated.source_pages[1] = {
        ...truncated.source_pages[1],
        source_row_count: 2,
        raw_page: {
          ...truncated.source_pages[1].raw_page,
          payload: { data: [{ id: 'three' }, { id: 'four' }], total: 5 },
        },
      }
      truncated.parse_pages[1] = truncated.source_pages[1].raw_page
      truncated.accepted_population = 4
      return truncated
    }

    const callerLimited = buildLeaderboardAcquisitionManifest(truncatedInput()).manifest
    expect(callerLimited.caller_limited).toBe(true)
    expect(callerLimited.safety_limited).toBe(false)
    expect(callerLimited.assessment).toEqual({
      acquisition_state: 'partial',
      population_state: 'partial',
    })

    const noRunner = truncatedInput()
    noRunner.runner_git_sha = null
    expect(buildLeaderboardAcquisitionManifest(noRunner).manifest.assessment).toEqual({
      acquisition_state: 'unknown',
      population_state: 'unknown',
    })

    const safetyInput = truncatedInput()
    safetyInput.termination_reason = 'safety_limit'
    safetyInput.capture_config = { caller_page_cap: null, safety_page_cap: 2 }
    expect(buildLeaderboardAcquisitionManifest(safetyInput).manifest.assessment).toEqual({
      acquisition_state: 'partial',
      population_state: 'partial',
    })

    const failedHttp = safetyInput
    failedHttp.source_pages[1] = { ...failedHttp.source_pages[1], http_status: 500 }
    expect(() => buildLeaderboardAcquisitionManifest(failedHttp)).toThrow(
      'limit termination cannot override an upstream error'
    )

    expect(() =>
      buildLeaderboardAcquisitionManifest(
        input({
          termination_reason: 'caller_limit',
          capture_config: { caller_page_cap: 2, safety_page_cap: 5_000 },
        })
      )
    ).toThrow('limit termination cannot override natural termination')
  })

  it('does not treat parser loss as a natural short or empty source page', () => {
    const parserLoss = input({ termination_reason: 'short_page' })
    parserLoss.source_pages[1] = {
      ...parserLoss.source_pages[1],
      source_row_count: 2,
      source_reports: reports(reported(4), notReported()),
    }
    parserLoss.source_pages[0] = {
      ...parserLoss.source_pages[0],
      source_reports: reports(reported(4), notReported()),
    }
    parserLoss.accepted_population = 3
    parserLoss.rejected_row_count = 1

    expect(buildLeaderboardAcquisitionManifest(parserLoss).manifest.assessment).toEqual({
      acquisition_state: 'unknown',
      population_state: 'unknown',
    })
  })

  it('keeps degenerate and upstream-error terminations unrankable', () => {
    expect(
      buildLeaderboardAcquisitionManifest(input({ termination_reason: 'degenerate_page' })).manifest
        .assessment
    ).toEqual({ acquisition_state: 'partial', population_state: 'unknown' })

    const upstreamError = input({ termination_reason: 'upstream_error' })
    upstreamError.source_pages[1] = { ...upstreamError.source_pages[1], http_status: 503 }
    expect(buildLeaderboardAcquisitionManifest(upstreamError).manifest.assessment).toEqual({
      acquisition_state: 'unknown',
      population_state: 'unknown',
    })
  })

  it('derives conflicting reports and refuses to verify the population', () => {
    const conflicting = input()
    conflicting.source_pages[1] = {
      ...conflicting.source_pages[1],
      source_reports: reports(reported(4), notReported()),
    }
    const built = buildLeaderboardAcquisitionManifest(conflicting)

    expect(built.manifest.population.reports.population).toEqual({
      state: 'conflicting',
      value: null,
    })
    expect(built.manifest.assessment).toEqual({
      acquisition_state: 'unknown',
      population_state: 'unknown',
    })
  })

  it('derives population rejection and deduplication from source-row counts', () => {
    const rejected = buildLeaderboardAcquisitionManifest(
      input({ accepted_population: 2, rejected_row_count: 1 })
    ).manifest
    expect(rejected.population).toMatchObject({
      observed_row_count: 3,
      accepted_population: 2,
      rejected_row_count: 1,
      deduplicated_row_count: 0,
    })
    expect(rejected.assessment).toEqual({
      acquisition_state: 'complete',
      population_state: 'partial',
    })

    const deduplicated = buildLeaderboardAcquisitionManifest(
      input({ accepted_population: 2, rejected_row_count: 0 })
    ).manifest
    expect(deduplicated.population.deduplicated_row_count).toBe(1)
    expect(deduplicated.assessment.population_state).toBe('partial')
  })

  it('rejects unsafe integers, negative zero, non-canonical timestamps, and lossy JSON', () => {
    expect(() => buildLeaderboardAcquisitionManifest(input({ accepted_population: -0 }))).toThrow(
      'negative zero'
    )
    expect(() =>
      buildLeaderboardAcquisitionManifest(
        input({ accepted_population: Number.MAX_SAFE_INTEGER + 1 })
      )
    ).toThrow('safe integer')
    expect(() =>
      buildLeaderboardAcquisitionManifest(input({ completed_at: '2026-07-21T10:00:03Z' }))
    ).toThrow('canonical ISO')

    const lossy = input()
    lossy.source_pages[0] = {
      ...lossy.source_pages[0],
      raw_page: { ...lossy.source_pages[0].raw_page, payload: { hidden: undefined } },
    }
    expect(() => buildLeaderboardAcquisitionManifest(lossy)).toThrow(
      'strict canonical JSON rejects undefined'
    )
  })

  it('rejects broken page order, timestamps, and population identities', () => {
    const pageGap = input()
    pageGap.source_pages[1] = {
      ...pageGap.source_pages[1],
      raw_page: { ...pageGap.source_pages[1].raw_page, pageIndex: 3 },
    }
    pageGap.parse_pages[1] = pageGap.source_pages[1].raw_page
    expect(() => buildLeaderboardAcquisitionManifest(pageGap)).toThrow(
      'stored page indexes must be contiguous from one'
    )

    const backwards = input()
    backwards.source_pages[1] = {
      ...backwards.source_pages[1],
      raw_page: {
        ...backwards.source_pages[1].raw_page,
        fetchedAt: '2026-07-21T09:59:59.000Z',
      },
    }
    backwards.parse_pages[1] = backwards.source_pages[1].raw_page
    expect(() => buildLeaderboardAcquisitionManifest(backwards)).toThrow(
      'page timestamp must fall inside the run'
    )

    expect(() =>
      buildLeaderboardAcquisitionManifest(input({ accepted_population: 3, rejected_row_count: 1 }))
    ).toThrow('cannot exceed observed_row_count')
  })

  it('rejects forged reports, limits, dedupe counts, and assessments on parse', () => {
    const manifest = buildLeaderboardAcquisitionManifest(input()).manifest
    const forgeries: unknown[] = [
      {
        ...manifest,
        population: {
          ...manifest.population,
          reports: {
            ...manifest.population.reports,
            population: { state: 'unknown', value: null },
          },
        },
      },
      { ...manifest, caller_limited: true },
      { ...manifest, safety_limited: true },
      {
        ...manifest,
        population: { ...manifest.population, deduplicated_row_count: 1 },
      },
      {
        ...manifest,
        assessment: { acquisition_state: 'partial', population_state: 'partial' },
      },
    ]

    for (const forgery of forgeries) {
      expect(() => parseLeaderboardAcquisitionManifest(forgery)).toThrow()
    }
  })

  it('rejects caller-supplied derived fields and malformed digests before building', () => {
    expect(() =>
      buildLeaderboardAcquisitionManifest({
        ...input(),
        caller_limited: false,
      } as BuildLeaderboardAcquisitionManifestInput)
    ).toThrow('Unrecognized key')

    const uppercase = input()
    uppercase.source_pages[0] = {
      ...uppercase.source_pages[0],
      request_sha256: 'A'.repeat(64),
    }
    expect(() => buildLeaderboardAcquisitionManifest(uppercase)).toThrow('lowercase SHA-256')
  })

  it('hashes the exact canonical manifest bytes and changes on evidence mutations', () => {
    const built = buildLeaderboardAcquisitionManifest(input())
    const byteHash = createHash('sha256').update(built.canonicalJson, 'utf8').digest('hex')
    expect(built.sourceRunId).toBe(byteHash)
    expect(JSON.parse(built.canonicalJson)).toEqual(built.manifest)

    const mutations: BuildLeaderboardAcquisitionManifestInput[] = [
      input({ source: { ...input().source, slug: 'binance_spot' } }),
      (() => {
        const changed = input()
        changed.source_pages[0] = { ...changed.source_pages[0], http_status: 201 }
        return changed
      })(),
      input({ termination_reason: 'degenerate_page' }),
    ]
    for (const mutation of mutations) {
      expect(buildLeaderboardAcquisitionManifest(mutation).sourceRunId).not.toBe(built.sourceRunId)
    }
  })

  it('pins the complete v2 manifest contract to a golden sourceRunId', () => {
    expect(buildLeaderboardAcquisitionManifest(input()).sourceRunId).toBe(
      '4cfa2a9bed73e846f36242344f11bb1e322215d98c91f978dd35a6787360340f'
    )
  })

  it('builds an additive v3 manifest with physical attempt identity in the canonical body', () => {
    const built = buildLeaderboardAcquisitionManifestV3(v3Input())

    expect(built.manifest).toMatchObject({
      data_contract: LEADERBOARD_ACQUISITION_MANIFEST_V3_CONTRACT,
      acquisition_attempt: {
        binding_contract: LEADERBOARD_ACQUISITION_ATTEMPT_BINDING_CONTRACT,
        attempt_id: '00000000-0000-4000-8000-000000000001',
        attempt_seq: 41,
      },
    })
    expect(JSON.parse(built.canonicalJson)).toEqual(built.manifest)
    expect(createHash('sha256').update(built.canonicalJson, 'utf8').digest('hex')).toBe(
      built.sourceRunId
    )
    expect(buildLeaderboardAcquisitionManifest(input()).manifest).not.toHaveProperty(
      'acquisition_attempt'
    )
  })

  describe('identity evidence (#772)', () => {
    const roster = { success: true, code: 0, data: { traders: [{ uid: '82064252' }] } }
    const identityEvidence = (payload: unknown = roster) => ({
      kind: 'uid_roster' as const,
      raw_page: {
        pageIndex: 1,
        payload,
        url: 'https://www.mexc.com/api/platform/futures/copyFutures/api/v1/traders/ai',
        fetchedAt: '2026-07-20T00:00:03.000Z',
      },
      request_sha256: REQUEST_SHA_3,
      http_status: 200,
    })

    it('records the response by hash in the canonical body', () => {
      const plain = buildLeaderboardAcquisitionManifestV3(v3Input())
      const built = buildLeaderboardAcquisitionManifestV3(
        v3Input({ identity_evidence: identityEvidence() })
      )

      expect(plain.manifest).not.toHaveProperty('identity_evidence')
      expect(built.manifest.identity_evidence).toEqual({
        data_contract: LEADERBOARD_IDENTITY_EVIDENCE_CONTRACT,
        kind: 'uid_roster',
        url: 'https://www.mexc.com/api/platform/futures/copyFutures/api/v1/traders/ai',
        fetched_at: '2026-07-20T00:00:03.000Z',
        payload: {
          serialization_contract: 'arena.strict-canonical-json@1',
          sha256: strictCanonicalSha256(roster),
        },
        request_sha256: REQUEST_SHA_3,
        http_status: 200,
      })
      // The evidence is part of the source-run identity, and so is its payload.
      expect(built.sourceRunId).not.toBe(plain.sourceRunId)
      const otherRoster = { ...roster, data: { traders: [] } }
      expect(
        buildLeaderboardAcquisitionManifestV3(
          v3Input({ identity_evidence: identityEvidence(otherRoster) })
        ).sourceRunId
      ).not.toBe(built.sourceRunId)
      // Everything the board evidence asserts is unchanged.
      const { identity_evidence: _evidence, ...boardBody } = built.manifest
      expect(boardBody).toEqual(plain.manifest)
      expect(parseLeaderboardAcquisitionManifestV3(JSON.parse(built.canonicalJson))).toEqual(
        built.manifest
      )
    })

    it('a replay that hands back the recorded block rebuilds the same manifest', () => {
      const built = buildLeaderboardAcquisitionManifestV3(
        v3Input({ identity_evidence: identityEvidence() })
      )
      const replayed = buildLeaderboardAcquisitionManifestV3(
        v3Input({ identity_evidence: { recorded: built.manifest.identity_evidence! } })
      )
      expect(replayed.canonicalJson).toBe(built.canonicalJson)
      expect(replayed.sourceRunId).toBe(built.sourceRunId)
    })

    it('refuses an answer that is not a success response or carries unknown fields', () => {
      for (const httpStatus of [199, 300, 403, 500]) {
        expect(() =>
          buildLeaderboardAcquisitionManifestV3(
            v3Input({ identity_evidence: { ...identityEvidence(), http_status: httpStatus } })
          )
        ).toThrow()
      }
      const built = buildLeaderboardAcquisitionManifestV3(
        v3Input({ identity_evidence: identityEvidence() })
      )
      expect(() =>
        parseLeaderboardAcquisitionManifestV3({
          ...built.manifest,
          identity_evidence: { ...built.manifest.identity_evidence, uids: ['82064252'] },
        })
      ).toThrow()
      // The older contracts have no such block.
      expect(() =>
        parseLeaderboardAcquisitionManifest({
          ...buildLeaderboardAcquisitionManifest(input()).manifest,
          identity_evidence: built.manifest.identity_evidence,
        })
      ).toThrow()
    })
  })

  it('makes attempt id and sequence part of source-run identity while staying deterministic', () => {
    const first = buildLeaderboardAcquisitionManifestV3(v3Input())
    const same = buildLeaderboardAcquisitionManifestV3(v3Input())
    const differentId = buildLeaderboardAcquisitionManifestV3(
      v3Input({
        acquisition_attempt: {
          ...v3Input().acquisition_attempt,
          attempt_id: '00000000-0000-4000-8000-000000000002',
        },
      })
    )
    const differentSeq = buildLeaderboardAcquisitionManifestV3(
      v3Input({
        acquisition_attempt: { ...v3Input().acquisition_attempt, attempt_seq: 42 },
      })
    )

    expect(same.sourceRunId).toBe(first.sourceRunId)
    expect(differentId.sourceRunId).not.toBe(first.sourceRunId)
    expect(differentSeq.sourceRunId).not.toBe(first.sourceRunId)
  })

  it.each([
    [
      'missing binding',
      (() => {
        const { acquisition_attempt: _binding, ...missing } = v3Input()
        return missing
      })(),
    ],
    [
      'wrong binding contract',
      v3Input({
        acquisition_attempt: {
          ...v3Input().acquisition_attempt,
          binding_contract: 'arena.ingest.leaderboard-acquisition-attempt-binding@2',
        } as BuildLeaderboardAcquisitionManifestV3Input['acquisition_attempt'],
      }),
    ],
    [
      'non-canonical UUID',
      v3Input({
        acquisition_attempt: {
          ...v3Input().acquisition_attempt,
          attempt_id: 'ABCDEFAB-0000-4000-8000-000000000001',
        },
      }),
    ],
    [
      'UUID without a version or RFC variant',
      v3Input({
        acquisition_attempt: {
          ...v3Input().acquisition_attempt,
          attempt_id: '00000000-0000-0000-0000-000000000001',
        },
      }),
    ],
    [
      'zero sequence',
      v3Input({
        acquisition_attempt: { ...v3Input().acquisition_attempt, attempt_seq: 0 },
      }),
    ],
    [
      'unsafe sequence',
      v3Input({
        acquisition_attempt: {
          ...v3Input().acquisition_attempt,
          attempt_seq: Number.MAX_SAFE_INTEGER + 1,
        },
      }),
    ],
    [
      'extra binding field',
      v3Input({
        acquisition_attempt: {
          ...v3Input().acquisition_attempt,
          unexpected: true,
        } as BuildLeaderboardAcquisitionManifestV3Input['acquisition_attempt'],
      }),
    ],
  ])('rejects v3 %s', (_label, candidate) => {
    expect(() =>
      buildLeaderboardAcquisitionManifestV3(candidate as BuildLeaderboardAcquisitionManifestV3Input)
    ).toThrow()
  })

  it('keeps v2 and v3 parsing explicit at trust boundaries', () => {
    const v2 = buildLeaderboardAcquisitionManifest(input()).manifest
    const v3 = buildLeaderboardAcquisitionManifestV3(v3Input()).manifest
    const v4 = buildLeaderboardAcquisitionManifestV4(v4Input()).manifest

    expect(parseLeaderboardAcquisitionManifest(v2)).toEqual(v2)
    expect(parseLeaderboardAcquisitionManifestV3(v3)).toEqual(v3)
    expect(parseLeaderboardAcquisitionManifestV4(v4)).toEqual(v4)
    expect(() => parseLeaderboardAcquisitionManifest(v3)).toThrow()
    expect(() => parseLeaderboardAcquisitionManifest(v4)).toThrow()
    expect(() => parseLeaderboardAcquisitionManifestV3(v2)).toThrow()
    expect(() => parseLeaderboardAcquisitionManifestV3(v4)).toThrow()
    expect(() => parseLeaderboardAcquisitionManifestV4(v2)).toThrow()
    expect(() => parseLeaderboardAcquisitionManifestV4(v3)).toThrow()
  })

  it('builds exact two-partition numeric evidence without inventing a global upstream rank', () => {
    const candidate = v4Input()
    const built = buildLeaderboardAcquisitionManifestV4(candidate)

    expect(built.manifest).toMatchObject({
      data_contract: LEADERBOARD_ACQUISITION_MANIFEST_V4_CONTRACT,
      termination_reason: 'reported_population_reached',
      population: {
        observed_row_count: 24,
        accepted_population: 24,
        rejected_row_count: 0,
        deduplicated_row_count: 0,
        reports: {
          population: { state: 'consistent', value: 24 },
          page_count: { state: 'unknown', value: null },
        },
      },
      assessment: { acquisition_state: 'complete', population_state: 'verified' },
      pagination_topology: {
        kind: 'partitioned_numeric',
        aggregation_contract: LEADERBOARD_PARTITIONED_NUMERIC_AGGREGATION_CONTRACT,
        rank_scope: 'partition_local_concatenated_for_storage',
        expected_partition_ids: ['futures_grid', 'futures_martingale'],
      },
    })
    expect(
      built.manifest.source_pages.map((page) => ({
        stored_page_index: page.stored_page_index,
        pagination_position: page.pagination_position,
      }))
    ).toEqual([
      {
        stored_page_index: 1,
        pagination_position: {
          kind: 'partitioned_page_index',
          partition_ordinal: 1,
          partition_id: 'futures_grid',
          request_page_index: 1,
        },
      },
      {
        stored_page_index: 2,
        pagination_position: {
          kind: 'partitioned_page_index',
          partition_ordinal: 1,
          partition_id: 'futures_grid',
          request_page_index: 2,
        },
      },
      {
        stored_page_index: 3,
        pagination_position: {
          kind: 'partitioned_page_index',
          partition_ordinal: 2,
          partition_id: 'futures_martingale',
          request_page_index: 1,
        },
      },
    ])
    expect(
      built.manifest.pagination_topology.partitions.map((partition) => ({
        partition_id: partition.partition_id,
        observed_row_count: partition.observed_row_count,
        population: partition.reports.population,
        assessment: partition.assessment,
      }))
    ).toEqual([
      {
        partition_id: 'futures_grid',
        observed_row_count: 21,
        population: { state: 'consistent', value: 21 },
        assessment: { acquisition_state: 'complete', population_state: 'verified' },
      },
      {
        partition_id: 'futures_martingale',
        observed_row_count: 3,
        population: { state: 'consistent', value: 3 },
        assessment: { acquisition_state: 'complete', population_state: 'verified' },
      },
    ])
    expect(candidate.source_pages[0]!.raw_page.payload).not.toHaveProperty('data_contract')
    expect(candidate.parse_pages[0]!.payload).toMatchObject({
      data_contract: LEADERBOARD_PARTITIONED_NUMERIC_PARSER_PAGE_CONTRACT,
      partition_id: 'futures_grid',
      request_page_index: 1,
      request_page_size: 20,
      payload: candidate.source_pages[0]!.raw_page.payload,
    })
    expect(built.manifest.parser_input.sha256).toBe(strictCanonicalSha256(candidate.parse_pages))
    expect(JSON.parse(built.canonicalJson)).toEqual(built.manifest)
    expect(createHash('sha256').update(built.canonicalJson, 'utf8').digest('hex')).toBe(
      built.sourceRunId
    )
  })

  it('rejects partitioned parser pages that cannot be reconstructed from exact source bytes', () => {
    const candidate = v4Input()
    candidate.parse_pages[2] = {
      ...candidate.parse_pages[2]!,
      payload: {
        ...(candidate.parse_pages[2]!.payload as Record<string, unknown>),
        partition_id: 'futures_grid',
      },
    }

    expect(() => buildLeaderboardAcquisitionManifestV4(candidate)).toThrow(
      'partitioned projection parser page does not match its exact source-page binding'
    )
  })

  it('rejects incomplete, reordered, or overlapping partition topology', () => {
    const missing = v4Input()
    missing.pagination_topology.partitions.pop()

    const reordered = v4Input()
    reordered.source.configured_partition_ids.reverse()

    const overlapping = v4Input()
    overlapping.pagination_topology.partitions[1]!.source_page_ordinals = [2, 3]

    const interleaved = v4Input()
    interleaved.pagination_topology.partitions[0]!.source_page_ordinals = [1, 3]
    interleaved.pagination_topology.partitions[1]!.source_page_ordinals = [2]

    for (const candidate of [missing, reordered, overlapping, interleaved]) {
      expect(() => buildLeaderboardAcquisitionManifestV4(candidate)).toThrow()
    }
  })

  it('rejects a parser projection that omits any source page containing rows', () => {
    const candidate = v4Input()
    candidate.parser_transformation.source_page_ordinals = [1, 3]
    candidate.parser_transformation.page_bindings = [
      candidate.parser_transformation.page_bindings[0]!,
      candidate.parser_transformation.page_bindings[2]!,
    ]
    candidate.parse_pages = [candidate.parse_pages[0]!, candidate.parse_pages[2]!]
    candidate.pagination_topology.partitions[0]!.parser_page_ordinals = [1]
    candidate.pagination_topology.partitions[1]!.parser_page_ordinals = [2]

    expect(() => buildLeaderboardAcquisitionManifestV4(candidate)).toThrow(
      'partitioned projection must include every source page that contains rows'
    )
  })

  it('rejects local page, partition identity, report-sum, and rank-scope forgeries', () => {
    const manifest = buildLeaderboardAcquisitionManifestV4(v4Input()).manifest
    type Forgery = {
      source_pages: Array<{ pagination_position: { request_page_index: number } }>
      parser_input: {
        transformation: { page_bindings: Array<{ partition_id: string }> }
      }
      population: { reports: { population: { value: number | null } } }
      pagination_topology: {
        rank_scope: string
        partitions: Array<{ parser_page_ordinals: number[] }>
      }
      source: { configured_partition_ids: string[] }
    }
    const clone = () => JSON.parse(JSON.stringify(manifest)) as Forgery
    const forgeries: unknown[] = []

    const localPage = clone()
    localPage.source_pages[2].pagination_position.request_page_index = 2
    forgeries.push(localPage)

    const partitionIdentity = clone()
    partitionIdentity.parser_input.transformation.page_bindings[2].partition_id = 'futures_grid'
    forgeries.push(partitionIdentity)

    const reportSum = clone()
    reportSum.population.reports.population.value = 21
    forgeries.push(reportSum)

    const rankScope = clone()
    rankScope.pagination_topology.rank_scope = 'global_rank'
    forgeries.push(rankScope)

    const parserOrdinal = clone()
    parserOrdinal.pagination_topology.partitions[1].parser_page_ordinals = [2]
    forgeries.push(parserOrdinal)

    const sourceConfiguration = clone()
    sourceConfiguration.source.configured_partition_ids = [
      'futures_grid',
      'futures_grid_martingale_renamed',
    ]
    forgeries.push(sourceConfiguration)

    for (const forgery of forgeries) {
      expect(() => parseLeaderboardAcquisitionManifestV4(forgery)).toThrow()
    }
  })

  it('requires zero rejection and deduplication and derives top-level termination', () => {
    expect(() =>
      buildLeaderboardAcquisitionManifestV4(
        v4Input({ accepted_population: 23, rejected_row_count: 1 })
      )
    ).toThrow('requires zero rejected and deduplicated source rows')
    expect(() =>
      buildLeaderboardAcquisitionManifestV4(v4Input({ accepted_population: 23 }))
    ).toThrow('requires zero rejected and deduplicated source rows')
    expect(() =>
      buildLeaderboardAcquisitionManifestV4(v4Input({ termination_reason: 'caller_limit' }))
    ).toThrow('partitioned termination reason conflicts with its partition evidence')
  })

  it('reports partition aggregate overflow as a validation error', () => {
    const manifest = JSON.parse(
      JSON.stringify(buildLeaderboardAcquisitionManifestV4(v4Input()).manifest)
    ) as {
      pagination_topology: {
        partitions: Array<{ reports: { population: { value: number | null } } }>
      }
    }
    for (const partition of manifest.pagination_topology.partitions) {
      partition.reports.population.value = Number.MAX_SAFE_INTEGER
    }

    let thrown: unknown
    try {
      parseLeaderboardAcquisitionManifestV4(manifest)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toMatchObject({ name: 'ZodError' })
  })

  it('includes the partition contract and attempt in deterministic v4 source-run identity', () => {
    const first = buildLeaderboardAcquisitionManifestV4(v4Input())
    const same = buildLeaderboardAcquisitionManifestV4(v4Input())
    const nextAttempt = buildLeaderboardAcquisitionManifestV4(
      v4Input({
        acquisition_attempt: {
          ...v4Input().acquisition_attempt,
          attempt_seq: 45,
        },
      })
    )

    expect(same.sourceRunId).toBe(first.sourceRunId)
    expect(nextAttempt.sourceRunId).not.toBe(first.sourceRunId)
  })

  it('pins the complete v3 attempt-bound contract to a golden sourceRunId', () => {
    expect(buildLeaderboardAcquisitionManifestV3(v3Input()).sourceRunId).toBe(
      '099dab8260a927905dc7e3b0cf24878ee4a21a2f262105fb2809c6f0c6ef1702'
    )
  })
})
