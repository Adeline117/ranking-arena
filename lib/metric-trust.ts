import { z } from 'zod'

/**
 * Runtime-enforced field trust contract shared by ingestion, ranking, and UI.
 *
 * A provider-reported metric may delegate history/price/cost methodology to
 * that provider. Arena still has to prove population, window, unit, and
 * freshness. A reconstructed metric has to prove every dimension itself.
 */

export const METRIC_TRUST_SCHEMA_VERSION = 1 as const

export const RANKING_METRICS = ['roi', 'pnl', 'win_rate', 'mdd', 'sharpe'] as const
export const METRIC_PROVENANCE = [
  'source_reported',
  'source_normalized',
  'arena_rebuilt',
  'derived',
] as const
export const METRIC_QUALITY = ['complete', 'partial', 'unknown', 'unsupported'] as const
export const METRIC_EVIDENCE_STATES = [
  'verified',
  'source_owned',
  'not_required',
  'partial',
  'unknown',
] as const
export const RANKING_WINDOW_KEYS = ['7D', '30D', '90D'] as const
export const METRIC_VALUE_UNITS = ['percent', 'currency', 'ratio'] as const
export const RANKING_CURRENCIES = ['USDT', 'USDx', 'USDC', 'USD'] as const
export const RAW_EVIDENCE_ROLES = [
  'source_payload',
  'population_manifest',
  'normalization_components',
  'event_history',
  'price_history',
  'opening_inventory',
] as const
export const SOURCE_PAYLOAD_SCOPES = [
  'population_snapshot',
  'metric_payload',
  'not_required',
] as const

export type RankingMetric = (typeof RANKING_METRICS)[number]
export type MetricProvenance = (typeof METRIC_PROVENANCE)[number]
export type MetricQuality = (typeof METRIC_QUALITY)[number]
export type MetricEvidenceState = (typeof METRIC_EVIDENCE_STATES)[number]
export type RankingWindowKey = (typeof RANKING_WINDOW_KEYS)[number]
export type MetricValueUnit = (typeof METRIC_VALUE_UNITS)[number]
export type RankingCurrency = (typeof RANKING_CURRENCIES)[number]
export type RawEvidenceRole = (typeof RAW_EVIDENCE_ROLES)[number]
export type SourcePayloadScope = (typeof SOURCE_PAYLOAD_SCOPES)[number]

const nonEmptyString = z.string().trim().min(1)
const isoTimestamp = z.string().datetime()
const sha256Digest = z.string().regex(/^[a-f0-9]{64}$/)
const rawEvidenceRefSchema = z
  .object({
    role: z.enum(RAW_EVIDENCE_ROLES),
    ref: nonEmptyString,
    sha256: sha256Digest,
    sourceRunId: sha256Digest,
  })
  .strict()

export const metricTrustEvidenceSchema = z
  .object({
    schemaVersion: z.literal(METRIC_TRUST_SCHEMA_VERSION),
    metric: z.enum(RANKING_METRICS),
    provenance: z.enum(METRIC_PROVENANCE),
    methodologyVersion: nonEmptyString,
    quality: z.enum(METRIC_QUALITY),
    history: z.enum(METRIC_EVIDENCE_STATES),
    price: z.enum(METRIC_EVIDENCE_STATES),
    costBasis: z.enum(METRIC_EVIDENCE_STATES),
    population: z.enum(METRIC_EVIDENCE_STATES),
    window: z.enum(METRIC_EVIDENCE_STATES),
    unit: z.enum(METRIC_EVIDENCE_STATES),
    freshness: z.enum(METRIC_EVIDENCE_STATES),
    blockingReasons: z.array(
      z
        .object({
          code: nonEmptyString,
          state: z.enum(['partial', 'unknown']),
        })
        .strict()
    ),
  })
  .strict()

export const metricTrustBindingSchema = z
  .object({
    subjectKey: nonEmptyString,
    sourceId: nonEmptyString,
    sourceContractVersion: nonEmptyString,
    sourceRunId: sha256Digest,
    fieldPath: nonEmptyString,
    populationSnapshotRef: rawEvidenceRefSchema.refine(
      (rawRef) => rawRef.role === 'source_payload',
      'population snapshot must identify a source payload'
    ),
    rawRefs: z.array(rawEvidenceRefSchema).min(1),
    window: z
      .object({
        key: z.enum(RANKING_WINDOW_KEYS),
        startAt: isoTimestamp,
        endAt: isoTimestamp,
      })
      .strict(),
    valueUnit: z.enum(METRIC_VALUE_UNITS),
    currency: z.enum(RANKING_CURRENCIES),
    asOf: isoTimestamp,
    validUntil: isoTimestamp,
  })
  .strict()

export const rankingMetricInputSchema = z
  .object({
    value: z.number().finite().nullable(),
    evidence: metricTrustEvidenceSchema,
    binding: metricTrustBindingSchema,
  })
  .strict()

export type MetricTrustEvidence = z.infer<typeof metricTrustEvidenceSchema>
export type MetricTrustBinding = z.infer<typeof metricTrustBindingSchema>
export type RankingMetricInput = z.infer<typeof rankingMetricInputSchema>
export type MetricTrustMap = Partial<Record<RankingMetric, RankingMetricInput>>

export const sourceMetricFieldContractSchema = z
  .object({
    metric: z.enum(RANKING_METRICS),
    fieldPath: nonEmptyString,
    provenance: z.enum(METRIC_PROVENANCE),
    methodologyVersion: nonEmptyString,
    metricSetId: nonEmptyString,
    windowKeys: z.array(z.enum(RANKING_WINDOW_KEYS)).min(1),
    valueUnit: z.enum(METRIC_VALUE_UNITS),
    currencies: z.array(z.enum(RANKING_CURRENCIES)).min(1),
    requiredRawRoles: z.array(z.enum(RAW_EVIDENCE_ROLES)).min(1),
    sourcePayloadScope: z.enum(SOURCE_PAYLOAD_SCOPES),
    maxFreshnessMs: z.number().int().positive(),
    maxWindowEndLagMs: z.number().int().min(0),
  })
  .strict()
  .superRefine((field, ctx) => {
    if (new Set(field.requiredRawRoles).size !== field.requiredRawRoles.length) {
      ctx.addIssue({ code: 'custom', message: 'duplicate required raw evidence role' })
    }
    if (
      (field.sourcePayloadScope === 'not_required') ===
      field.requiredRawRoles.includes('source_payload')
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'source payload scope does not match required raw roles',
      })
    }
  })

