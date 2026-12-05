import { leaderboardAcquisitionFailureFacts } from '../acquisition-manifest'

type Manifest = Parameters<typeof leaderboardAcquisitionFailureFacts>[0]

function page(total: number | null, pageCount: number | null, httpStatus: number | null = 200) {
  return {
    http_status: httpStatus,
    source_reports: {
      population: total === null ? { state: 'not_reported' } : { state: 'reported', value: total },
      page_count:
        pageCount === null ? { state: 'not_reported' } : { state: 'reported', value: pageCount },
    },
  }
}

function manifest(overrides: Record<string, unknown>): Manifest {
  return {
    capture_evidence_state: 'verified',
    termination_reason: 'short_page',
    source_pages: [],
    population: {
      observed_row_count: 511,
      accepted_population: 511,
      rejected_row_count: 0,
      deduplicated_row_count: 0,
    },
    ...overrides,
  } as unknown as Manifest
}

describe('leaderboardAcquisitionFailureFacts (#940)', () => {
  it('names a reported total that moved while the board was paged (gate_futures 30d shape)', () => {
    expect(
      leaderboardAcquisitionFailureFacts(
        manifest({ source_pages: [page(517, 44), page(516, 43), page(511, 43)] })
      )
    ).toEqual([
      'termination=short_page',
      'pages=3',
      'reported total varies 511..517',
      'reported page count varies 43..44',
      'rows observed=511, accepted=511, rejected=0, deduplicated=0',
    ])
  })

  it('names an upstream failure and the pages that carried no report', () => {
    expect(
      leaderboardAcquisitionFailureFacts(
        manifest({
          capture_evidence_state: 'unavailable',
          termination_reason: 'upstream_error',
          source_pages: [page(120, 10), page(null, null, 502)],
        })
      )
    ).toEqual([
      'capture evidence unavailable',
      'termination=upstream_error',
      'pages=2',
      'pages without a 2xx status=1',
      'reported total=120 on 1/2 pages',
      'reported page count=10 on 1/2 pages',
      'rows observed=511, accepted=511, rejected=0, deduplicated=0',
    ])
  })

  it('returns nothing rather than throw on a manifest it cannot read', () => {
    expect(leaderboardAcquisitionFailureFacts({} as unknown as Manifest)).toEqual([])
  })
})
