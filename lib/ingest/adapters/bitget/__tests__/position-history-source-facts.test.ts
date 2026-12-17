import {
  HISTORY_ACQUISITION_ARTIFACT_CONTRACT,
  parseHistoryAcquisitionArtifact,
  type HistoryAcquisitionArtifact,
} from '@/lib/ingest/history-acquisition'
import {
  buildPositionHistorySourceFactEvidence,
  revalidatePositionHistorySourceFactLedger,
} from '@/lib/ingest/position-history-source-facts'
import {
  STRICT_CANONICAL_JSON_CONTRACT,
  strictCanonicalSha256,
} from '@/lib/ingest/strict-canonical-json'
import {
  BITGET_HISTORY_PAGE_ENVELOPE_CONTRACT,
  BITGET_POSITION_HISTORY_TERMINAL_VERIFIER_CONTRACT,
  BITGET_POSITION_HISTORY_URL,
} from '../history-terminal'
import { BITGET_POSITION_HISTORY_SOURCE_FACT_CONTRACT } from '../position-history-source-facts'
import { parseBitgetPositionHistory } from '../parsers'

const exchangeTraderId = 'bab34a7e8ab13d51a695'
const opened = 1780882149159
const closed = 1781148824923

// Field values mirror fixtures/position-history-p1.json (live capture).
function row(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    achievedProfits: '-0.7793',
    closeAvgPrice: '64.881',
    closeDealCount: '0.5',
    closeTime: String(closed),
    netProfit: '-0.8184',
    openAvgPrice: '65.426',
    openDealCount: '0.5',
    openLevel: 25,
    openTime: String(opened),
    orderNo: '1447690149866500096',
    position: 1,
    positionDesc: '多仓',
    productCode: 'SOLUSDT',
    returnRate: '-59.55',
    symbolDisplayName: 'SOLUSDT',
    symbolId: 'SOLUSDT_UMCBL',
    ...patch,
  }
}

function artifact(rows: Record<string, unknown>[]): HistoryAcquisitionArtifact {
  const payload = {
    contract: BITGET_HISTORY_PAGE_ENVELOPE_CONTRACT,
    historyTraderIdentity: exchangeTraderId,
    request: { pageNo: 1, pageSize: 20, traderUid: exchangeTraderId },
    response: { code: '00000', data: { nextFlag: false, rows } },
  }
  return parseHistoryAcquisitionArtifact({
    contract: HISTORY_ACQUISITION_ARTIFACT_CONTRACT,
    serialization_contract: STRICT_CANONICAL_JSON_CONTRACT,
    source: { id: 4, slug: 'bitget_futures' },
    trader: { id: 33, exchange_trader_id: exchangeTraderId },
    history_kind: 'position_history',
    attempt_started_at: '2026-12-17T03:00:00.000Z',
    starting_cursor: null,
    capture_config: { caller_page_cap: null },
    pages: [
      {
        ordinal: 1,
        stored_page_index: 1,
        url: BITGET_POSITION_HISTORY_URL,
        fetched_at: '2026-12-17T03:00:01.000Z',
        payload,
        payload_sha256: strictCanonicalSha256(payload),
      },
    ],
    termination: {
      evidence_state: 'verified',
      claim_observations: [{ segment_id: 'default', reason: 'reported_end', page_ordinal: 1 }],
      verifier_contract: BITGET_POSITION_HISTORY_TERMINAL_VERIFIER_CONTRACT,
      scan_terminal_state: 'exhausted',
      terminal_cursor_value: null,
      overlap_event_at: null,
      blocker_reasons: [],
    },
  })
}

function verifiedEvidence(rawArtifact: HistoryAcquisitionArtifact) {
  const evidence = buildPositionHistorySourceFactEvidence({ artifact: rawArtifact })
  if (evidence.state !== 'verified') {
    throw new Error(`expected verified source facts, got ${evidence.reason}`)
  }
  return evidence
}

