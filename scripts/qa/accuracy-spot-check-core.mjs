/**
 * Pure parts of the accuracy spot check (issue #952): which traders to sample,
 * how the two sides are brought to one unit, how a pair of values is judged,
 * and how the result is tabulated. No network, no clock, no file access: the
 * CLI (accuracy-spot-check.ts) owns all of that.
 */

/**
 * Gap between two board requests to one of the board-mode sources, in ms.
 *
 * The worker paces every source at arena.sources.rate_budget_ms (FetchSession
 * → PacedGate, lib/ingest/fetch/fetcher.ts). That value lives in the database,
 * which this tool does not read, so it is written here per source. For all
 * eight board-mode sources it is the column default, 2500
 * (supabase/migrations/20260610223356_arena_schema_and_dimensions.sql: the
 * seed rows set no rate_budget_ms, and no later migration in the repository
 * changes it for these sources). The bitget adapter depends on it: faster
 * unsigned board requests are silently answered with empty rows
 * (lib/ingest/adapters/bitget/index.ts captureLeaderboard).
 */
export const BOARD_SOURCE_GAP_MS = 2_500

/**
 * Gap the tool keeps between board requests of `entry`: the larger of the
 * tool's own floor and the source's pace. Never below the floor.
 */
export function boardRequestGapMs(entry, floorMs) {
  const own = toNumber(entry?.boardGapMs)
  return own === null ? floorMs : Math.max(floorMs, own)
}

/**
 * Public ranking platform → the ingest adapter that reads the same exchange.
 *
 * `platform` is the name the public API uses (`/api/rankings?platform=`),
 * `slug` is the arena.sources slug the adapter is written against (some
 * adapters branch on it), `meta` carries only the board selector the adapter
 * reads from sources.meta. Endpoints are NOT repeated here: every adapter
 * falls back to its own built-in public endpoint when meta.endpoints is
 * absent, which is exactly the request the worker sends. `unverifiable` marks
 * a board the adapter cannot read per trader; it is reported, never asked.
 *
 * `boardWindows` (issue #989) lists the windows the exchange's own board
 * request ranks natively (arena.sources.timeframes_native), for the sources
 * whose board request is a JSON replay a plain HTTPS session can send. Only
 * these sources can be checked in board mode, and only in these windows:
 * kucoin's board is 30d-anchored, htx's 90d, mexc's 7d (their other public
 * windows are derived from profiles, so the board says nothing about them).
 * A source whose adapter reads its board from a real page (lbank, phemex:
 * session.capture) has no `boardWindows`. `boardPartial` marks a board whose
 * finished read is known not to be the whole board. `boardGapMs` is the
 * source's request pace (BOARD_SOURCE_GAP_MS).
 */
export const PLATFORM_CATALOG = Object.freeze([
  {
    platform: 'binance_futures',
    adapter: 'binance',
    slug: 'binance_futures',
    productType: 'futures',
    meta: { boardKey: 'futures' },
  },
  {
    platform: 'binance_spot',
    adapter: 'binance',
    slug: 'binance_spot',
    productType: 'spot',
    meta: { boardKey: 'spot' },
  },
  {
    platform: 'binance_web3',
    adapter: 'binance_web3',
    slug: 'binance_web3_bsc',
    productType: 'onchain',
    meta: {},
    boardWindows: ['7d', '30d', '90d'],
    boardGapMs: BOARD_SOURCE_GAP_MS,
  },
  {
    platform: 'bitget_futures',
    adapter: 'bitget',
    slug: 'bitget_futures',
    productType: 'futures',
    meta: { boardKey: 'futures' },
    boardWindows: ['7d', '30d', '90d'],
    boardGapMs: BOARD_SOURCE_GAP_MS,
    // lib/ingest/adapters/bitget/index.ts (bitgetLeaderboardMeta note, #715):
    // the futures board is read as two ROI-sorted segments that end at the
    // zero boundary, so a finished read holds only the non-zero rows, at most
    // about a third of the reported 9,433. It is never the whole board.
    boardPartial: 'exchange board is readable only for its non-zero rows (two ROI-sorted segments)',
  },
  {
    platform: 'bitget_spot',
    adapter: 'bitget',
    slug: 'bitget_spot',
    productType: 'spot',
    meta: { boardKey: 'spot' },
    boardWindows: ['7d', '30d', '90d'],
    boardGapMs: BOARD_SOURCE_GAP_MS,
    // lib/ingest/adapters/bitget/index.ts getProfile: spot traders get code
    // 30081 / a null statisticsDTO from the futures profile family, which
    // parses to zeros. Comparing against that would report false mismatches.
    unverifiable:
      'adapter has no profile endpoint for the spot board (futures family answers empty)',
  },
  {
    platform: 'bitget_cfd',
    adapter: 'bitget',
    slug: 'bitget_cfd',
    productType: 'cfd',
    meta: { boardKey: 'cfd' },
    boardWindows: ['7d', '30d', '90d'],
    boardGapMs: BOARD_SOURCE_GAP_MS,
  },
  {
    platform: 'bitunix',
    adapter: 'bitunix',
    slug: 'bitunix_futures',
    productType: 'futures',
    meta: {},
  },
  {
    platform: 'blofin',
    adapter: 'blofin',
    slug: 'blofin_futures',
    productType: 'futures',
    meta: { boardKey: 'futures' },
  },
  {
    platform: 'blofin_spot',
    adapter: 'blofin',
    slug: 'blofin_spot',
    productType: 'spot',
    meta: { boardKey: 'spot' },
  },
  { platform: 'btcc', adapter: 'btcc', slug: 'btcc_futures', productType: 'futures', meta: {} },
  {
    platform: 'bybit',
    adapter: 'bybit_copytrade',
    slug: 'bybit_copytrade',
    productType: 'futures',
    meta: {},
  },
  {
    platform: 'gateio',
    adapter: 'gate',
    slug: 'gate_futures',
    productType: 'futures',
    meta: { boardKey: 'futures' },
  },
  { platform: 'gmx', adapter: 'gmx', slug: 'gmx', productType: 'onchain', meta: {} },
  {
    platform: 'htx_futures',
    adapter: 'htx',
    slug: 'htx_futures',
    productType: 'futures',
    meta: { boardKey: 'futures' },
    boardWindows: ['90d'],
    boardGapMs: BOARD_SOURCE_GAP_MS,
  },
  {
    platform: 'htx_spot',
    adapter: 'htx',
    slug: 'htx_spot',
    productType: 'spot',
    meta: { boardKey: 'spot' },
    boardWindows: ['90d'],
    boardGapMs: BOARD_SOURCE_GAP_MS,
  },
  {
    platform: 'kucoin',
    adapter: 'kucoin',
    slug: 'kucoin_futures',
    productType: 'futures',
    meta: {},
    boardWindows: ['30d'],
    boardGapMs: BOARD_SOURCE_GAP_MS,
  },
  { platform: 'lbank', adapter: 'lbank', slug: 'lbank_futures', productType: 'futures', meta: {} },
  {
    platform: 'mexc',
    adapter: 'mexc',
    slug: 'mexc_futures',
    productType: 'futures',
    meta: {},
    boardWindows: ['7d'],
    boardGapMs: BOARD_SOURCE_GAP_MS,
  },
  {
    platform: 'okx_futures',
    adapter: 'okx',
    slug: 'okx_futures',
    productType: 'futures',
    meta: { inst_type: 'SWAP' },
  },
  {
    platform: 'okx_spot',
    adapter: 'okx',
    slug: 'okx_spot',
    productType: 'spot',
    meta: { inst_type: 'SPOT' },
  },
  {
    platform: 'phemex',
    adapter: 'phemex',
    slug: 'phemex_futures',
    productType: 'futures',
    meta: {},
  },
  {
    platform: 'toobit_futures',
    adapter: 'toobit',
    slug: 'toobit_futures',
    productType: 'futures',
    meta: {},
  },
  {
    platform: 'xt',
    adapter: 'xt',
    slug: 'xt_futures',
    productType: 'futures',
    meta: { boardKey: 'futures' },
  },
])