export const metricSourceContractSchema = z
  .object({
    sourceId: nonEmptyString,
    version: nonEmptyString,
    fields: z.array(sourceMetricFieldContractSchema).min(1),
  })
  .strict()
  .superRefine((contract, ctx) => {
    const keys = contract.fields.map((field) => `${field.metric}:${field.fieldPath}`)
    if (new Set(keys).size !== keys.length) {
      ctx.addIssue({ code: 'custom', message: 'duplicate source metric field contract' })
    }
  })

export const rankingMethodContractSchema = z
  .object({
    id: nonEmptyString,
    version: nonEmptyString,
    requiredMetrics: z.array(z.enum(RANKING_METRICS)).min(1),
    windowKey: z.enum(RANKING_WINDOW_KEYS),
    comparisonCurrency: z.enum(RANKING_CURRENCIES),
    maxAsOfSkewMs: z.number().finite().min(0),
  })
  .strict()
  .superRefine((contract, ctx) => {
    if (new Set(contract.requiredMetrics).size !== contract.requiredMetrics.length) {
      ctx.addIssue({ code: 'custom', message: 'duplicate required ranking metric' })
    }
  })

export type SourceMetricFieldContract = z.infer<typeof sourceMetricFieldContractSchema>
export type MetricSourceContract = z.infer<typeof metricSourceContractSchema>
export type RankingMethodContract = z.infer<typeof rankingMethodContractSchema>

export const ARENA_CORE_7D_USDT_METHOD_ID = 'arena-core-roi-pnl-7d-usdt@1' as const
export const ARENA_CORE_30D_USDT_METHOD_ID = 'arena-core-roi-pnl-30d-usdt@1' as const
export const ARENA_CORE_90D_USDT_METHOD_ID = 'arena-core-roi-pnl-90d-usdt@1' as const

export const REGISTERED_RANKING_METHOD_IDS = [
  ARENA_CORE_7D_USDT_METHOD_ID,
  ARENA_CORE_30D_USDT_METHOD_ID,
  ARENA_CORE_90D_USDT_METHOD_ID,
] as const

const DIRECT_RAW_ROLES: RawEvidenceRole[] = ['source_payload', 'population_manifest']
const REBUILD_RAW_ROLES: RawEvidenceRole[] = [
  'event_history',
  'price_history',
  'opening_inventory',
  'population_manifest',
]

function registeredSourceContract(raw: unknown): MetricSourceContract {
  return metricSourceContractSchema.parse(raw)
}

/**
 * Board headline values copied (unit-scaled at most) from the captured
 * population page. Provenance only: these rows never feed public ranking.
 */
function boardHeadlineContract(input: {
  sourceId: string
  methodology: string
  windowKeys: RankingWindowKey[]
  currency: RankingCurrency
  fields: Array<{ metric: 'roi' | 'pnl'; fieldPath: string; provenance?: MetricProvenance }>
  /** Contract version; '1' unless a migration registered a later one. */
  version?: string
}): MetricSourceContract {
  return registeredSourceContract({
    sourceId: input.sourceId,
    version: input.version ?? '1',
    fields: input.fields.map((field) => ({
      metric: field.metric,
      fieldPath: field.fieldPath,
      provenance: field.provenance ?? 'source_reported',
      methodologyVersion: `${input.methodology}-board-${field.metric}@1`,
      metricSetId: `${input.methodology}-board-roi-pnl@1`,
      windowKeys: input.windowKeys,
      valueUnit: field.metric === 'roi' ? 'percent' : 'currency',
      currencies: [input.currency],
      requiredRawRoles: DIRECT_RAW_ROLES,
      sourcePayloadScope: 'population_snapshot',
      maxFreshnessMs: 6 * 60 * 60 * 1000,
      maxWindowEndLagMs: 5 * 60 * 1000,
    })),
  })
}

const ALL_WINDOWS: RankingWindowKey[] = ['7D', '30D', '90D']

function registeredMethodContract(raw: unknown): RankingMethodContract {
  return rankingMethodContractSchema.parse(raw)
}

/**
 * Trusted, code-reviewed source registry. Unknown sources fail closed. Adding
 * an adapter field requires a reviewed registry change; callers cannot submit
 * an ad-hoc contract alongside the value they want ranked.
 */
