import type {
  CanonicalPositionHistorySourceFact,
  PositionHistoryCandidateInspection,
  ReviewedPositionHistorySourceFactContract,
} from '../../position-history-source-facts'
import { BITGET_POSITION_HISTORY_TERMINAL_VERIFIER_CONTRACT } from './history-terminal'

export const BITGET_POSITION_HISTORY_SOURCE_FACT_CONTRACT =
  'arena.ingest.position-history-source-facts.bitget.position_history@1' as const

function canonicalIdentity(value: unknown): string | null {
  if (typeof value === 'string') {
    return value.length > 0 && value.trim() === value ? value : null
  }
  return Number.isSafeInteger(value) && Number(value) >= 0 ? String(value) : null
}

function canonicalText(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) return null
  return value
}

function numericEvidence(
  value: unknown
): Readonly<{ value: number | null; scalar: string | null }> {
  if (value === null || value === undefined) return { value: null, scalar: null }
  if (typeof value !== 'number' && typeof value !== 'string') {
    return { value: null, scalar: null }
  }
  if (typeof value === 'string' && (value.length === 0 || value.trim() !== value)) {
    return { value: null, scalar: null }
  }
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return { value: null, scalar: null }
  return {
    value: Object.is(parsed, -0) ? 0 : parsed,
    scalar: typeof value === 'string' ? value : Object.is(value, -0) ? '0' : String(value),
  }
}

/** Bitget uses closeTime 0 as an open/unfinished sentinel; only a positive ms epoch closes. */
function positiveEpochEvidence(value: unknown): Readonly<{ iso: string; scalar: string }> | null {
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    (typeof value === 'string' && (value.length === 0 || value.trim() !== value))
  ) {
    return null
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return null
  try {
    return {
      iso: new Date(parsed).toISOString(),
      scalar: typeof value === 'string' ? value : String(value),
    }
  } catch {
    return null
  }
}

/**
 * `position`: 1 = long (多仓), 2 = short (空仓) — the same reviewed field and
 * mapping as `parseBitgetPositionHistory`. Any other marker is not a fact.
 */
function bitgetSide(value: unknown): 'long' | 'short' | null {
  if (value === 1 || value === '1') return 'long'
  if (value === 2 || value === '2') return 'short'
  return null
}

/** Same precedence as `parseBitgetPositionHistory`, so ledger and parser agree. */
function bitgetSymbol(raw: Readonly<Record<string, unknown>>): string | null {
  for (const field of ['symbolDisplayName', 'productCode', 'symbolId'] as const) {
    const value = raw[field]
    if (value !== null && value !== undefined) return canonicalText(value)
  }
  return null
}

function inspectBitgetPositionHistoryCandidate(input: {
  readonly rawCandidate: Readonly<Record<string, unknown>>
  readonly exchangeTraderId: string
}): PositionHistoryCandidateInspection {
  const raw = input.rawCandidate
  const orderNo = canonicalIdentity(raw.orderNo)
  const symbol = bitgetSymbol(raw)
  const side = bitgetSide(raw.position)
  const openedAt = positiveEpochEvidence(raw.openTime)
  const closedAt = positiveEpochEvidence(raw.closeTime)
  if (
    orderNo === null ||
    symbol === null ||
    side === null ||
    openedAt === null ||
    closedAt === null ||
    Date.parse(closedAt.iso) < Date.parse(openedAt.iso)
  ) {
    return { state: 'unavailable', reason: 'bitget_source_fact_identity_or_lifecycle_invalid' }
  }

  // returnRate is Bitget's own percent figure (e.g. "-59.55"); the ledger keeps
  // the source value, unit projection belongs to the parser.
  const sourceReturn = numericEvidence(raw.returnRate)
  const leverage = numericEvidence(raw.openLevel)
  const size = numericEvidence(raw.closeDealCount)
  const entryPrice = numericEvidence(raw.openAvgPrice)
  const exitPrice = numericEvidence(raw.closeAvgPrice)
  // netProfit is after fees; achievedProfits (pre-fee) must not stand in for it.
  const realizedPnl = numericEvidence(raw.netProfit)
  const sourceFact: CanonicalPositionHistorySourceFact = {
    sourceFactId: JSON.stringify([input.exchangeTraderId, orderNo]),
    sourceLifecycleMarker: closedAt.scalar,
    sourceReturn: sourceReturn.value,
    openedAt: openedAt.iso,
    closedAt: closedAt.iso,
    symbol,
    side,
    leverage: leverage.value,
    size: size.value,
    entryPrice: entryPrice.value,
    exitPrice: exitPrice.value,
    realizedPnl: realizedPnl.value,
    sourceNumericScalars: {
      sourceReturn: sourceReturn.scalar,
      leverage: leverage.scalar,
      size: size.scalar,
      entryPrice: entryPrice.scalar,
      exitPrice: exitPrice.scalar,
      realizedPnl: realizedPnl.scalar,
    },
  }
  return { state: 'source_fact', sourceFact }
}

const defaultPath = Object.freeze(['response', 'data', 'rows'] as const)

export const bitgetPositionHistorySourceFactContract: ReviewedPositionHistorySourceFactContract =
  Object.freeze({
    contract: BITGET_POSITION_HISTORY_SOURCE_FACT_CONTRACT,
    sourceSlug: 'bitget_futures',
    terminalVerifierContract: BITGET_POSITION_HISTORY_TERMINAL_VERIFIER_CONTRACT,
    candidatePathBySegment: Object.freeze({ default: defaultPath }),
    duplicatePolicy: 'forbid',
    requireIdenticalSegmentFactSets: false,
    inspectCandidate: inspectBitgetPositionHistoryCandidate,
  })