describe('Bitget position-history source fact contract (#1502)', () => {
  it('binds every terminally verified RAW row to exact source-owned fields', () => {
    const rawArtifact = artifact([row()])
    const evidence = verifiedEvidence(rawArtifact)

    expect(evidence.ledger).toMatchObject({
      source_slug: 'bitget_futures',
      terminal_verifier_contract: BITGET_POSITION_HISTORY_TERMINAL_VERIFIER_CONTRACT,
      source_fact_contract: BITGET_POSITION_HISTORY_SOURCE_FACT_CONTRACT,
      duplicate_policy: 'forbid',
      observed_candidate_count: 1,
      unique_source_fact_count: 1,
      segments: [
        {
          segment_id: 'default',
          candidate_path: ['response', 'data', 'rows'],
          pages: [{ page_ordinal: 1, candidate_count: 1 }],
        },
      ],
    })
    expect(evidence.ledger.source_facts[0].fact).toEqual({
      sourceFactId: JSON.stringify([exchangeTraderId, '1447690149866500096']),
      sourceLifecycleMarker: String(closed),
      sourceReturn: -59.55,
      openedAt: new Date(opened).toISOString(),
      closedAt: new Date(closed).toISOString(),
      symbol: 'SOLUSDT',
      side: 'long',
      leverage: 25,
      size: 0.5,
      entryPrice: 65.426,
      exitPrice: 64.881,
      realizedPnl: -0.8184,
      sourceNumericScalars: {
        sourceReturn: '-59.55',
        leverage: '25',
        size: '0.5',
        entryPrice: '65.426',
        exitPrice: '64.881',
        realizedPnl: '-0.8184',
      },
    })
    expect(
      revalidatePositionHistorySourceFactLedger({
        artifact: rawArtifact,
        ledger: evidence.ledger,
        expectedAcquisition: {
          sourceRunId: strictCanonicalSha256(rawArtifact),
          sourceId: 4,
          sourceSlug: 'bitget_futures',
          traderId: 33,
          exchangeTraderId,
        },
      })
    ).toEqual({ verified: true, ledgerSha256: evidence.ledgerSha256 })
  })

  it('agrees with the parser on identity, lifecycle, side and economics', () => {
    const raw = row({ position: 0, positionDesc: '空仓' })
    const fact = verifiedEvidence(artifact([raw])).ledger.source_facts[0].fact
    const [parsed] = parseBitgetPositionHistory(
      { code: '00000', data: { rows: [raw] } },
      { sourceSlug: 'bitget_futures', currency: 'USDT', tfLabelMap: {}, scrapedAt: '', meta: {} }
    )

    expect(fact).toMatchObject({
      sourceLifecycleMarker: parsed.sourceLifecycleMarker,
      sourceReturn: parsed.sourceReturn,
      openedAt: parsed.openedAt,
      closedAt: parsed.closedAt,
      symbol: parsed.symbol,
      side: 'short',
      leverage: parsed.leverage,
      size: parsed.size,
      entryPrice: parsed.entryPrice,
      exitPrice: parsed.exitPrice,
      realizedPnl: parsed.realizedPnl,
    })
    expect(parsed.side).toBe('short')
  })

  it('verifies every row of the live capture, 13 short and 7 long (#1557)', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const capture = require('./fixtures/position-history-p1.json') as {
      data: { rows: Record<string, unknown>[] }
    }
    const evidence = verifiedEvidence(artifact(capture.data.rows))
    const sides = evidence.ledger.source_facts.map((entry) => entry.fact.side)
    expect(sides.filter((side) => side === 'short')).toHaveLength(13)
    expect(sides.filter((side) => side === 'long')).toHaveLength(7)
  })

  it('preserves genuine zero while leaving absent numeric evidence unknown', () => {
    const raw = row({
      returnRate: 0,
      netProfit: '0',
      openLevel: null,
      openAvgPrice: '   ',
      closeAvgPrice: {},
    })
    delete raw.closeDealCount
    const evidence = verifiedEvidence(artifact([raw]))

    expect(evidence.ledger.source_facts[0].fact).toMatchObject({
      sourceReturn: 0,
      leverage: null,
      size: null,
      entryPrice: null,
      exitPrice: null,
      realizedPnl: 0,
      sourceNumericScalars: {
        sourceReturn: '0',
        leverage: null,
        size: null,
        entryPrice: null,
        exitPrice: null,
        realizedPnl: '0',
      },
    })
  })

  it.each([
    ['missing identity', { orderNo: '' }, 'terminal_evidence_revalidation_failed'],
    ['open sentinel lifecycle', { closeTime: 0 }, 'terminal_evidence_revalidation_failed'],
    [
      'reversed lifecycle',
      { openTime: String(closed + 1) },
      'candidate_unavailable:bitget_source_fact_identity_or_lifecycle_invalid',
    ],
    [
      'unknown side marker',
      { position: 2 },
      'candidate_unavailable:bitget_source_fact_identity_or_lifecycle_invalid',
    ],
    [
      'side code contradicting positionDesc',
      { position: 0 },
      'candidate_unavailable:bitget_source_fact_identity_or_lifecycle_invalid',
    ],
    [
      'blank symbol',
      { symbolDisplayName: ' ' },
      'candidate_unavailable:bitget_source_fact_identity_or_lifecycle_invalid',
    ],
  ])('fails closed for %s', (_case, patch, reason) => {
    expect(buildPositionHistorySourceFactEvidence({ artifact: artifact([row(patch)]) })).toEqual({
      state: 'unavailable',
      reason,
    })
  })
})