const SOURCE_CONTRACT_REGISTRY: Readonly<Record<string, MetricSourceContract>> = Object.freeze({
  binance_futures: registeredSourceContract({
    sourceId: 'binance_futures',
    version: '1',
    fields: [
      {
        metric: 'roi',
        fieldPath: 'data.list[].roi',
        provenance: 'source_reported',
        methodologyVersion: 'binance-board-roi@1',
        metricSetId: 'binance-board-roi-pnl@1',
        windowKeys: ['7D', '30D', '90D'],
        valueUnit: 'percent',
        currencies: ['USDT'],
        requiredRawRoles: DIRECT_RAW_ROLES,
        sourcePayloadScope: 'population_snapshot',
        maxFreshnessMs: 6 * 60 * 60 * 1000,
        maxWindowEndLagMs: 5 * 60 * 1000,
      },
      {
        metric: 'pnl',
        fieldPath: 'data.list[].pnl',
        provenance: 'source_reported',
        methodologyVersion: 'binance-board-pnl@1',
        metricSetId: 'binance-board-roi-pnl@1',
        windowKeys: ['7D', '30D', '90D'],
        valueUnit: 'currency',
        currencies: ['USDT'],
        requiredRawRoles: DIRECT_RAW_ROLES,
        sourcePayloadScope: 'population_snapshot',
        maxFreshnessMs: 6 * 60 * 60 * 1000,
        maxWindowEndLagMs: 5 * 60 * 1000,
      },
      {
        metric: 'roi',
        fieldPath: 'performance.roi',
        provenance: 'source_reported',
        methodologyVersion: 'binance-performance-roi@1',
        metricSetId: 'binance-profile-roi-pnl@1',
        windowKeys: ['7D', '30D', '90D'],
        valueUnit: 'percent',
        currencies: ['USDT'],
        requiredRawRoles: DIRECT_RAW_ROLES,
        sourcePayloadScope: 'metric_payload',
        maxFreshnessMs: 6 * 60 * 60 * 1000,
        maxWindowEndLagMs: 5 * 60 * 1000,
      },
      {
        metric: 'pnl',
        fieldPath: 'performance.pnl',
        provenance: 'source_reported',
        methodologyVersion: 'binance-performance-pnl@1',
        metricSetId: 'binance-profile-roi-pnl@1',
        windowKeys: ['7D', '30D', '90D'],
        valueUnit: 'currency',
        currencies: ['USDT'],
        requiredRawRoles: DIRECT_RAW_ROLES,
        sourcePayloadScope: 'metric_payload',
        maxFreshnessMs: 6 * 60 * 60 * 1000,
        maxWindowEndLagMs: 5 * 60 * 1000,
      },
    ],
  }),
  binance_spot: registeredSourceContract({
    sourceId: 'binance_spot',
    version: '1',
    fields: [
      {
        metric: 'roi',
        fieldPath: 'data.list[].roi',
        provenance: 'source_reported',
        methodologyVersion: 'binance-board-roi@1',
        metricSetId: 'binance-board-roi-pnl@1',
        windowKeys: ['7D', '30D', '90D'],
        valueUnit: 'percent',
        currencies: ['USDT'],
        requiredRawRoles: DIRECT_RAW_ROLES,
        sourcePayloadScope: 'population_snapshot',
        maxFreshnessMs: 6 * 60 * 60 * 1000,
        maxWindowEndLagMs: 5 * 60 * 1000,
      },
      {
        metric: 'pnl',
        fieldPath: 'data.list[].pnl',
        provenance: 'source_reported',
        methodologyVersion: 'binance-board-pnl@1',
        metricSetId: 'binance-board-roi-pnl@1',
        windowKeys: ['7D', '30D', '90D'],
        valueUnit: 'currency',
        currencies: ['USDT'],
        requiredRawRoles: DIRECT_RAW_ROLES,
        sourcePayloadScope: 'population_snapshot',
        maxFreshnessMs: 6 * 60 * 60 * 1000,
        maxWindowEndLagMs: 5 * 60 * 1000,
      },
    ],
  }),
  // v2: attempt-bound capture stores the board response verbatim, so the
  // headline fields sit at data.data[] (v1 read the legacy composite board.*).
  // Migration 20261116203817 registers v2 and retires v1.
  binance_web3_bsc: registeredSourceContract({
    sourceId: 'binance_web3_bsc',
    version: '2',
    fields: [
      {
        metric: 'roi',
        fieldPath: 'data.data[].realizedPnlPercent',
        provenance: 'source_reported',
        methodologyVersion: 'binance-web3-board-realized-pnl-percent@1',
        metricSetId: 'binance-web3-board-realized-pnl@1',
        windowKeys: ['7D', '30D', '90D'],
        valueUnit: 'percent',
        currencies: ['USD'],
        requiredRawRoles: DIRECT_RAW_ROLES,
        sourcePayloadScope: 'population_snapshot',
        maxFreshnessMs: 2 * 60 * 60 * 1000,
        maxWindowEndLagMs: 5 * 60 * 1000,
      },
      {
        metric: 'pnl',
        fieldPath: 'data.data[].realizedPnl',
        provenance: 'source_reported',
        methodologyVersion: 'binance-web3-board-realized-pnl@1',
        metricSetId: 'binance-web3-board-realized-pnl@1',
        windowKeys: ['7D', '30D', '90D'],
        valueUnit: 'currency',
        currencies: ['USD'],
        requiredRawRoles: DIRECT_RAW_ROLES,
        sourcePayloadScope: 'population_snapshot',
        maxFreshnessMs: 2 * 60 * 60 * 1000,
        maxWindowEndLagMs: 5 * 60 * 1000,
      },
      {
        metric: 'roi',
        fieldPath: 'rebuild.roi',
        provenance: 'arena_rebuilt',
        methodologyVersion: 'wallet-event-ledger-average-cost@1',
        metricSetId: 'wallet-event-ledger-average-cost@1',
        windowKeys: ['7D', '30D', '90D'],
        valueUnit: 'percent',
        currencies: ['USD'],
        requiredRawRoles: REBUILD_RAW_ROLES,
        sourcePayloadScope: 'not_required',
        maxFreshnessMs: 2 * 60 * 60 * 1000,
        maxWindowEndLagMs: 5 * 60 * 1000,
      },
    ],
  }),
  coinex_futures: boardHeadlineContract({
    sourceId: 'coinex_futures',
    methodology: 'coinex',
    windowKeys: ALL_WINDOWS,
    currency: 'USDT',
    fields: [
      { metric: 'roi', fieldPath: 'data.data[].profit_rate' },
      { metric: 'pnl', fieldPath: 'data.data[].profit_amount' },
    ],
  }),
  htx_futures: boardHeadlineContract({
    sourceId: 'htx_futures',
    methodology: 'htx',
    windowKeys: ['90D'],
    currency: 'USDT',
    fields: [
      { metric: 'roi', fieldPath: 'data.itemList[].profitRate90' },
      { metric: 'pnl', fieldPath: 'data.itemList[].profit90' },
    ],
  }),
  htx_spot: boardHeadlineContract({
    sourceId: 'htx_spot',
    methodology: 'htx',
    windowKeys: ['90D'],
    currency: 'USDT',
    fields: [
      { metric: 'roi', fieldPath: 'data.itemList[].profitRate90' },
      { metric: 'pnl', fieldPath: 'data.itemList[].profit90' },
    ],
  }),
  kucoin_futures: boardHeadlineContract({
    sourceId: 'kucoin_futures',
    methodology: 'kucoin',
    windowKeys: ['30D'],
    currency: 'USDT',
    fields: [
      {
        metric: 'roi',
        fieldPath: 'data.items[].thirtyDayPnlRatio',
        provenance: 'source_normalized',
      },
      { metric: 'pnl', fieldPath: 'data.items[].thirtyDayPnl' },
    ],
  }),
  bybit_copytrade: boardHeadlineContract({
    sourceId: 'bybit_copytrade',
    methodology: 'bybit-copytrade',
    windowKeys: ALL_WINDOWS,
    currency: 'USDT',
    fields: [{ metric: 'roi', fieldPath: 'result.leaderDetails[].metricValues[roi]' }],
  }),
  bybit_mt5: boardHeadlineContract({
    sourceId: 'bybit_mt5',
    methodology: 'bybit-mt5',
    windowKeys: ALL_WINDOWS,
    currency: 'USDx',
    fields: [
      { metric: 'roi', fieldPath: 'result.providerDetailsList[].roeE4' },
      { metric: 'pnl', fieldPath: 'result.providerDetailsList[].masterPnlE8' },
    ],
  }),
  gate_futures: boardHeadlineContract({
    sourceId: 'gate_futures',
    methodology: 'gate',
    windowKeys: ALL_WINDOWS,
    currency: 'USDT',
    fields: [
      { metric: 'roi', fieldPath: 'data.list[].profit_rate' },
      { metric: 'pnl', fieldPath: 'data.list[].profit' },
    ],
  }),
  gate_cfd: boardHeadlineContract({
    sourceId: 'gate_cfd',
    methodology: 'gate',
    windowKeys: ALL_WINDOWS,
    currency: 'USDx',
    fields: [
      { metric: 'roi', fieldPath: 'data.lists[].profit_rate' },
      { metric: 'pnl', fieldPath: 'data.lists[].profit' },
    ],
  }),
  blofin_futures: boardHeadlineContract({
    sourceId: 'blofin_futures',
    methodology: 'blofin',
    windowKeys: ALL_WINDOWS,
    currency: 'USDT',
    fields: [
      { metric: 'roi', fieldPath: 'data.trader_info[].roi' },
      { metric: 'pnl', fieldPath: 'data.trader_info[].pnl' },
    ],
  }),
  blofin_spot: boardHeadlineContract({
    sourceId: 'blofin_spot',
    methodology: 'blofin',
    windowKeys: ALL_WINDOWS,
    currency: 'USDT',
    fields: [
      { metric: 'roi', fieldPath: 'data.trader_info[].roi' },
      { metric: 'pnl', fieldPath: 'data.trader_info[].pnl' },
    ],
  }),
  btcc_futures: boardHeadlineContract({
    sourceId: 'btcc_futures',
    methodology: 'btcc',
    windowKeys: ['30D'],
    currency: 'USDT',
    fields: [
      { metric: 'roi', fieldPath: 'rows[].rateProfit' },
      { metric: 'pnl', fieldPath: 'rows[].totalNetProfit' },
    ],
  }),
  bitunix_futures: boardHeadlineContract({
    sourceId: 'bitunix_futures',
    methodology: 'bitunix',
    windowKeys: ALL_WINDOWS,
    currency: 'USDT',
    fields: [
      { metric: 'roi', fieldPath: 'data.records[].roi' },
      { metric: 'pnl', fieldPath: 'data.records[].pl' },
    ],
  }),
  // traders/v2 board: roi is a fraction the parser scales to percent, pnl is
  // USDT; both over the board's only native window (7D).
  mexc_futures: boardHeadlineContract({
    sourceId: 'mexc_futures',
    methodology: 'mexc',
    windowKeys: ['7D'],
    currency: 'USDT',
    fields: [
      { metric: 'roi', fieldPath: 'data.content[].roi' },
      { metric: 'pnl', fieldPath: 'data.content[].pnl' },
    ],
  }),
  lbank_futures: boardHeadlineContract({
    sourceId: 'lbank_futures',
    methodology: 'lbank',
    windowKeys: ['7D', '30D'],
    currency: 'USDT',
    fields: [
      { metric: 'roi', fieldPath: 'data.records[].sprofitRate' },
      { metric: 'pnl', fieldPath: 'data.records[].sprofit' },
    ],
  }),
  okx_futures: boardHeadlineContract({
    sourceId: 'okx_futures',
    methodology: 'okx',
    windowKeys: ['90D'],
    currency: 'USDT',
    fields: [
      { metric: 'roi', fieldPath: 'data[0].ranks[].pnlRatio' },
      { metric: 'pnl', fieldPath: 'data[0].ranks[].pnl' },
    ],
  }),
  okx_spot: boardHeadlineContract({
    sourceId: 'okx_spot',
    methodology: 'okx',
    windowKeys: ['90D'],
    currency: 'USDT',
    fields: [
      { metric: 'roi', fieldPath: 'data[0].ranks[].pnlRatio' },
      { metric: 'pnl', fieldPath: 'data[0].ranks[].pnl' },
    ],
  }),
  bitget_futures: boardHeadlineContract({
    sourceId: 'bitget_futures',
    methodology: 'bitget',
    windowKeys: ALL_WINDOWS,
    currency: 'USDT',
    fields: [
      { metric: 'roi', fieldPath: 'data.rows[].itemVoList[profit_rate].comparedValue' },
      { metric: 'pnl', fieldPath: 'data.rows[].itemVoList[total_income].comparedValue' },
    ],
  }),
  // Spot/CFD boards carry PnL as `total_profit`, which the parser does not
  // read (headlinePnl stays null), so only ROI is a reviewed board metric.
  bitget_spot: boardHeadlineContract({
    sourceId: 'bitget_spot',
    methodology: 'bitget',
    windowKeys: ALL_WINDOWS,
    currency: 'USDT',
    fields: [{ metric: 'roi', fieldPath: 'data.rows[].itemVoList[profit_rate].comparedValue' }],
  }),
  bitget_cfd: boardHeadlineContract({
    sourceId: 'bitget_cfd',
    methodology: 'bitget',
    windowKeys: ALL_WINDOWS,
    currency: 'USDT',
    fields: [{ metric: 'roi', fieldPath: 'data.rows[].itemVoList[profit_rate].comparedValue' }],
  }),
  toobit_futures: boardHeadlineContract({
    sourceId: 'toobit_futures',
    methodology: 'toobit',
    windowKeys: ALL_WINDOWS,
    currency: 'USDT',
    fields: [
      { metric: 'roi', fieldPath: 'data.list[].leaderAvgProfitRatio' },
      { metric: 'pnl', fieldPath: 'data.list[].pnl' },
    ],
  }),
  xt_futures: boardHeadlineContract({
    sourceId: 'xt_futures',
    methodology: 'xt',
    windowKeys: ALL_WINDOWS,
    currency: 'USDT',
    fields: [
      { metric: 'roi', fieldPath: 'result.items[].incomeRate' },
      { metric: 'pnl', fieldPath: 'result.items[].income' },
    ],
  }),
  // GMX v2 on-chain board (Squids periodAccountStats, completed-UTC-day
  // window). Both values are normalized from the row's own 1e30 fixed-point
  // components: PnL = realizedPnl − realizedFees − realizedSwapFees +
  // realizedPriceImpact + realizedSwapImpact; ROI = that PnL / maxCapital
  // (the GMX leaderboard's pnlBps denominator).
  // v2 (#1369): the values are USD (1e30 fixed point, whatever the
  // collateral), not USDC; v1 declared USDC.
  gmx: boardHeadlineContract({
    sourceId: 'gmx',
    methodology: 'gmx',
    windowKeys: ALL_WINDOWS,
    currency: 'USD',
    version: '2',
    fields: [
      {
        metric: 'roi',
        fieldPath: 'data.periodAccountStats[].realizedPnl/maxCapital',
        provenance: 'source_normalized',
      },
      {
        metric: 'pnl',
        fieldPath: 'data.periodAccountStats[].realizedPnl',
        provenance: 'source_normalized',
      },
    ],
  }),
  // One stats-data document carries every window; the parser reads the
  // window's own entry (week → 7D, month → 30D) and scales ROI ×100. allTime
  // is not a 90-day window, so 90D has no board contract.
  hyperliquid: registeredSourceContract({
    sourceId: 'hyperliquid',
    version: '1',
    fields: (
      [
        ['week', '7D'],
        ['month', '30D'],
      ] as const
    ).flatMap(([windowKey, rankingWindow]) =>
      (['roi', 'pnl'] as const).map((metric) => ({
        metric,
        fieldPath: `leaderboardRows[].windowPerformances[${windowKey}].${metric}`,
        provenance: 'source_reported',
        methodologyVersion: `hyperliquid-board-${metric}@1`,
        metricSetId: 'hyperliquid-board-roi-pnl@1',
        windowKeys: [rankingWindow],
        valueUnit: metric === 'roi' ? 'percent' : 'currency',
        currencies: ['USDC'],
        requiredRawRoles: DIRECT_RAW_ROLES,
        sourcePayloadScope: 'population_snapshot',
        maxFreshnessMs: 6 * 60 * 60 * 1000,
        maxWindowEndLagMs: 5 * 60 * 1000,
      }))
    ),
  }),
  // One window-agnostic board response carries both windows' variants, so
  // each window reads its own field. pnlRate{tf}d is a fraction scaled to
  // percent (normalized, as kucoin's ratio); pnl{tf}d is copied.
  phemex_futures: registeredSourceContract({
    sourceId: 'phemex_futures',
    version: '1',
    fields: ([30, 90] as const).flatMap((window) =>
      (['roi', 'pnl'] as const).map((metric) => ({
        metric,
        fieldPath: `data.rows[].${metric === 'roi' ? 'pnlRate' : 'pnl'}${window}d`,
        provenance: metric === 'roi' ? 'source_normalized' : 'source_reported',
        methodologyVersion: `phemex-board-${metric}@1`,
        metricSetId: 'phemex-board-roi-pnl@1',
        windowKeys: [`${window}D`],
        valueUnit: metric === 'roi' ? 'percent' : 'currency',
        currencies: ['USDT'],
        requiredRawRoles: DIRECT_RAW_ROLES,
        sourcePayloadScope: 'population_snapshot',
        maxFreshnessMs: 6 * 60 * 60 * 1000,
        maxWindowEndLagMs: 5 * 60 * 1000,
      }))
    ),
  }),
  // One "All Traders" board response (the 30-day board; #711) carries every
  // window's figures in rankStat, so each window reads its own field. The 7D
  // and 90D boards are that board's members in its order, not separately
  // ranked boards; only the values are the window's. strRecent{N}DaysRate is
  // a display string ("+1,052.28%") parsed to a number (normalized);
  // cumulativeProfitLoss{N}d is copied. USDT: the board is the USDⓢ-M
  // perpetual account (rankStat.exchangeVo.accountEnum BINGX_SWAP_FUTURES);
  // the row has no explicit currency field.
  bingx_futures: registeredSourceContract({
    sourceId: 'bingx_futures',
    version: '1',
    fields: ([7, 30, 90] as const).flatMap((window) =>
      (['roi', 'pnl'] as const).map((metric) => ({
        metric,
        fieldPath:
          metric === 'roi'
            ? `data.result[].rankStat.strRecent${window}DaysRate`
            : `data.result[].rankStat.cumulativeProfitLoss${window}d`,
        provenance: metric === 'roi' ? 'source_normalized' : 'source_reported',
        methodologyVersion: `bingx-board-${metric}@1`,
        metricSetId: 'bingx-board-roi-pnl@1',
        windowKeys: [`${window}D`],
        valueUnit: metric === 'roi' ? 'percent' : 'currency',
        currencies: ['USDT'],
        requiredRawRoles: DIRECT_RAW_ROLES,
        sourcePayloadScope: 'population_snapshot',
        maxFreshnessMs: 6 * 60 * 60 * 1000,
        maxWindowEndLagMs: 5 * 60 * 1000,
      }))
    ),
  }),
  // gTrade window boards (verbatim /api/leaderboard/{window} array) report
  // USD PnL only; no capital basis is exposed, so there is no ROI field.
  // v2 (#1341): total_pnl_usd is USD converted from mixed collateral, not
  // USDC; v1 declared USDC.
  gtrade: boardHeadlineContract({
    sourceId: 'gtrade',
    methodology: 'gtrade',
    windowKeys: ALL_WINDOWS,
    currency: 'USD',
    version: '2',
    fields: [{ metric: 'pnl', fieldPath: '[].total_pnl_usd' }],
  }),
  // master-ranking board (window_type 2/3/4 = 7D/30D/90D, all native): roi is
  // a fraction the parser scales to percent, pnl is USDT. Rows are the
  // visible masters only (hidden ones are dropped after paging).
  bitmart_futures: boardHeadlineContract({
    sourceId: 'bitmart_futures',
    methodology: 'bitmart',
    windowKeys: ALL_WINDOWS,
    currency: 'USDT',
    fields: [
      { metric: 'roi', fieldPath: 'data.list[].roi', provenance: 'source_normalized' },
      { metric: 'pnl', fieldPath: 'data.list[].pnl' },
    ],
  }),
  // Bitfinex plu_diff rankings snapshot (verbatim /hist array, one snapshot):
  // the row value is the window's USD profit delta. No capital basis → no ROI.
  // There is no 90-day period upstream.
  bitfinex: boardHeadlineContract({
    sourceId: 'bitfinex',
    methodology: 'bitfinex',
    windowKeys: ['7D', '30D'],
    currency: 'USD',
    fields: [{ metric: 'pnl', fieldPath: '[][6]' }],
  }),
  okx_web3_solana: boardHeadlineContract({
    sourceId: 'okx_web3_solana',
    methodology: 'okx-web3',
    windowKeys: ALL_WINDOWS,
    currency: 'USDC',
    fields: [
      { metric: 'roi', fieldPath: 'data.rankingInfos[].roi' },
      { metric: 'pnl', fieldPath: 'data.rankingInfos[].pnl' },
    ],
  }),
})

