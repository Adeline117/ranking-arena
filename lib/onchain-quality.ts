/**
 * Shared contract for wallet metrics reconstructed from public chain activity.
 * This module is deliberately dependency-free so ingest, scoring boundaries,
 * and client UI all enforce the same canonical-data gate.
 */

export const ONCHAIN_METHODOLOGY = 'wallet-balance-delta-average-cost' as const
export const ONCHAIN_METHODOLOGY_VERSION = '1.0.0' as const
export const ONCHAIN_QUALITY_SCHEMA_VERSION = 1 as const
export const MIN_ONCHAIN_SCORE_HISTORY_DAYS = 90

export type OnchainQualityReason =
  | 'opening_inventory_unknown'
  | 'history_scan_not_proven_complete'
  | 'historical_native_quote_not_execution_priced'
  | 'generic_balance_delta_decoder'
  | 'internal_transfer_coverage_unknown'

export interface OnchainQuality {
  schemaVersion: typeof ONCHAIN_QUALITY_SCHEMA_VERSION
  methodology: typeof ONCHAIN_METHODOLOGY
  methodologyVersion: typeof ONCHAIN_METHODOLOGY_VERSION
  completeness: 'partial' | 'complete'
  priceQuality: 'non_historical_approx' | 'historical_execution'
  scoreEligible: boolean
  reasons: OnchainQualityReason[]
  history: {
    requestedDays: number
    scanComplete: boolean | null
    truncated: boolean | null
    recordsFetched: number
    txsFetched: number | null
    swapsDecoded: number
  }
  pricing: { pricedTokens: number; unpricedTokens: number }
}

/** A boolean flag alone can never promote an incomplete methodology. */
export function isOnchainQualityCanonical(q: OnchainQuality): boolean {
  return (
    q.scoreEligible &&
    q.completeness === 'complete' &&
    q.priceQuality === 'historical_execution' &&
    q.history.requestedDays >= MIN_ONCHAIN_SCORE_HISTORY_DAYS &&
    q.history.scanComplete === true &&
    q.history.truncated === false &&
    q.reasons.length === 0
  )
}
