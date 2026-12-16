import { readFileSync } from 'fs'
import { join } from 'path'
import {
  SOURCE_AVAILABILITY_FIELDS,
  SOURCE_FIELDS_NOT_PROVIDED,
  isFieldNotProvidedBySource,
} from '../source-field-availability'

function fixture(adapter: string, name: string): Record<string, any> {
  return JSON.parse(
    readFileSync(
      join(__dirname, '..', '..', 'ingest', 'adapters', adapter, '__tests__', 'fixtures', name),
      'utf8'
    )
  )
}

/** Every key path of a JSON document, arrays sampled in full. */
function keysOf(node: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(node)) {
    for (const item of node) keysOf(item, out)
  } else if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      out.add(key)
      keysOf(value, out)
    }
  }
  return out
}

describe('source field availability (#953)', () => {
  it('lists only known fields, without duplicates', () => {
    for (const [platform, fields] of Object.entries(SOURCE_FIELDS_NOT_PROVIDED)) {
      expect(new Set(fields).size).toBe(fields.length)
      for (const field of fields) {
        expect([platform, SOURCE_AVAILABILITY_FIELDS.includes(field)]).toEqual([platform, true])
      }
    }
  })

  it('answers false for a gap, an unassessed platform and an unknown field', () => {
    expect(isFieldNotProvidedBySource('binance_futures', 'sharpe_ratio')).toBe(true)
    // Gaps (the exchange returns the value): never labelled "not provided".
    expect(isFieldNotProvidedBySource('binance_futures', 'copiers')).toBe(false)
    expect(isFieldNotProvidedBySource('gateio', 'copiers')).toBe(false)
    expect(isFieldNotProvidedBySource('gateio', 'trades_count')).toBe(false)
    expect(isFieldNotProvidedBySource('bitget_futures', 'copiers')).toBe(false)
    expect(isFieldNotProvidedBySource('blofin', 'sortino_ratio')).toBe(false)
    expect(isFieldNotProvidedBySource('not_a_platform', 'sharpe_ratio')).toBe(false)
    expect(isFieldNotProvidedBySource('binance_futures', 'roi')).toBe(false)
    expect(isFieldNotProvidedBySource('toString', 'sharpe_ratio')).toBe(false)
  })

  describe('fixture evidence behind the entries', () => {
    it('binance: sharpRatio is one lifetime value, not a window value', () => {
      const detail = fixture('binance', 'detail.json').data.sharpRatio
      expect(fixture('binance', 'performance-7.json').data.sharpRatio).toBe(detail)
      expect(fixture('binance', 'performance-90.json').data.sharpRatio).toBe(detail)
      const spot7 = fixture('binance', 'profile-performance-spot-7D.json').data
      const spot90 = fixture('binance', 'profile-performance-spot-90D.json').data
      expect(spot7.sharpRatio).toBe(spot90.sharpRatio)
      // Spot: the win rate is the same for every window and no order count exists.
      expect(spot7.winRate).toBe(spot90.winRate)
      expect(spot90).not.toHaveProperty('totalOrder')
    })

    it('binance: the boards do carry the copier count (a gap, not a wall)', () => {
      const row = fixture('binance', 'leaderboard-p1.json').data.list[0]
      expect(typeof row.currentCopyCount).toBe('number')
    })

    it('toobit: the profile trade count is identical for 7/30/90 (lifetime)', () => {
      const counts = [7, 30, 90].map(
        (tf) => fixture('toobit', `profile-capture-${tf}.json`).detail.data.tradeCount
      )
      expect(new Set(counts).size).toBe(1)
    })

    it('bybit: leader-income has no per-window trade count', () => {
      const income = Object.keys(fixture('bybit-copytrade', 'leader-income.json').result)
      expect(income).toContain('cumTradeCount')
      expect(income.filter((key) => /^(seven|thirty|ninety)DayTradeCount/.test(key))).toEqual([])
    })

    it.each([
      [
        'bitget',
        ['profile-cycle-90.json', 'uta-performance-30.json', 'cfd-profile-capture-90.json'],
      ],
      ['bitunix', ['detail.json', 'statistic-30.json', 'trader-list-30d-p1.json']],
      ['htx', ['performance.json', 'base-info.json', 'rank-futures-p1.json']],
      ['okx', ['profile-bundle.json', 'board-page.json', 'board-capture-swap.json']],
      ['phemex', ['user-detail.json', 'recommend-p1.json']],
      ['btcc', ['gain-7.json', 'info.json', 'trader-page-p1.json']],
    ])('%s: no Sharpe or Sortino key in the recorded responses', (adapter, files) => {
      for (const file of files) {
        const risky = [...keysOf(fixture(adapter, file))].filter((key) =>
          /sharp|sortino/i.test(key)
        )
        expect([file, risky]).toEqual([file, []])
      }
    })

    it('gtrade: the leaderboard has no drawdown, risk ratio or copier key, but does carry a trade count', () => {
      const keys = [...keysOf(fixture('gtrade', 'leaderboard-all.json'))]
      expect(keys.filter((key) => /draw|mdd|sharp|sortino|copier|follow/i.test(key))).toEqual([])
      // The count is upstream (a publication gap), so trades_count stays unlisted.
      expect(keys).toContain('count')
      expect(isFieldNotProvidedBySource('gtrade', 'trades_count')).toBe(false)
      expect(isFieldNotProvidedBySource('gtrade', 'max_drawdown')).toBe(true)
    })

    it('okx: no drawdown or trade count key in the recorded responses', () => {
      for (const file of ['profile-bundle.json', 'board-page.json', 'board-capture-swap.json']) {
        const keys = [...keysOf(fixture('okx', file))].filter((key) =>
          /draw|mdd|retrac|trades?_?(count|num)|orders?_?(count|num)/i.test(key)
        )
        expect([file, keys]).toEqual([file, []])
      }
    })
  })
})
