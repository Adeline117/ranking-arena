import { isOnchainQualityCanonical, type OnchainQuality } from '@/lib/onchain-quality'

const canonical: OnchainQuality = {
  schemaVersion: 1,
  methodology: 'wallet-balance-delta-average-cost',
  methodologyVersion: '1.0.0',
  completeness: 'complete',
  priceQuality: 'historical_execution',
  scoreEligible: true,
  reasons: [],
  history: {
    requestedDays: 90,
    scanComplete: true,
    truncated: false,
    recordsFetched: 1000,
    txsFetched: 1000,
    swapsDecoded: 300,
  },
  pricing: { pricedTokens: 10, unpricedTokens: 0 },
}

describe('on-chain quality gate', () => {
  it('requires every canonical condition, not only scoreEligible=true', () => {
    expect(isOnchainQualityCanonical(canonical)).toBe(true)
    expect(isOnchainQualityCanonical({ ...canonical, completeness: 'partial' })).toBe(false)
    expect(
      isOnchainQualityCanonical({
        ...canonical,
        history: { ...canonical.history, requestedDays: 30 },
      })
    ).toBe(false)
    expect(
      isOnchainQualityCanonical({
        ...canonical,
        history: { ...canonical.history, truncated: true },
      })
    ).toBe(false)
  })
})
