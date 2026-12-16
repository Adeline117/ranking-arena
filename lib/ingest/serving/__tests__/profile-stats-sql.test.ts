import {
  BOARD_COPIER_COUNT_KEEP_HOURS,
  BOARD_EVIDENCED_KEEP_HOURS,
  PROFILE_STATS_UPSERT_SQL,
} from '../profile-stats-sql'

/**
 * Static guard for the profile stats upsert. The executable proof against a
 * real PostgreSQL 17 cluster is
 * supabase/migrations/__tests__/profile-acquisition-evidence.pg17.sh.
 */
describe('PROFILE_STATS_UPSERT_SQL board-attested copier count (#1057)', () => {
  const clause = (() => {
    const start = PROFILE_STATS_UPSERT_SQL.indexOf('copier_count = CASE')
    const end = PROFILE_STATS_UPSERT_SQL.indexOf('END,', start)
    return PROFILE_STATS_UPSERT_SQL.slice(start, end)
  })()

  it('keeps the stored value only while the board evidence lists it', () => {
    expect(clause).toContain(
      "'copier_count' = ANY (COALESCE(arena.trader_stats.evidence_metrics, ARRAY[]::text[]))"
    )
    expect(clause).toContain('THEN arena.trader_stats.copier_count')
    expect(clause).toContain('ELSE EXCLUDED.copier_count')
  })

  it('bounds the kept value by the age of the board RAW', () => {
    expect(clause).toContain('board_raw.id = arena.trader_stats.evidence_raw_object_id')
    expect(clause).toContain(`> EXCLUDED.as_of - interval '${BOARD_COPIER_COUNT_KEEP_HOURS} hours'`)
  })

  it('lets a profile capture that attests the copier count write its own value', () => {
    expect(clause).toContain('NOT ($21::bigint IS NOT NULL')
    expect(clause).toContain("'copier_count' = ANY (COALESCE($22::text[], ARRAY[]::text[]))")
  })

  it('has no template expression left in the statement text', () => {
    // The PG17 proofs extract the statement text and substitute only the
    // epoch key, so no other template expression may appear in it.
    expect(PROFILE_STATS_UPSERT_SQL).not.toContain('${')
  })

  it('changes no other column to a retained value', () => {
    for (const column of ['roi', 'pnl', 'copier_pnl', 'aum', 'volume']) {
      expect(PROFILE_STATS_UPSERT_SQL).toMatch(new RegExp(`${column} = EXCLUDED\\.${column}\\b`))
    }
  })
})

describe('PROFILE_STATS_UPSERT_SQL board-attested window metrics (#1399)', () => {
  const clauseOf = (column: string) => {
    const start = PROFILE_STATS_UPSERT_SQL.indexOf(`${column} = CASE`)
    expect(start).toBeGreaterThan(-1)
    const next = PROFILE_STATS_UPSERT_SQL.indexOf(
      ',\n           ',
      PROFILE_STATS_UPSERT_SQL.indexOf(`ELSE EXCLUDED.${column}`, start)
    )
    return PROFILE_STATS_UPSERT_SQL.slice(start, next)
  }

  it.each(['sharpe', 'mdd', 'win_rate', 'total_positions'])(
    '%s keeps a recent board-attested value the profile does not attest',
    (column) => {
      const clause = clauseOf(column)
      expect(clause).toContain(
        `'${column}' = ANY (COALESCE(arena.trader_stats.evidence_metrics, ARRAY[]::text[]))`
      )
      expect(clause).toContain(`'${column}' = ANY (COALESCE($22::text[], ARRAY[]::text[]))`)
      expect(clause).toContain(`> EXCLUDED.as_of - interval '${BOARD_EVIDENCED_KEEP_HOURS} hours'`)
      expect(clause).toContain(`THEN arena.trader_stats.${column}`)
      expect(clause).toContain(`ELSE EXCLUDED.${column}`)
    }
  )

  it('takes win_positions from the same source as total_positions (review of #1405)', () => {
    const start = PROFILE_STATS_UPSERT_SQL.indexOf('win_positions = CASE')
    const clause = PROFILE_STATS_UPSERT_SQL.slice(
      start,
      PROFILE_STATS_UPSERT_SQL.indexOf('ELSE EXCLUDED.win_positions', start)
    )
    expect(
      clause.startsWith('win_positions = CASE WHEN $20 THEN arena.trader_stats.win_positions')
    ).toBe(true)
    expect(clause).toContain(
      "'total_positions' = ANY (COALESCE(arena.trader_stats.evidence_metrics, ARRAY[]::text[]))"
    )
    expect(clause).toContain('THEN arena.trader_stats.win_positions')
  })

  it('keeps the partial-fill retention of win_rate and total_positions first', () => {
    expect(
      clauseOf('win_rate').startsWith(
        'win_rate = CASE WHEN $20 THEN arena.trader_stats.win_rate ELSE CASE'
      )
    ).toBe(true)
    expect(
      clauseOf('total_positions').startsWith(
        'total_positions = CASE WHEN $20 THEN arena.trader_stats.total_positions ELSE CASE'
      )
    ).toBe(true)
  })
})
