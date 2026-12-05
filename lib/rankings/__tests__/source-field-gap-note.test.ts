import { SOURCE_FIELDS_NOT_PROVIDED } from '../source-field-availability'
import { sourceFieldGapNote } from '../source-field-gap-note'

describe('sourceFieldGapNote (#954)', () => {
  it('says "not provided" for a field the exchange never exposes', () => {
    expect(sourceFieldGapNote('okx_futures', 'max_drawdown')).toBe('not_provided')
    expect(sourceFieldGapNote('gmx', 'copiers')).toBe('not_provided')
  })

  it('says "not per window" where the exchange shows one lifetime value', () => {
    expect(sourceFieldGapNote('binance_futures', 'sharpe_ratio')).toBe('not_per_window')
    expect(sourceFieldGapNote('binance_spot', 'win_rate')).toBe('not_per_window')
    expect(sourceFieldGapNote('bybit', 'trades_count')).toBe('not_per_window')
  })

  it('explains nothing for a gap, an unassessed platform or a missing platform', () => {
    expect(sourceFieldGapNote('binance_futures', 'win_rate')).toBeNull()
    expect(sourceFieldGapNote('not_assessed', 'win_rate')).toBeNull()
    expect(sourceFieldGapNote(null, 'win_rate')).toBeNull()
  })

  it('matches a serving slug through its public alias', () => {
    expect(sourceFieldGapNote(['binance_web3_bsc', 'binance_web3'], 'max_drawdown')).toBe(
      'not_provided'
    )
    expect(sourceFieldGapNote(['binance_web3_bsc'], 'max_drawdown')).toBeNull()
    expect(sourceFieldGapNote([], 'max_drawdown')).toBeNull()
  })

  it('only calls a field lifetime-only when the matrix lists it as not provided', () => {
    // A lifetime-only entry that the matrix no longer lists must not surface.
    for (const [platform, fields] of Object.entries(SOURCE_FIELDS_NOT_PROVIDED)) {
      for (const field of fields) {
        expect(sourceFieldGapNote(platform, field)).not.toBeNull()
      }
    }
    expect(sourceFieldGapNote('bybit', 'win_rate')).toBeNull()
  })
})