/**
 * Return a validated copy of one reviewed source contract. Publishers use the
 * copy to resolve parser field claims without allowing an adapter, payload, or
 * caller to mutate the process-wide registry or self-declare methodology.
 * Unknown sources deliberately return null and remain outside metric ranking.
 */
export function getRegisteredMetricSourceContract(sourceId: string): MetricSourceContract | null {
  const contract = SOURCE_CONTRACT_REGISTRY[sourceId]
  return contract ? metricSourceContractSchema.parse(contract) : null
}

/** Registry slugs of every source with a metric contract, in registry order. */
export function listRegisteredSourceContractIds(): string[] {
  return Object.keys(SOURCE_CONTRACT_REGISTRY)
}

const METHOD_CONTRACT_REGISTRY: Readonly<Record<string, RankingMethodContract>> = Object.freeze({
  [ARENA_CORE_7D_USDT_METHOD_ID]: registeredMethodContract({
    id: 'arena-core-roi-pnl-7d-usdt',
    version: '1',
    requiredMetrics: ['roi', 'pnl'],
    windowKey: '7D',
    comparisonCurrency: 'USDT',
    maxAsOfSkewMs: 5 * 60 * 1000,
  }),
  [ARENA_CORE_30D_USDT_METHOD_ID]: registeredMethodContract({
    id: 'arena-core-roi-pnl-30d-usdt',
    version: '1',
    requiredMetrics: ['roi', 'pnl'],
    windowKey: '30D',
    comparisonCurrency: 'USDT',
    maxAsOfSkewMs: 5 * 60 * 1000,
  }),
  [ARENA_CORE_90D_USDT_METHOD_ID]: registeredMethodContract({
    id: 'arena-core-roi-pnl-90d-usdt',
    version: '1',
    requiredMetrics: ['roi', 'pnl'],
    windowKey: '90D',
    comparisonCurrency: 'USDT',
    maxAsOfSkewMs: 5 * 60 * 1000,
  }),
})