export const WINDOWS = Object.freeze(['7d', '30d', '90d'])
export const FIELDS = Object.freeze(['roi', 'pnl', 'win_rate', 'max_drawdown'])
/** The two fields issue #952 sets the 98% bar on. */
export const HEADLINE_FIELDS = Object.freeze(['roi', 'pnl'])

export function windowDays(window) {
  const days = { '7d': 7, '30d': 30, '90d': 90 }[window]
  if (!days) throw new TypeError(`unknown window "${window}"`)
  return days
}

// ── Sampling ────────────────────────────────────────────────────────────────

/** mulberry32: small deterministic PRNG, so one seed always picks one sample. */
export function seededFraction(seed) {
  let t = (Number(seed) >>> 0) + 0x6d2b79f5
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

/**
 * Indexes (0-based, ascending) of the rows to check out of `total` ranked rows:
 * the top `top` rows (what most readers look at), then one row from each of
 * `size - top` equal-width strata over the rest, all at the same seeded offset
 * (systematic sampling). The tail is covered evenly instead of by luck, and the
 * same (total, size, seed) always gives the same rows.
 */
export function sampleIndexes(total, size, { top = 5, seed = 952 } = {}) {
  if (!Number.isInteger(total) || total < 0)
    throw new TypeError('total must be a non-negative integer')
  if (!Number.isInteger(size) || size < 1) throw new TypeError('size must be a positive integer')
  if (total <= size) return Array.from({ length: total }, (_, i) => i)
  const head = Math.min(top, size)
  const picked = Array.from({ length: head }, (_, i) => i)
  const strata = size - head
  if (strata === 0) return picked
  const width = (total - head) / strata
  const offset = seededFraction(seed)
  for (let i = 0; i < strata; i += 1) {
    picked.push(Math.min(total - 1, head + Math.floor((i + offset) * width)))
  }
  return [...new Set(picked)].sort((a, b) => a - b)
}

export function sampleTraders(traders, size, options) {
  return sampleIndexes(traders.length, size, options).map((index) => ({
    ...traders[index],
    board_position: index + 1,
  }))
}

/**
 * Order in which a sample is read when the request budget may run out before
 * the sample does: rank 1 first, then the rest in a seeded shuffle, so a
 * truncated run still covers the whole board instead of only its top.
 */
export function executionOrder(sample, seed = 952) {
  if (sample.length <= 1) return [...sample]
  const [first, ...rest] = sample
  for (let i = rest.length - 1; i > 0; i -= 1) {
    const j = Math.floor(seededFraction(Number(seed) + i) * (i + 1))
    ;[rest[i], rest[j]] = [rest[j], rest[i]]
  }
  return [first, ...rest]
}

// ── Unit normalisation ──────────────────────────────────────────────────────

/** A finite number, or null. Numeric strings count; '', NaN, ±Infinity do not. */
export function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/**
 * Drawdown is published as a positive percent; an exchange payload may report
 * the same loss as a negative number. Compare the size of the loss.
 */
export function drawdownMagnitude(value) {
  const number = toNumber(value)
  return number === null ? null : Math.abs(number)
}

/**
 * One row of `/api/rankings` → comparison units: roi, win_rate and
 * max_drawdown in percent (5.87 means 5.87%), pnl in the board's quote
 * currency.
 */
export function normalisePublished(trader) {
  return {
    roi: toNumber(trader?.roi),
    pnl: toNumber(trader?.pnl),
    win_rate: toNumber(trader?.win_rate),
    max_drawdown: drawdownMagnitude(trader?.max_drawdown),
  }
}

/**
 * One adapter `ParsedStats` block → the same units. The adapter parser is
 * where the exchange's own convention (fraction, E4 integer, percent string)
 * becomes percent; this function only renames and takes the drawdown size, so
 * a parser that forgets a ×100 shows up here as a mismatch instead of being
 * silently corrected.
 */
export function normaliseExchange(stats) {
  if (!stats) return { roi: null, pnl: null, win_rate: null, max_drawdown: null }
  return {
    roi: toNumber(stats.roi),
    pnl: toNumber(stats.pnl),
    win_rate: toNumber(stats.winRate),
    max_drawdown: drawdownMagnitude(stats.mdd),
  }
}

// ── Board mode (issue #989) ─────────────────────────────────────────────────

export const MODES = Object.freeze(['profile', 'board'])

/** Capture endings that mean the exchange's board was read to its own end. */
const NATURAL_BOARD_ENDS = new Set([
  'reported_population_reached',
  'reported_page_count_reached',
  'short_page',
  'empty_page',
  'cursor_exhausted',
])

export function boardReadToEnd(terminationReason) {
  return NATURAL_BOARD_ENDS.has(terminationReason)
}

function pathValue(payload, path) {
  let value = payload
  for (const key of path) {
    if (value === null || typeof value !== 'object') return undefined
    value = value[key]
  }
  return value
}

/**
 * What a finished (or failed) adapter board capture says about its own size:
 * rows and pages the exchange answered, and the totals the board reported.
 *
 * The row total is in one of two places. A total-mode capture records it per
 * page (`sourceReports.population`). A capture declared `reported_total_drift`
 * (bitget_spot, bitget_cfd, mexc) has that field cleared by the capture
 * library on purpose, because there the total is drift evidence and not a
 * population claim; it is kept only in
 * `completeness.board_version.reported_totals`, and its last value is used. A
 * board that reports a page count instead (binance_web3: declared end signal
 * `page_count`) has it read from the last answered page at the declared path.
 *
 * Duck-typed on LeaderboardCapture / PartitionedNumericLeaderboardCapture.
 */
export function boardCaptureFacts(capture) {
  const answered = (capture?.sourcePages ?? []).filter(
    (page) => page.httpStatus >= 200 && page.httpStatus < 300
  )
  const perPage = (name) =>
    answered
      .map((page) => page.sourceReports?.[name])
      .filter((report) => report?.state === 'reported')
      .pop()?.value ?? null
  const completeness = capture?.completeness ?? null
  const version = completeness?.board_version
  const driftTotal = version?.kind === 'reported_total_drift' ? version.reported_totals.last : null
  const endSignal = completeness?.declaration?.end_signal
  const declaredPageCount =
    endSignal?.kind === 'page_count' && answered.length > 0
      ? toNumber(pathValue(answered[answered.length - 1].rawPage?.payload, endSignal.path))
      : null
  return {
    terminationReason: capture?.terminationReason ?? null,
    sourceRows: answered.reduce((sum, page) => sum + page.sourceRowCount, 0),
    pagesRead: answered.length,
    reportedTotal: perPage('population') ?? driftTotal,
    reportedPageCount: perPage('page_count') ?? declaredPageCount,
  }
}

/**
 * Whether the exchange board was read whole: true, false, or null when it
 * cannot be told; with the reason when it is not true.
 *
 * The capture's ending alone is not enough: `empty_page` and `short_page`
 * only say that one page was empty or not full, and an exchange that throttles
 * answers an empty page in the middle of a board (bitget does, silently, when
 * asked too fast). So a natural ending counts only when the board's own
 * numbers bear it out:
 *  - the board reports a row total: the rows read (before parsing or dedupe,
 *    as the capture counts them) must reach it;
 *  - else it reports a page count: the pages read must reach it;
 *  - else the ending is an explicit cursor exhaustion: taken as the end;
 *  - else there is nothing to check the ending against: unknown (null).
 * `partialCoverage` is a catalog note for a board whose natural ending is
 * known not to cover the whole board (bitget_futures): never complete.
 *
 * @param {{ terminationReason?: string | null, sourceRows?: number | null,
 *   pagesRead?: number | null, reportedTotal?: number | null,
 *   reportedPageCount?: number | null, partialCoverage?: string | null }} read
 * @returns {{ complete: boolean | null, reason: string | null }}
 */
export function boardReadComplete({
  terminationReason = null,
  sourceRows = null,
  pagesRead = null,
  reportedTotal = null,
  reportedPageCount = null,
  partialCoverage = null,
} = {}) {
  if (!boardReadToEnd(terminationReason)) {
    return { complete: false, reason: `board capture ended as ${terminationReason ?? 'unknown'}` }
  }
  if (partialCoverage) return { complete: false, reason: partialCoverage }
  const total = toNumber(reportedTotal)
  if (total !== null) {
    const rows = toNumber(sourceRows) ?? 0
    return rows >= total
      ? { complete: true, reason: null }
      : {
          complete: false,
          reason: `ended as ${terminationReason} after ${rows} rows, but the exchange reports ${total}`,
        }
  }
  const pageCount = toNumber(reportedPageCount)
  if (pageCount !== null) {
    const pages = toNumber(pagesRead) ?? 0
    return pages >= pageCount
      ? { complete: true, reason: null }
      : {
          complete: false,
          reason: `ended as ${terminationReason} after ${pages} pages, but the exchange reports ${pageCount}`,
        }
  }
  if (terminationReason === 'cursor_exhausted') return { complete: true, reason: null }
  return {
    complete: null,
    reason: `ended as ${terminationReason}, and the exchange reported no total to check that against`,
  }
}

/** Whether `entry` can be checked in board mode for `window`. */
export function boardWindowSupported(entry, window) {
  return Array.isArray(entry?.boardWindows) && entry.boardWindows.includes(window)
}

/**
 * One adapter `ParsedLeaderboardRow` → the shape `normaliseExchange` reads.
 * Only a rename: the board parser is where the exchange's units become
 * percent, exactly as the profile parser is in profile mode. Win rate and
 * drawdown are present only on boards that carry them.
 */
export function boardRowStats(row) {
  return {
    roi: row?.headlineRoi ?? null,
    pnl: row?.headlinePnl ?? null,
    winRate: row?.headlineWinRate ?? null,
    mdd: row?.headlineMdd ?? null,
  }
}

/**
 * Join the published board and the exchange board on the trader id
 * (`trader_key` = the parser's `exchangeTraderId`, compared as exact strings).
 *
 * A trader on one board only is listed, not judged (what the count means
 * depends on whether the other board was read whole: boardMembership). A
 * repeated id keeps its first (best-ranked) row on either side: an exchange
 * board that lists several accounts of one trader is published as the
 * best-ranked one, and a re-read page repeats rows.
 */
export function alignBoards(published, exchangeRows) {
  const exchange = new Map()
  let exchangeDuplicates = 0
  for (const row of exchangeRows) {
    const key = String(row?.exchangeTraderId ?? '')
    if (key === '') continue
    if (exchange.has(key)) exchangeDuplicates += 1
    else exchange.set(key, row)
  }
  const seen = new Set()
  const pairs = []
  const onlyPublished = []
  for (const [index, trader] of published.entries()) {
    const key = String(trader?.trader_key ?? '')
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    const row = exchange.get(key)
    if (row) pairs.push({ published: { ...trader, board_position: index + 1 }, exchange: row })
    else onlyPublished.push(key)
  }
  const onlyExchange = [...exchange.keys()].filter((key) => !seen.has(key))
  return {
    pairs,
    onlyPublished,
    onlyExchange,
    publishedTraders: seen.size,
    exchangeTraders: exchange.size,
    exchangeDuplicates,
  }
}

/**
 * The membership block of a board-mode summary.
 *
 * A trader on one board only is a membership change only if the OTHER board
 * was read whole; otherwise it may simply be a trader that was never read.
 * So `only_published` is a number only when the exchange board is complete,
 * and `only_exchange` only when the published board is complete; each is null
 * ("unknown") otherwise. An exchange board with no row read is all unknown.
 *
 * @param {ReturnType<typeof alignBoards>} alignment
 * `exchangeComplete` may be null (cannot be told): treated as not complete for
 * the counts, and kept as null in `exchange_complete`.
 *
 * @param {{ exchangeComplete?: boolean | null, publishedComplete?: boolean,
 *   terminationReason?: string | null, stopReason?: string | null }} state
 */
export function boardMembership(
  alignment,
  { exchangeComplete, publishedComplete, terminationReason = null, stopReason = null }
) {
  return {
    published_traders: alignment.publishedTraders,
    exchange_traders: alignment.exchangeTraders,
    on_both: alignment.pairs.length,
    only_published: exchangeComplete ? alignment.onlyPublished.length : null,
    only_exchange: publishedComplete ? alignment.onlyExchange.length : null,
    exchange_duplicate_rows: alignment.exchangeDuplicates,
    exchange_complete: exchangeComplete === null ? null : Boolean(exchangeComplete),
    published_complete: Boolean(publishedComplete),
    exchange_termination: terminationReason,
    exchange_stop_reason: stopReason,
  }
}

// ── Classification ──────────────────────────────────────────────────────────

/**
 * Tolerances. The two reads are hours apart (the published row's `updated_at`
 * is reported next to every result), and every window is a rolling one, so
 * equality is the wrong test.
 *
 * match — |ours − exchange| ≤ max(rel × larger magnitude, abs):
 *   rel 2%: the published board rounds roi to 4 decimals and pnl to cents, and
 *     exchanges re-mark open positions between reads; 2% keeps those and stays
 *     far below any unit error (×100) or sign error.
 *   abs floor: a relative test is meaningless near zero. 0.5 percentage points
 *     of ROI, 1 quote-currency unit of PnL, 1 percentage point of win rate and
 *     drawdown (one trade out of a hundred changes win rate by that much).
 * drift — not a match, but the gap is at most 25% of the larger magnitude, or
 *   at most 10× the abs floor. This is what a few hours of trading does to a
 *   rolling window; it is counted separately and never as agreement.
 *   A larger gap is also drift when the exchange's OWN recent series explains
 *   it: the adapter parses the profile's daily cumulative roi/pnl points, and
 *   if our value lies inside the range those points covered since our read
 *   (widened by the same 25% / 10-floor band, because a daily point hides the
 *   intraday high and low), the exchange itself showed that value a moment
 *   ago. Such a result is marked `explained_by: 'exchange_series'`.
 * mismatch — everything else, with the reason spelled out: `sign`, `unit_x100`
 *   (ratio within 80–125× either way), `magnitude` (≥10×), `large_gap`.
 *   A ×100 unit error is never inside the series range, so it cannot hide there.
 *
 * These numbers were fixed before the first run and are not tuned per source.
 */
export const TOLERANCE = Object.freeze({
  roi: Object.freeze({ rel: 0.02, abs: 0.5 }),
  pnl: Object.freeze({ rel: 0.02, abs: 1 }),
  win_rate: Object.freeze({ rel: 0.02, abs: 1 }),
  max_drawdown: Object.freeze({ rel: 0.02, abs: 1 }),
})
export const DRIFT_REL = 0.25
export const DRIFT_ABS_FLOORS = 10

/**
 * Range the exchange's cumulative series covered from `lookbackHours` before
 * its newest point, or null when the profile carries no such series. At least
 * the two newest points are used, since daily points can be a day apart.
 */
export function recentRange(points, lookbackHours) {
  const usable = (Array.isArray(points) ? points : [])
    .map((point) => ({ at: Date.parse(point?.ts ?? ''), value: toNumber(point?.value) }))
    .filter((point) => Number.isFinite(point.at) && point.value !== null)
    .sort((x, y) => x.at - y.at)
  if (usable.length === 0) return null
  const cutoff = usable[usable.length - 1].at - lookbackHours * 3_600_000
  const recent = usable.filter((point, index) => point.at >= cutoff || index >= usable.length - 2)
  const values = recent.map((point) => point.value)
  return { min: Math.min(...values), max: Math.max(...values), points: recent.length }
}

/** Lookback for recentRange: the published row's age plus one day of slack
 *  for the exchange's day boundary, never less than two days. */
export function lookbackHoursFor(ageHoursValue) {
  return Math.max(48, (toNumber(ageHoursValue) ?? 0) + 24)
}

export function classifyField(field, ours, exchange, history = null) {
  const tolerance = TOLERANCE[field]
  if (!tolerance) throw new TypeError(`unknown field "${field}"`)
  const a = toNumber(ours)
  const b = toNumber(exchange)
  if (a === null && b === null) return { status: 'both_missing', ours: a, exchange: b }
  if (a === null) return { status: 'missing_ours', ours: a, exchange: b }
  if (b === null) return { status: 'missing_exchange', ours: a, exchange: b }

  const diff = Math.abs(a - b)
  const larger = Math.max(Math.abs(a), Math.abs(b))
  const smaller = Math.min(Math.abs(a), Math.abs(b))
  const base = { ours: a, exchange: b, diff, rel: larger === 0 ? 0 : diff / larger }
  if (diff <= Math.max(tolerance.rel * larger, tolerance.abs)) return { status: 'match', ...base }

  // Both values are small: neither a sign nor a unit can be read off them.
  if (diff <= DRIFT_ABS_FLOORS * tolerance.abs) return { status: 'drift', ...base }

  // The exchange's own recent series passed through our value.
  if (history && toNumber(history.min) !== null && toNumber(history.max) !== null) {
    const low = Math.min(history.min, history.max, b)
    const high = Math.max(history.min, history.max, b)
    const band = Math.max(
      DRIFT_REL * Math.max(Math.abs(low), Math.abs(high)),
      DRIFT_ABS_FLOORS * tolerance.abs
    )
    if (a >= low - band && a <= high + band) {
      return { status: 'drift', explained_by: 'exchange_series', ...base }
    }
  }

  // A fraction against a percent: checked before the near-zero rule, because
  // the fraction side of a ×100 error is usually below the absolute floor.
  const ratio = smaller > 0 ? Math.abs(a) / Math.abs(b) : null
  const folded = ratio === null ? null : ratio >= 1 ? ratio : 1 / ratio
  if (folded !== null && a * b > 0 && folded >= 80 && folded <= 125) {
    return { status: 'mismatch', kind: 'unit_x100', ratio, ...base }
  }

  // One side is (near) zero and the other is not: no ratio to speak of.
  if (smaller <= tolerance.abs) return { status: 'mismatch', kind: 'large_gap', ...base }

  if (a * b < 0) return { status: 'mismatch', kind: 'sign', ...base }
  if (folded >= 10) return { status: 'mismatch', kind: 'magnitude', ratio, ...base }
  if (diff <= DRIFT_REL * larger) return { status: 'drift', ratio, ...base }
  return { status: 'mismatch', kind: 'large_gap', ratio, ...base }
}

/** All four fields of one trader. */
export function classifyTrader(published, exchangeStats, histories = {}) {
  const ours = normalisePublished(published)
  const theirs = normaliseExchange(exchangeStats)
  return Object.fromEntries(
    FIELDS.map((field) => [
      field,
      classifyField(field, ours[field], theirs[field], histories[field] ?? null),
    ])
  )
}

/**
 * Board mode only: how old a published row may be for a large gap to be
 * called a mismatch, in minutes.
 *
 * A board row is one number with no history: unlike a profile, it carries no
 * daily series to show whether the exchange passed through our value since we
 * read it. An exchange board is refreshed on the order of minutes, and one
 * closed position moves ROI and PnL by any amount, sign included (htx_futures
 * 90D, 2026-12-15: a run of accounts closed positions within 2.5 hours of our
 * read; win rate was exactly one winning trade higher, drawdown equal). So
 * past this age a large gap cannot be told from elapsed time, and it is
 * neither agreement nor disagreement.
 */
export const BOARD_TIMING_MAX_AGE_MINUTES = 30

/** Mismatch kinds that elapsed time can produce. A ×100 unit error is not one
 *  of them: it is the error this tool exists to find and is never excused. */
const TIMING_KINDS = new Set(['sign', 'magnitude', 'large_gap'])

/**
 * All four fields of one trader in board mode: `classifyTrader` unchanged (no
 * series, same tolerances), then every sign / magnitude / large-gap mismatch
 * on a published row older than BOARD_TIMING_MAX_AGE_MINUTES (or of unknown
 * age) becomes `timing_undetermined`, keeping the would-be kind in `gap_kind`.
 * Match and drift are untouched; a row within the age limit is judged as in
 * profile mode. The age is in minutes and must not be rounded (ageMinutes):
 * the rounded hours shown in reports would move the boundary by minutes.
 */
export function classifyBoardTrader(published, boardRow, ageMinutesValue) {
  const fields = classifyTrader(published, boardRowStats(boardRow))
  const age = toNumber(ageMinutesValue)
  if (age !== null && age <= BOARD_TIMING_MAX_AGE_MINUTES) return fields
  for (const [field, outcome] of Object.entries(fields)) {
    if (outcome.status !== 'mismatch' || !TIMING_KINDS.has(outcome.kind)) continue
    const { kind, ...rest } = outcome
    fields[field] = { ...rest, status: 'timing_undetermined', gap_kind: kind }
  }
  return fields
}

/** Exact age of the published row at the exchange read, in minutes (not
 *  rounded: this is what the board-mode age limit is compared against). */
export function ageMinutes(updatedAt, nowIso) {
  const then = Date.parse(updatedAt ?? '')
  const now = Date.parse(nowIso ?? '')
  if (!Number.isFinite(then) || !Number.isFinite(now)) return null
  return (now - then) / 60_000
}

/**
 * The time a published row's numbers date from (#1199). `data_as_of` is the
 * row's own data time, written by the scoring worker: on a derived board, or
 * where a metric comes from a profile capture, it is older than `updated_at`,
 * which is only the source's board watermark and is the same for every row.
 * A row without a readable `data_as_of` (written before the worker recorded
 * it, or an API that does not return it yet) falls back to `updated_at`, and
 * the basis says which one was used so an age is never read as more exact
 * than it is.
 */
const ISO_UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/

/**
 * Only a derived period's ROI and PnL date from data_as_of. On a native
 * board they come from the board capture (updated_at); data_as_of there is
 * pulled back by profile-attested risk metrics (Sharpe, drawdown), which the
 * check does not compare as headline figures, and would overstate the age by
 * many hours (blofin 7D: board 2 h old, row times 17 h, #1199). `derived` is
 * whether the source's period is derived per the public capabilities; when it
 * is not known (false or null) the watermark is used.
 *
 * @param {{ updated_at?: string | null, data_as_of?: string | null } | null | undefined} row
 * @param {string | null} [readAt] when the exchange side was read
 * @param {boolean | null} [derived]
 * @returns {{ at: string | null, basis: 'row' | 'source' | 'unknown' }}
 */
export function publishedRowTime(row, readAt = null, derived = null) {
  const source = typeof row?.updated_at === 'string' ? row.updated_at : null
  const fallback = { at: source, basis: source === null ? 'unknown' : 'source' }
  if (derived !== true) return fallback
  const own = typeof row?.data_as_of === 'string' ? row.data_as_of : null
  if (own === null || !ISO_UTC_INSTANT.test(own)) return fallback
  const ownMs = Date.parse(own)
  if (!Number.isFinite(ownMs)) return fallback
  // A row's data cannot be newer than its board watermark, nor than the
  // moment the exchange was read: such a value is wrong, and using it would
  // produce a negative or too-small age that slips under the board-mode
  // timing limit (review of #1281).
  const sourceMs = Date.parse(source ?? '')
  if (Number.isFinite(sourceMs) && ownMs > sourceMs) return fallback
  const readMs = Date.parse(readAt ?? '')
  if (Number.isFinite(readMs) && ownMs > readMs) return fallback
  return { at: own, basis: 'row' }
}

/** The same age rounded to 0.1 h, for display. */
/**
 * Public platform name → the periods ('7' | '30' | '90') its source has as
 * derived boards, from the public capabilities object
 * ({ [slug]: { publicSource, timeframes: { '7': 'native' | 'derived' | ... } } }).
 * A public name behind several slugs is derived for a period when any is.
 */
export function derivedPeriodsByPlatform(capabilities) {
  const out = new Map()
  if (!capabilities || typeof capabilities !== 'object') return out
  for (const capability of Object.values(capabilities)) {
    const platform = capability?.publicSource
    if (typeof platform !== 'string' || platform === '') continue
    for (const [period, state] of Object.entries(capability?.timeframes ?? {})) {
      if (state !== 'derived') continue
      if (!out.has(platform)) out.set(platform, new Set())
      out.get(platform).add(period)
    }
  }
  return out
}

export function ageHours(updatedAt, nowIso) {
  const then = Date.parse(updatedAt ?? '')
  const now = Date.parse(nowIso ?? '')
  if (!Number.isFinite(then) || !Number.isFinite(now)) return null
  return Math.round(((now - then) / 3_600_000) * 10) / 10
}

/**
 * Why an exchange read failed, in words a reader can act on. `blocked`,
 * `needs_browser`, `needs_routing` and `no_profile` are properties of the
 * source (the tool stops asking);
 * `not_found` and `no_window` are properties of one trader.
 */
export function classifyFetchError(error) {
  const name = error?.name ?? ''
  const message = String(error?.message ?? error ?? '')
  const status = Number(error?.status)
  if (name === 'NeedsBrowserError')
    return { kind: 'needs_browser', reason: `needs a browser (${message})` }
  if (/portfolio_id in traders\.meta/.test(message)) {
    return {
      kind: 'needs_routing',
      reason: 'profile is routed by an id the public board does not publish (portfolio_id)',
    }
  }
  if (/surface not supported/.test(message)) {
    return {
      kind: 'no_profile',
      reason: 'adapter has no per-trader public endpoint (board-only source)',
    }
  }
  if (name === 'RequestBudgetError') return { kind: 'budget', reason: 'request budget spent' }
  if (name === 'BlockedUpstreamError' || [401, 403, 429].includes(status)) {
    const code =
      Number.isFinite(status) && status > 0
        ? status
        : (message.match(/\b(401|403|429)\b/)?.[1] ?? '403')
    return { kind: 'blocked', reason: `HTTP ${code} without a browser session` }
  }
  if (name === 'UpstreamGoneError' || status === 404 || status === 410) {
    return { kind: 'not_found', reason: 'exchange answers 404/410 for this trader' }
  }
  if (name === 'TimeoutError' || name === 'AbortError' || /timed? ?out|aborted/i.test(message)) {
    return { kind: 'timeout', reason: 'request timed out' }
  }
  const blockedStatus = message.match(/\b(401|403|429)\b/)
  if (blockedStatus)
    return { kind: 'blocked', reason: `HTTP ${blockedStatus[1]} without a browser session` }
  return { kind: 'error', reason: message.slice(0, 160) || 'unknown error' }
}

// ── Tabulation ──────────────────────────────────────────────────────────────

// timing_undetermined exists in board mode only (classifyBoardTrader).
const SEVERITY = { match: 0, drift: 1, timing_undetermined: 2, mismatch: 3 }

/** Worst of the headline fields (roi, pnl) that both sides have. */
export function traderVerdict(fields) {
  let verdict = null
  for (const field of HEADLINE_FIELDS) {
    const status = fields?.[field]?.status
    if (!(status in SEVERITY)) continue
    if (verdict === null || SEVERITY[status] > SEVERITY[verdict]) verdict = status
  }
  return verdict ?? 'missing'
}

function emptyFieldCounts() {
  return {
    compared: 0,
    match: 0,
    drift: 0,
    drift_explained_by_series: 0,
    mismatch: 0,
    missing_ours: 0,
    missing_exchange: 0,
  }
}

/**
 * One source × window. `results` are per-trader records:
 *   { trader_key, board_position, age_hours, fields } when the exchange answered,
 *   { trader_key, board_position, unverified: { kind, reason } } when it did not.
 *
 * `mode` is how the exchange side was read: 'profile' (one request set per
 * sampled trader) or 'board' (the exchange's board, joined on trader id). In
 * board mode `sampled` is every trader on both boards, and `board` is the
 * membership block (boardMembership).
 *
 * @param {string} platform
 * @param {string} window
 * @param {any[]} results
 * @param {{ mode?: string, board?: ReturnType<typeof boardMembership> | null }} [options]
 */
export function summariseCombo(platform, window, results, { mode = 'profile', board = null } = {}) {
  if (!MODES.includes(mode)) throw new TypeError(`unknown mode "${mode}"`)
  const summary = {
    platform,
    window,
    mode,
    ...(mode === 'board' ? { board } : {}),
    sampled: results.length,
    compared: 0,
    match: 0,
    drift: 0,
    mismatch: 0,
    // Board mode: traders whose worst headline field is a gap too old to
    // judge. Counted apart: not in `compared`, not agreement, not mismatch.
    ...(mode === 'board' ? { timing_undetermined: 0 } : {}),
    missing: 0,
    unverified: 0,
    not_attempted: 0,
    unverified_reasons: {},
    fields: Object.fromEntries(
      FIELDS.map((field) => [
        field,
        { ...emptyFieldCounts(), ...(mode === 'board' ? { timing_undetermined: 0 } : {}) },
      ])
    ),
    worst: [],
    // Which time each read trader's age was taken from (#1199): its own data
    // time ('row'), the source's board watermark ('source'), or none.
    age_basis: { row: 0, source: 0, unknown: 0 },
  }
  for (const result of results) {
    if (!result.unverified && result.age_basis in summary.age_basis) {
      summary.age_basis[result.age_basis] += 1
    }
    if (result.unverified?.kind === 'budget') {
      summary.not_attempted += 1
      continue
    }
    if (result.unverified) {
      summary.unverified += 1
      const reason = result.unverified.reason
      summary.unverified_reasons[reason] = (summary.unverified_reasons[reason] ?? 0) + 1
      continue
    }
    const verdict = traderVerdict(result.fields)
    if (verdict === 'missing') summary.missing += 1
    else if (verdict === 'timing_undetermined') summary.timing_undetermined += 1
    else {
      summary.compared += 1
      summary[verdict] += 1
    }
    for (const field of FIELDS) {
      const outcome = result.fields[field]
      const counts = summary.fields[field]
      if (outcome.status === 'both_missing') continue
      if (outcome.status === 'missing_ours' || outcome.status === 'missing_exchange') {
        counts[outcome.status] += 1
        continue
      }
      if (outcome.status !== 'timing_undetermined') counts.compared += 1
      counts[outcome.status] += 1
      if (outcome.explained_by === 'exchange_series') counts.drift_explained_by_series += 1
      if (outcome.status !== 'match') {
        summary.worst.push({
          trader_key: result.trader_key,
          board_position: result.board_position,
          field,
          status: outcome.status,
          kind: outcome.kind ?? outcome.gap_kind ?? null,
          explained_by: outcome.explained_by ?? null,
          ours: outcome.ours,
          exchange: outcome.exchange,
          rel: outcome.rel,
          age_hours: result.age_hours ?? null,
          age_basis: result.age_basis ?? null,
        })
      }
    }
  }
  // Mismatches before drift; sign and unit errors first among mismatches.
  const kindOrder = { sign: 0, unit_x100: 1, magnitude: 2, large_gap: 3 }
  summary.worst.sort(
    (x, y) =>
      SEVERITY[y.status] - SEVERITY[x.status] ||
      (kindOrder[x.kind] ?? 9) - (kindOrder[y.kind] ?? 9) ||
      y.rel - x.rel
  )
  return summary
}

export function rate(part, whole) {
  return whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : '—'
}

function formatNumber(value) {
  if (value === null || value === undefined) return '—'
  const abs = Math.abs(value)
  return abs >= 1000 ? value.toFixed(0) : abs >= 10 ? value.toFixed(2) : value.toFixed(4)
}

const KIND_LABEL = {
  sign: '**符号相反**',
  unit_x100: '**单位差 100 倍**',
  magnitude: '**数量级不同**',
  large_gap: '差距大',
}
const MODE_LABEL = { profile: '逐人详情', board: '整榜' }
const FIELD_LABEL = { roi: '收益率', pnl: '盈亏', win_rate: '胜率', max_drawdown: '最大回撤' }

const COMBO_HEADER =
  '| 来源 | 周期 | 抽样 | 已比对 | 一致 | 漂移 | 不一致 | 一侧缺值 | 未能核对 | 预算内未读 | 收益率一致率 | 盈亏一致率 |'
const COMBO_RULE =
  '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'

function comboRow(s) {
  return `| ${s.platform} | ${s.window} | ${s.sampled} | ${s.compared} | ${s.match} | ${s.drift} | ${s.mismatch} | ${s.missing} | ${s.unverified} | ${s.not_attempted} | ${rate(s.fields.roi.match, s.fields.roi.compared)} | ${rate(s.fields.pnl.match, s.fields.pnl.compared)} |`
}

const yesNo = (value) => (value === null ? '未知' : value ? '是' : '否')

/**
 * Board-mode sources: their own table, never added into the profile-mode
 * rows. The two modes read different exchange endpoints over different
 * populations (a sample against every shared trader), so one combined rate
 * would mean nothing.
 */
function renderBoardSection(summaries) {
  const lines = []
  lines.push('### 整榜比对（取交易所榜单，按交易员 id 与公开榜对齐）')
  lines.push('')
  lines.push(
    '两边榜上都有的交易员逐人全比，不抽样。「仅公开榜」只有在交易所榜读完时才是数字，「仅交易所榜」只有在公开榜读完时才是数字；这时它们是榜单成员变动，不算不一致。对侧没读完时写「未知（未读完）」：没读到的人和真正不在榜上的人分不开。整榜模式没有交易所的日序列，所以不存在「被交易所序列解释的漂移」，漂移只按容差判定。这张表的比率不与逐人详情模式的合并。'
  )
  lines.push('')
  lines.push(
    '| 来源 | 周期 | 公开榜人数 | 交易所榜读到人数 | 两边都有 | 仅公开榜 | 仅交易所榜 | 交易所榜读完 | 公开榜读完 |'
  )
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |')
  const only = (value) => value ?? '未知（未读完）'
  for (const s of summaries) {
    const b = s.board
    if (!b) {
      lines.push(`| ${s.platform} | ${s.window} | — | — | — | — | — | — | — |`)
      continue
    }
    lines.push(
      `| ${s.platform} | ${s.window} | ${b.published_traders} | ${b.exchange_traders} | ${b.on_both} | ${only(b.only_published)} | ${only(b.only_exchange)} | ${yesNo(b.exchange_complete)}${b.exchange_complete ? '' : `（${b.exchange_stop_reason ?? b.exchange_termination ?? '未知'}）`} | ${yesNo(b.published_complete)} |`
    )
  }
  lines.push('')
  lines.push(
    `「时间差未判定」：公开行比交易所读数早 ${BOARD_TIMING_MAX_AGE_MINUTES} 分钟以上（或数据龄未知），且差距大到本该判不一致（符号相反、数量级不同、差距大）。榜单没有日序列可以解释这段时间里的变化，所以这类不计入已比对，既不算一致也不算不一致。单位差 100 倍不受此规则影响，仍判不一致。`
  )
  lines.push('')
  lines.push(
    '| 来源 | 周期 | 两边都有 | 已比对 | 一致 | 漂移 | 不一致 | 时间差未判定 | 一侧缺值 | 未能核对 | 预算内未读 | 收益率 一致/漂移/不一致/时间差未判定 | 盈亏 一致/漂移/不一致/时间差未判定 |'
  )
  lines.push(
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |'
  )
  const cell = (f) => `${f.match} / ${f.drift} / ${f.mismatch} / ${f.timing_undetermined ?? 0}`
  for (const s of summaries) {
    lines.push(
      `| ${s.platform} | ${s.window} | ${s.board ? s.board.on_both : '—'} | ${s.compared} | ${s.match} | ${s.drift} | ${s.mismatch} | ${s.timing_undetermined ?? 0} | ${s.missing} | ${s.unverified} | ${s.not_attempted} | ${cell(s.fields.roi)} | ${cell(s.fields.pnl)} |`
    )
  }
  lines.push('')
  return lines
}

/**
 * Markdown: the per-source table, then mismatches and unverified sources.
 * Board-mode sources get their own section after the profile table; with no
 * board-mode source the output is what it always was.
 */
/**
 * An age for a table cell. When the table shows rows aged from their own data
 * time next to rows aged from the board watermark, a watermark age is only a
 * lower bound (a derived-board row can be much older) and is shown as '≥'.
 * `mixed` is decided over every summary in the table, not one source × window
 * (review of #1281): the details table lists all of them together. With no
 * row-time rows at all the cell is exactly as before.
 */
function ageCell(mixed, entry) {
  if (entry.age_hours == null) return '—'
  return mixed && entry.age_basis === 'source' ? `≥${entry.age_hours}` : `${entry.age_hours}`
}

export function renderMarkdown(summaries, { worstPerCombo = 5 } = {}) {
  const ageBasisMixed = summaries.some((s) => (s.age_basis?.row ?? 0) > 0)
  const profileSummaries = summaries.filter((s) => s.mode !== 'board')
  const boardSummaries = summaries.filter((s) => s.mode === 'board')
  const lines = []
  if (boardSummaries.length > 0 && profileSummaries.length > 0) {
    lines.push('### 逐人详情比对（抽样，取交易所的交易员详情）')
    lines.push('')
  }
  if (boardSummaries.length === 0 || profileSummaries.length > 0) {
    lines.push(COMBO_HEADER)
    lines.push(COMBO_RULE)
    for (const s of profileSummaries) lines.push(comboRow(s))
    lines.push('')
  }
  if (boardSummaries.length > 0) lines.push(...renderBoardSection(boardSummaries))
  // With both modes in one run the three tables below hold rows of either,
  // so every row names its mode. A profile-only run keeps its old columns.
  const mixed = boardSummaries.length > 0
  const modeHead = mixed ? ' 模式 |' : ''
  const modeRule = mixed ? ' --- |' : ''
  const modeCell = (s) => (mixed ? ` ${MODE_LABEL[s.mode] ?? MODE_LABEL.profile} |` : '')
  lines.push('### 其余字段（有则比）')
  lines.push('')
  // Board mode sets large old gaps aside for these two fields as well; they
  // are outside "已比对", so they get their own columns.
  const timingHead = mixed ? ' 胜率 时间差未判定 | 最大回撤 时间差未判定 |' : ''
  const timingRule = mixed ? ' ---: | ---: |' : ''
  const timingCells = (s) =>
    !mixed
      ? ''
      : s.mode === 'board'
        ? ` ${s.fields.win_rate.timing_undetermined ?? 0} | ${s.fields.max_drawdown.timing_undetermined ?? 0} |`
        : ' — | — |'
  lines.push(
    `| 来源 | 周期 |${modeHead} 胜率 已比对/一致/漂移/不一致 | 最大回撤 已比对/一致/漂移/不一致 |${timingHead}`
  )
  lines.push(`| --- | --- |${modeRule} --- | --- |${timingRule}`)
  for (const s of summaries) {
    if (s.compared + s.missing + (s.timing_undetermined ?? 0) === 0) continue
    const cell = (f) => `${f.compared} / ${f.match} / ${f.drift} / ${f.mismatch}`
    lines.push(
      `| ${s.platform} | ${s.window} |${modeCell(s)} ${cell(s.fields.win_rate)} | ${cell(s.fields.max_drawdown)} |${timingCells(s)}`
    )
  }
  lines.push('')
  lines.push('### 不一致与漂移明细（每个来源×周期最多列 ' + worstPerCombo + ' 条，不一致在前）')
  lines.push('')
  lines.push(
    `| 来源 | 周期 |${modeHead} 交易员 | 榜位 | 字段 | 判定 | 我方 | 交易所 | 相对差 | 数据龄(小时) |`
  )
  lines.push(`| --- | --- |${modeRule} --- | ---: | --- | --- | ---: | ---: | ---: | ---: |`)
  let listed = 0
  for (const s of summaries) {
    for (const w of s.worst.slice(0, worstPerCombo)) {
      listed += 1
      const verdict =
        w.status === 'timing_undetermined'
          ? `时间差未判定（${KIND_LABEL[w.kind] ?? w.kind}）`
          : w.status === 'mismatch'
            ? `不一致：${KIND_LABEL[w.kind] ?? w.kind}`
            : w.explained_by === 'exchange_series'
              ? '漂移（交易所自身序列近期经过此值）'
              : '漂移'
      lines.push(
        `| ${s.platform} | ${s.window} |${modeCell(s)} \`${w.trader_key}\` | ${w.board_position} | ${FIELD_LABEL[w.field]} | ${verdict} | ${formatNumber(w.ours)} | ${formatNumber(w.exchange)} | ${(w.rel * 100).toFixed(1)}% | ${ageCell(ageBasisMixed, w)} |`
      )
    }
  }
  if (listed === 0) lines.push(`| — | — |${mixed ? ' — |' : ''} — | — | — | 无 | — | — | — | — |`)
  lines.push('')
  lines.push('### 未能核对')
  lines.push('')
  lines.push(`| 来源 | 周期 |${modeHead} 条数 | 原因 |`)
  lines.push(`| --- | --- |${modeRule} ---: | --- |`)
  let unverified = 0
  for (const s of summaries) {
    for (const [reason, count] of Object.entries(s.unverified_reasons)) {
      unverified += 1
      lines.push(`| ${s.platform} | ${s.window} |${modeCell(s)} ${count} | ${reason} |`)
    }
  }
  if (unverified === 0) lines.push(`| — | — |${mixed ? ' — |' : ''} 0 | — |`)
  return lines.join('\n')
}
