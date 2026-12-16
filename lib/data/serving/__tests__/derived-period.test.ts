import { derivedPublicSources } from '../derived-period'
import type { TfAvailability } from '../types'

function cap(
  tf: [TfAvailability, TfAvailability, TfAvailability],
  publicSource: string | null | undefined
) {
  return { timeframes: { '7': tf[0], '30': tf[1], '90': tf[2] }, publicSource }
}

const matrix = {
  okx_futures: cap(['derived', 'derived', 'native'], 'okx_futures'),
  okx_spot: cap(['derived', 'derived', 'native'], 'okx_spot'),
  btcc_futures: cap(['derived', 'native', 'derived'], 'btcc'),
  mexc_futures: cap(['native', 'derived', 'derived'], 'mexc'),
  bitget_bots: cap(['derived', 'native', 'native'], 'bitget_bot'),
  binance_futures: cap(['native', 'native', 'native'], 'binance_futures'),
}

describe('derivedPublicSources', () => {
  it('lists the public names whose period is derived, per window', () => {
    expect([...derivedPublicSources(matrix, '7D')].sort()).toEqual([
      'bitget_bot',
      'btcc',
      'okx_futures',
      'okx_spot',
    ])
    expect([...derivedPublicSources(matrix, '30D')].sort()).toEqual([
      'mexc',
      'okx_futures',
      'okx_spot',
    ])
    expect([...derivedPublicSources(matrix, '90D')].sort()).toEqual(['btcc', 'mexc'])
  })

  it('accepts the window in either case', () => {
    expect(derivedPublicSources(matrix, '90d')).toEqual(derivedPublicSources(matrix, '90D'))
  })

  it('marks a public name derived when any of its slugs is derived', () => {
    const shared = {
      gate_futures: cap(['native', 'native', 'native'], 'gate'),
      gate_futures_v2: cap(['native', 'native', 'derived'], 'gate'),
    }
    expect(derivedPublicSources(shared, '90D').has('gate')).toBe(true)
    expect(derivedPublicSources(shared, '30D').has('gate')).toBe(false)
  })

  it('skips a slug without a known public name instead of guessing from the slug', () => {
    const unknown = {
      btcc_futures: cap(['derived', 'native', 'derived'], null),
      mexc_futures: cap(['native', 'derived', 'derived'], undefined),
      xt_futures: cap(['derived', 'native', 'native'], '  '),
    }
    expect(derivedPublicSources(unknown, '7D').size).toBe(0)
    expect(derivedPublicSources(unknown, '90D').size).toBe(0)
  })

  it('derives nothing for a composite or unknown window', () => {
    for (const window of ['composite', 'COMPOSITE', '1D', '', null, undefined]) {
      expect(derivedPublicSources(matrix, window).size).toBe(0)
    }
  })

  it('derives nothing from an empty or missing matrix', () => {
    expect(derivedPublicSources({}, '7D').size).toBe(0)
    expect(derivedPublicSources(null, '7D').size).toBe(0)
    expect(derivedPublicSources(undefined, '7D').size).toBe(0)
  })
})