export type MetricRankState = 'eligible' | 'partial' | 'unknown'

export interface MetricRankVerdict {
  eligible: boolean
  state: MetricRankState
  reasons: string[]
}

const EXPECTED_VALUE_UNIT: Record<RankingMetric, MetricValueUnit> = {
  roi: 'percent',
  pnl: 'currency',
  win_rate: 'percent',
  mdd: 'percent',
  sharpe: 'ratio',
}

const WINDOW_DURATION_MS: Record<RankingWindowKey, number> = {
  '7D': 7 * 24 * 60 * 60 * 1000,
  '30D': 30 * 24 * 60 * 60 * 1000,
  '90D': 90 * 24 * 60 * 60 * 1000,
}

const TIME_BOUNDARY_TOLERANCE_MS = 5 * 60 * 1000

const ARENA_VERIFIED_DIMENSIONS = new Set(['population', 'window', 'unit', 'freshness'])

function objectOrNull(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function unique(values: string[]): string[] {
  return [...new Set(values)]
}

function isProviderMetric(provenance: MetricProvenance): boolean {
  return provenance === 'source_reported' || provenance === 'source_normalized'
}

function invalid(reason: string): MetricRankVerdict {
  return { eligible: false, state: 'unknown', reasons: [reason] }
}

function findRegisteredField(
  input: RankingMetricInput,
  sourceContract: MetricSourceContract
): SourceMetricFieldContract | null {
  return (
    sourceContract.fields.find(
      (field) =>
        field.metric === input.evidence.metric && field.fieldPath === input.binding.fieldPath
    ) ?? null
  )
}

/**
 * Evaluate one untrusted runtime input. Missing/malformed fields fail closed;
 * callers cannot promote a value by casting arbitrary JSON to the TS type.
 */
export function evaluateMetricRankEligibility(
  rawInput: unknown,
  now: Date = new Date()
): MetricRankVerdict {
  const parsed = rankingMetricInputSchema.safeParse(rawInput)
  if (!parsed.success) return invalid('trust_input_invalid')
  if (!Number.isFinite(now.getTime())) return invalid('evaluation_time_invalid')

  const input = parsed.data
  const sourceContract = SOURCE_CONTRACT_REGISTRY[input.binding.sourceId]
  if (!sourceContract) return invalid('source_contract_unknown')
  const { binding, evidence } = input
  const reasons: string[] = []
  let hasUnknown = false
  let hasPartial = false
  const addUnknown = (reason: string) => {
    hasUnknown = true
    reasons.push(reason)
  }
  const addPartial = (reason: string) => {
    hasPartial = true
    reasons.push(reason)
  }

  if (input.value === null) addUnknown('value_unknown')
  if (binding.sourceId !== sourceContract.sourceId) addUnknown('source_contract_mismatch')
  if (binding.sourceContractVersion !== sourceContract.version) {
    addUnknown('source_contract_version_mismatch')
  }
  if (binding.valueUnit !== EXPECTED_VALUE_UNIT[evidence.metric]) {
    addUnknown('metric_value_unit_mismatch')
  }

  const startMs = Date.parse(binding.window.startAt)
  const endMs = Date.parse(binding.window.endAt)
  const asOfMs = Date.parse(binding.asOf)
  const validUntilMs = Date.parse(binding.validUntil)
  if (startMs >= endMs) addUnknown('window_bounds_invalid')
  if (
    Math.abs(endMs - startMs - WINDOW_DURATION_MS[binding.window.key]) > TIME_BOUNDARY_TOLERANCE_MS
  ) {
    addUnknown('window_duration_mismatch')
  }
  if (endMs > asOfMs + TIME_BOUNDARY_TOLERANCE_MS) {
    addUnknown('window_ends_after_source_as_of')
  }
  if (asOfMs > now.getTime() + TIME_BOUNDARY_TOLERANCE_MS) addUnknown('source_as_of_in_future')
  if (validUntilMs <= asOfMs) addUnknown('freshness_bounds_invalid')
  if (validUntilMs <= now.getTime()) addUnknown('freshness_expired')

  const fieldContract = findRegisteredField(input, sourceContract)
  if (!fieldContract) {
    addUnknown('source_field_contract_unknown')
  } else {
    if (fieldContract.provenance !== evidence.provenance) {
      addUnknown('source_provenance_mismatch')
    }
    if (fieldContract.methodologyVersion !== evidence.methodologyVersion) {
      addUnknown('source_methodology_mismatch')
    }
    if (!fieldContract.windowKeys.includes(binding.window.key)) {
      addUnknown('source_window_unsupported')
    }
    if (fieldContract.valueUnit !== binding.valueUnit) {
      addUnknown('source_value_unit_mismatch')
    }
    if (!fieldContract.currencies.includes(binding.currency)) {
      addUnknown('source_currency_unsupported')
    }
    if (asOfMs - endMs > fieldContract.maxWindowEndLagMs) {
      addUnknown('source_window_end_lag_exceeded')
    }
    const rawRoles = new Set(binding.rawRefs.map((rawRef) => rawRef.role))
    for (const role of fieldContract.requiredRawRoles) {
      if (!rawRoles.has(role)) addUnknown(`source_lineage_${role}_missing`)
    }
    if (validUntilMs - asOfMs > fieldContract.maxFreshnessMs) {
      addUnknown('source_freshness_ttl_exceeded')
    }
  }

  const rawRefKeys = binding.rawRefs.map((rawRef) => `${rawRef.role}:${rawRef.ref}`)
  if (new Set(rawRefKeys).size !== rawRefKeys.length) addUnknown('source_lineage_duplicate')
  if (binding.rawRefs.some((rawRef) => rawRef.sourceRunId !== binding.sourceRunId)) {
    addUnknown('source_lineage_run_mismatch')
  }
  if (binding.populationSnapshotRef.sourceRunId !== binding.sourceRunId) {
    addUnknown('source_population_run_mismatch')
  }
  const manifests = binding.rawRefs.filter((rawRef) => rawRef.role === 'population_manifest')
  if (manifests.length !== 1) {
    addUnknown('source_manifest_cardinality_invalid')
  } else if (manifests[0].sha256 !== binding.sourceRunId) {
    addUnknown('source_manifest_digest_mismatch')
  }
  if (fieldContract?.sourcePayloadScope === 'population_snapshot') {
    const sourcePayloads = binding.rawRefs.filter((rawRef) => rawRef.role === 'source_payload')
    if (
      sourcePayloads.length !== 1 ||
      sourcePayloads.some(
        (rawRef) =>
          rawRef.ref !== binding.populationSnapshotRef.ref ||
          rawRef.sha256 !== binding.populationSnapshotRef.sha256 ||
          rawRef.sourceRunId !== binding.populationSnapshotRef.sourceRunId
      )
    ) {
      addUnknown('source_population_payload_mismatch')
    }
  }

  if (evidence.quality === 'unknown') addUnknown('quality_unknown')
  if (evidence.quality === 'unsupported') addUnknown('metric_unsupported')
  if (evidence.quality === 'partial') addPartial('quality_partial')

  const providerMetric = isProviderMetric(evidence.provenance)
  const states: Array<[string, MetricEvidenceState]> = [
    ['history', evidence.history],
    ['price', evidence.price],
    ['cost_basis', evidence.costBasis],
    ['population', evidence.population],
    ['window', evidence.window],
    ['unit', evidence.unit],
    ['freshness', evidence.freshness],
  ]
  for (const [field, state] of states) {
    if (state === 'unknown') addUnknown(`${field}_unknown`)
    if (state === 'partial') addPartial(`${field}_partial`)
    if (state === 'not_required') addPartial(`${field}_required_for_ranking`)
    if (!providerMetric && state === 'source_owned') {
      addUnknown(`${field}_cannot_be_source_owned_for_${evidence.provenance}`)
    }
    if (ARENA_VERIFIED_DIMENSIONS.has(field) && state === 'source_owned') {
      addUnknown(`${field}_must_be_verified_by_arena`)
    }
  }

  for (const reason of evidence.blockingReasons) {
    if (reason.state === 'unknown') addUnknown(reason.code)
    else addPartial(reason.code)
  }

  const deduped = unique(reasons)
  if (!hasUnknown && !hasPartial && evidence.quality === 'complete') {
    return { eligible: true, state: 'eligible', reasons: [] }
  }
  return {
    eligible: false,
    state: hasUnknown ? 'unknown' : 'partial',
    reasons: deduped,
  }
}

/**
 * Evaluate exactly the fields registered by one ranking methodology. Required
 * inputs must describe the same subject/source/run/window/currency snapshot;
 * optional fields outside the method do not downgrade the trader.
 */
export function evaluateRankingEligibility(
  rawInputs: unknown,
  rawMethodId: unknown,
  now: Date = new Date()
): MetricRankVerdict {
  if (typeof rawMethodId !== 'string') return invalid('ranking_methodology_unknown')
  const methodContract = METHOD_CONTRACT_REGISTRY[rawMethodId]
  if (!methodContract) return invalid('ranking_methodology_unknown')
  const inputRecord = objectOrNull(rawInputs)
  if (!inputRecord) return invalid('ranking_inputs_invalid')

  const reasons: string[] = []
  let state: MetricRankState = 'eligible'
  const parsedInputs: RankingMetricInput[] = []

  for (const metric of methodContract.requiredMetrics) {
    const rawInput = inputRecord[metric]
    if (rawInput === undefined) {
      reasons.push(`${metric}:evidence_unknown`)
      state = 'unknown'
      continue
    }
    const parsed = rankingMetricInputSchema.safeParse(rawInput)
    if (parsed.success) {
      parsedInputs.push(parsed.data)
      if (parsed.data.evidence.metric !== metric) {
        reasons.push(`${metric}:evidence_mismatch`)
        state = 'unknown'
        continue
      }
    }
    const verdict = evaluateMetricRankEligibility(rawInput, now)
    if (!verdict.eligible) {
      reasons.push(...verdict.reasons.map((reason) => `${metric}:${reason}`))
      if (verdict.state === 'unknown') state = 'unknown'
      else if (state === 'eligible') state = 'partial'
    }
  }

  const reference = parsedInputs[0]
  if (reference) {
    const referenceAsOf = Date.parse(reference.binding.asOf)
    const referenceSourceContract = SOURCE_CONTRACT_REGISTRY[reference.binding.sourceId]
    const referenceFieldContract = referenceSourceContract
      ? findRegisteredField(reference, referenceSourceContract)
      : null
    for (const input of parsedInputs) {
      const { binding } = input
      if (binding.subjectKey !== reference.binding.subjectKey) {
        reasons.push(`${input.evidence.metric}:subject_mismatch`)
        state = 'unknown'
      }
      if (binding.sourceId !== reference.binding.sourceId) {
        reasons.push(`${input.evidence.metric}:source_mismatch`)
        state = 'unknown'
      }
      if (binding.sourceRunId !== reference.binding.sourceRunId) {
        reasons.push(`${input.evidence.metric}:source_run_mismatch`)
        state = 'unknown'
      }
      if (binding.sourceContractVersion !== reference.binding.sourceContractVersion) {
        reasons.push(`${input.evidence.metric}:source_contract_version_mismatch`)
        state = 'unknown'
      }
      const sourceContract = SOURCE_CONTRACT_REGISTRY[binding.sourceId]
      const fieldContract = sourceContract ? findRegisteredField(input, sourceContract) : null
      if (
        referenceFieldContract &&
        fieldContract &&
        fieldContract.metricSetId !== referenceFieldContract.metricSetId
      ) {
        reasons.push(`${input.evidence.metric}:metric_set_mismatch`)
        state = 'unknown'
      }
      if (
        binding.window.key !== reference.binding.window.key ||
        binding.window.startAt !== reference.binding.window.startAt ||
        binding.window.endAt !== reference.binding.window.endAt
      ) {
        reasons.push(`${input.evidence.metric}:window_mismatch`)
        state = 'unknown'
      }
      if (binding.currency !== reference.binding.currency) {
        reasons.push(`${input.evidence.metric}:currency_mismatch`)
        state = 'unknown'
      }
      if (Math.abs(Date.parse(binding.asOf) - referenceAsOf) > methodContract.maxAsOfSkewMs) {
        reasons.push(`${input.evidence.metric}:source_as_of_skew_exceeded`)
        state = 'unknown'
      }
      if (binding.window.key !== methodContract.windowKey) {
        reasons.push(`${input.evidence.metric}:method_window_mismatch`)
        state = 'unknown'
      }
      if (binding.currency !== methodContract.comparisonCurrency) {
        reasons.push(`${input.evidence.metric}:method_currency_mismatch`)
        state = 'unknown'
      }
    }
  }

  const deduped = unique(reasons)
  return {
    eligible: deduped.length === 0,
    state: deduped.length === 0 ? 'eligible' : state,
    reasons: deduped,
  }
}
