/**
 * #1033: a published ROI is labelled as computed by Arena only when the
 * source's board contract has no ROI and its profile contract declares ROI as
 * a registered derivation. Everything else is NULL.
 */

import {
  derivedRoiBasis,
  publishedRoiBasis,
  registrySlugDerivedRoiBasis,
  ROI_BASIS_BY_DERIVATION,
  roiBasisBySource,
  type RoiBasisRegistries,
} from '../roi-basis'

type Board = ReturnType<RoiBasisRegistries['boardContract']>
type Profile = ReturnType<RoiBasisRegistries['profileContract']>

const board = (...metrics: string[]): Board =>
  ({ fields: metrics.map((metric) => ({ metric })) }) as unknown as Board
const derivedProfile = (derivation: string): Profile =>
  ({ metrics: { roi: { endpoint: 'bundle', derivation } } }) as unknown as Profile
const fieldProfile: Profile = {
  metrics: { roi: { endpoint: 'detail', path: ['data', 'roi'], transform: 'identity' } },
} as unknown as Profile

function registries(
  boards: Record<string, Board>,
  profiles: Record<string, Profile>,
  basisByDerivation: Record<string, string> = { 'alpha-roi@1': 'alpha_basis' }
): RoiBasisRegistries {
  return {
    boardContract: (slug) => boards[slug] ?? null,
    profileContract: (slug) => profiles[slug] ?? null,
    basisByDerivation,
  }
}

describe('registered contracts', () => {
  it('gtrade: the board has no ROI and the profile derives it', () => {
    expect(registrySlugDerivedRoiBasis('gtrade')).toBe('peak_open_collateral_usd')
    expect(derivedRoiBasis(['gtrade'])).toBe('peak_open_collateral_usd')
  })

  it('gmx: the board contract carries ROI, so it is never labelled (no exception)', () => {
    expect(registrySlugDerivedRoiBasis('gmx')).toBeNull()
  })

  it.each(['binance_futures', 'okx_futures', 'mexc_futures', 'bitfinex', 'hyperliquid'])(
    '%s publishes the exchange value or no ROI: NULL',
    (slug) => {
      expect(registrySlugDerivedRoiBasis(slug)).toBeNull()
    }
  )

  it('every labelled derivation is a registered one with a lower-case identifier', () => {
    expect(ROI_BASIS_BY_DERIVATION).toEqual({
      'gtrade-peak-open-collateral-roi@1': 'peak_open_collateral_usd',
    })
  })
})

describe('the two-condition rule', () => {
  it('board without ROI + derived profile ROI: labelled', () => {
    const r = registries({ a: board('pnl') }, { a: derivedProfile('alpha-roi@1') })
    expect(registrySlugDerivedRoiBasis('a', r)).toBe('alpha_basis')
  })

  it('board WITH its own ROI: NULL even though the profile declares a derivation', () => {
    const r = registries({ a: board('roi', 'pnl') }, { a: derivedProfile('alpha-roi@1') })
    expect(registrySlugDerivedRoiBasis('a', r)).toBeNull()
  })

  it('profile ROI read from a payload field (exchange value): NULL', () => {
    const r = registries({ a: board('pnl') }, { a: fieldProfile })
    expect(registrySlugDerivedRoiBasis('a', r)).toBeNull()
  })

  it('no board contract, no profile contract, or no profile ROI: NULL', () => {
    expect(
      registrySlugDerivedRoiBasis('a', registries({}, { a: derivedProfile('alpha-roi@1') }))
    ).toBeNull()
    expect(registrySlugDerivedRoiBasis('a', registries({ a: board('pnl') }, {}))).toBeNull()
    const noRoi = { metrics: {} } as unknown as Profile
    expect(
      registrySlugDerivedRoiBasis('a', registries({ a: board('pnl') }, { a: noRoi }))
    ).toBeNull()
  })

  it('a derivation without a basis label, or a malformed label: NULL', () => {
    const boards = { a: board('pnl') }
    const profiles = { a: derivedProfile('alpha-roi@2') }
    expect(registrySlugDerivedRoiBasis('a', registries(boards, profiles))).toBeNull()
    expect(
      registrySlugDerivedRoiBasis('a', registries(boards, profiles, { 'alpha-roi@2': 'Not OK' }))
    ).toBeNull()
  })
})

describe('a public source that groups several registry slugs', () => {
  const r = registries(
    { a: board('pnl'), b: board('pnl'), c: board('roi', 'pnl'), d: board('pnl') },
    {
      a: derivedProfile('alpha-roi@1'),
      b: derivedProfile('alpha-roi@1'),
      c: derivedProfile('alpha-roi@1'),
      d: derivedProfile('beta-roi@1'),
    },
    { 'alpha-roi@1': 'alpha_basis', 'beta-roi@1': 'beta_basis' }
  )

  it('is labelled only when every slug is, on the same basis', () => {
    expect(derivedRoiBasis(['a', 'b'], r)).toBe('alpha_basis')
    expect(derivedRoiBasis(['a', 'c'], r)).toBeNull() // one board carries ROI
    expect(derivedRoiBasis(['a', 'd'], r)).toBeNull() // two different bases
    expect(derivedRoiBasis([], r)).toBeNull()
  })

  it('maps only the labelled sources of a publication', () => {
    const map = roiBasisBySource(
      [
        { source: 'alpha', registry_slugs: ['a', 'b'] },
        { source: 'mixed', registry_slugs: ['a', 'c'] },
        { source: 'plain', registry_slugs: ['c'] },
      ],
      r
    )
    expect([...map]).toEqual([['alpha', 'alpha_basis']])
  })
})

describe('publishedRoiBasis', () => {
  it('never labels a row without an ROI', () => {
    expect(publishedRoiBasis(12.5, 'peak_open_collateral_usd')).toBe('peak_open_collateral_usd')
    expect(publishedRoiBasis(0, 'peak_open_collateral_usd')).toBe('peak_open_collateral_usd')
    expect(publishedRoiBasis(null, 'peak_open_collateral_usd')).toBeNull()
    expect(publishedRoiBasis(Number.NaN, 'peak_open_collateral_usd')).toBeNull()
    expect(publishedRoiBasis(12.5, null)).toBeNull()
  })
})
