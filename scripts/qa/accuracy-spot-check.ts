/**
 * Accuracy spot check (issue #952): are the published numbers the same as what
 * the exchange shows?
 *
 * For every public ranking source and window it samples traders from the
 * public, unauthenticated `/api/rankings`, asks the exchange for the same
 * trader and window through that source's own ingest adapter (the adapter's
 * `getProfile` request construction and `parseProfile` parser, unchanged), and
 * judges each field: match, drift, mismatch (sign / ×100 unit / magnitude), or
 * missing on one side. Rules and tolerances: accuracy-spot-check-core.mjs.
 *
 *   npx --no-install tsx scripts/qa/accuracy-spot-check.ts \
 *     [--windows 7d,30d,90d] [--sample 20] [--top 5] [--platforms gateio,bybit] \
 *     [--max-requests 600] [--depth 1000] [--seed 952] \
 *     [--board-platforms kucoin,binance_web3] [--board-max-pages 40] \
 *     [--json out.json] [--markdown out.md]
 *
 * Board mode (issue #989), for the sources named in --board-platforms: the
 * exchange side is the exchange's own board instead of one profile per
 * trader. The adapter's board request construction (`captureLeaderboard`) and
 * `parseLeaderboard` are used unchanged, the two boards are joined on the
 * trader id, and every trader on both is judged by the same field rules.
 * Traders on one board only are counted, not judged. It exists for sources
 * with no usable per-trader endpoint; it is offered only where the board
 * request is a JSON replay (PLATFORM_CATALOG `boardWindows`).
 *
 * READ-ONLY, and deliberately weak. It opens no browser, uses no proxy, cookie,
 * credential or database, and does not try to pass bot protection. The adapter
 * is handed a session that can only do plain HTTPS requests; a source whose
 * adapter needs a real page, or whose endpoint answers 401/403/429, is recorded
 * as "could not verify" with the reason, never as a pass. Every request is
 * bounded: ≥1.1 s between requests to one host, a hard cap on exchange
 * requests, and a timeout on each request and each trader.
 */

import { writeFileSync } from 'node:fs'
import '../../lib/ingest/adapters/register'
import { getAdapter } from '../../lib/ingest/core/adapter'
import type {
  ParsedLeaderboardRow,
  ParsedStats,
  RankingTimeframe,
  RawPage,
  SourceRow,
  Timeframe,
} from '../../lib/ingest/core/types'
import type { FetchSession, ReplayRequestTemplate } from '../../lib/ingest/fetch/types'
import {
  PLATFORM_CATALOG,
  WINDOWS,
  ageHours,
  ageMinutes,
  alignBoards,
  boardCaptureFacts,
  boardMembership,
  boardReadComplete,
  boardRequestGapMs,
  boardWindowSupported,
  classifyBoardTrader,
  classifyFetchError,
  classifyTrader,
  executionOrder,
  lookbackHoursFor,
  derivedPeriodsByPlatform,
  publishedRowTime,
  recentRange,
  renderMarkdown,
  sampleTraders,
  summariseCombo,
  windowDays,
} from './accuracy-spot-check-core.mjs'

const RANKINGS_URL = 'https://www.arenafi.org/api/rankings'
const CAPABILITIES_URL = 'https://www.arenafi.org/api/sources/capabilities'
const USER_AGENT = 'accuracy-spot-check/1.0'
const HOST_GAP_MS = 1_100
/** The public rankings API allows 30 requests a minute (x-ratelimit-limit). */
const OWN_API_GAP_MS = 2_200
const OWN_API_RETRIES = 2
const REQUEST_TIMEOUT_MS = 20_000
const TRADER_TIMEOUT_MS = 90_000
/** One exchange board: at most --board-max-pages requests, at the source's pace. */
const BOARD_TIMEOUT_MS = 300_000
const PAGE_LIMIT = 500
/** A source that fails this many traders in a row for a source-level reason
 *  (blocked, needs a browser, no public per-trader endpoint) is not asked again. */
const SOURCE_FAILURE_STREAK = 2
const SOURCE_LEVEL_FAILURES = new Set(['blocked', 'needs_browser', 'needs_routing', 'no_profile'])

class NeedsBrowserError extends Error {
  constructor(what: string) {
    super(what)
    this.name = 'NeedsBrowserError'
  }
}
/** A board read was already refused (401/403/429): nothing more is sent. */
class BoardBlockedError extends Error {
  constructor(public readonly status: number) {
    super(`board read stopped after HTTP ${status}`)
    this.name = 'BlockedUpstreamError'
  }
}
class RequestBudgetError extends Error {
  constructor() {
    super('exchange request budget spent')
    this.name = 'RequestBudgetError'
  }
}

interface Failure {
  kind: string
  reason: string
}
type TraderResult = Record<string, unknown> & { unverified?: Failure }
const BUDGET_SPENT: Failure = { kind: 'budget', reason: 'request budget spent' }

interface Args {
  windows: string[]
  sample: number
  top: number
  platforms: string[] | null
  maxRequests: number
  depth: number
  seed: number
  boardPlatforms: string[]
  boardMaxPages: number
  json: string | null
  markdown: string | null
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    windows: [...WINDOWS],
    sample: 20,
    top: 5,
    platforms: null,
    maxRequests: 600,
    depth: 1000,
    seed: 952,
    boardPlatforms: [],
    boardMaxPages: 40,
    json: null,
    markdown: null,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    const value = argv[i + 1]
    const positive = () => {
      if (!value || !/^[1-9][0-9]*$/.test(value))
        throw new Error(`${flag} needs a positive integer`)
      i += 1
      return Number(value)
    }
    const text = () => {
      if (!value) throw new Error(`${flag} needs a value`)
      i += 1
      return value
    }
    if (flag === '--windows') args.windows = text().split(',')
    else if (flag === '--sample') args.sample = positive()
    else if (flag === '--top') args.top = positive()
    else if (flag === '--platforms') args.platforms = text().split(',')
    else if (flag === '--max-requests') args.maxRequests = positive()
    else if (flag === '--depth') args.depth = positive()
    else if (flag === '--seed') args.seed = positive()
    else if (flag === '--board-platforms') args.boardPlatforms = text().split(',')
    else if (flag === '--board-max-pages') args.boardMaxPages = positive()
    else if (flag === '--json') args.json = text()
    else if (flag === '--markdown') args.markdown = text()
    else throw new Error(`unknown argument ${flag}`)
  }
  for (const window of args.windows) windowDays(window)
  return args
}

// ── The only network path ───────────────────────────────────────────────────
// Adapters call either the session below or the global fetch; both end here,
// so pacing, the cap and the timeout cannot be bypassed by an adapter.

const nativeFetch = globalThis.fetch
const nextAllowedAt = new Map<string, number>()
const counters = { exchange: 0, own: 0, cap: 600 }
/** Gap after an exchange request. A board read raises it to the source's own
 *  pace for its duration (boardRequestGapMs); it is never below HOST_GAP_MS. */
let exchangeGapMs = HOST_GAP_MS
/**
 * Set for the duration of one board read. The first 401/403/429 any exchange
 * answers is remembered here and every later request of that read is refused
 * before it is sent. The adapter's capture cannot be relied on for this: its
 * end-of-board re-reads record a refused answer and carry on.
 */
let boardGuard: { blockedStatus: number | null } | null = null
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function guardedFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = new URL(
    typeof input === 'string' || input instanceof URL ? String(input) : (input as Request).url
  )
  if (url.protocol !== 'https:') throw new Error(`refusing non-HTTPS request to ${url.host}`)
  const own = url.host === new URL(RANKINGS_URL).host
  if (!own && boardGuard && boardGuard.blockedStatus !== null) {
    throw new BoardBlockedError(boardGuard.blockedStatus)
  }
  if (!own && counters.exchange >= counters.cap) throw new RequestBudgetError()

  const now = Date.now()
  const at = Math.max(now, nextAllowedAt.get(url.host) ?? 0)
  nextAllowedAt.set(url.host, at + (own ? OWN_API_GAP_MS : exchangeGapMs))
  if (at > now) await sleep(at - now)
  if (own) counters.own += 1
  else counters.exchange += 1

  const headers = new Headers(
    init.headers ?? (input instanceof Request ? input.headers : undefined)
  )
  if (!headers.has('user-agent')) headers.set('user-agent', USER_AGENT)
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
  const response = await nativeFetch(input, { ...init, headers, signal })
  if (!own && boardGuard && [401, 403, 429].includes(response.status)) {
    boardGuard.blockedStatus = response.status
  }
  return response
}
globalThis.fetch = guardedFetch as typeof fetch

async function requestJson(
  template: ReplayRequestTemplate
): Promise<{ status: number; json: unknown }> {
  const headers: Record<string, string> = { ...template.headers }
  let body: string | undefined
  if (template.method === 'POST' && template.body !== undefined) {
    body = typeof template.body === 'string' ? template.body : JSON.stringify(template.body)
    if (!Object.keys(headers).some((name) => name.toLowerCase() === 'content-type')) {
      headers['content-type'] = 'application/json'
    }
  }
  const response = await guardedFetch(template.url, { method: template.method, headers, body })
  let json: unknown = null
  try {
    json = await response.json()
  } catch {
    // HTML challenge page or empty body: the adapter decides what null means.
  }
  return { status: response.status, json }
}

/**
 * A FetchSession that can only send plain HTTPS requests. `page()` hands back
 * a stand-in that accepts the adapter's warm-up navigation without sending
 * anything (there is no browser to warm) and remembers the origin so relative
 * replay URLs resolve; anything that needs a real page throws.
 */
function plainHttpSession(sourceSlug: string): FetchSession {
  let pageUrl = 'about:blank'
  const page = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'then') return undefined
        if (prop === 'goto') {
          return async (url: string) => {
            pageUrl = url
            return null
          }
        }
        if (prop === 'waitForLoadState' || prop === 'waitForTimeout') return async () => undefined
        if (prop === 'url') return () => pageUrl
        return () => {
          throw new NeedsBrowserError(`page.${String(prop)}`)
        }
      },
    }
  )
  const wrap = (answer: { status: number; json: unknown }) => ({
    status: () => answer.status,
    ok: () => answer.status >= 200 && answer.status < 300,
    json: async () => {
      if (answer.json === null) throw new SyntaxError('response is not JSON')
      return answer.json
    },
    text: async () => JSON.stringify(answer.json),
    headers: () => ({}),
  })
  const api = {
    get: async (url: string, options: { headers?: Record<string, string> } = {}) =>
      wrap(await requestJson({ url, method: 'GET', headers: options.headers ?? {} })),
    post: async (url: string, options: { headers?: Record<string, string>; data?: unknown } = {}) =>
      wrap(
        await requestJson({
          url,
          method: 'POST',
          headers: options.headers ?? {},
          body: options.data,
        })
      ),
  }
  const session = {
    sourceSlug,
    page: async () => page,
    api: async () => api,
    pageFetch: (template: ReplayRequestTemplate) =>
      requestJson({ ...template, url: new URL(template.url, pageUrl).toString() }),
    capture: async () => {
      throw new NeedsBrowserError('session.capture')
    },
    paced: <T>(fn: () => Promise<T>) => fn(),
    saveState: async () => undefined,
    close: async () => undefined,
  }
  return session as unknown as FetchSession
}

function sourceRow(
  entry: (typeof PLATFORM_CATALOG)[number],
  extraMeta: Record<string, unknown> = {}
): SourceRow {
  return {
    id: 0,
    slug: entry.slug,
    exchange_id: 0,
    product_type: entry.productType as SourceRow['product_type'],
    trader_kind_scope: 'mixed',
    adapter_slug: entry.adapter,
    leaderboard_url: null,
    timeframes_native: [7, 30, 90],
    timeframes_derived: [],
    tf_label_map: {},
    expected_count: null,
    deep_profile_topn: 0,
    positions_topn: 0,
    profile_cache_ttl: '0',
    copier_table_depth: 'none',
    currency: 'USDT',
    page_size: null,
    pagination_kind: null,
    cadence_tier_a: '0',
    cadence_tier_b: '0',
    cadence_tier_d: '0',
    fetch_region: 'local',
    rate_budget_ms: HOST_GAP_MS,
    phase: 0,
    serving_mode: 'serving',
    status: 'active' as SourceRow['status'],
    meta: { ...entry.meta, ...extraMeta },
  }
}

interface PublishedTrader {
  platform: string
  trader_key: string
  rank: number | null
  roi: number | null
  pnl: number | null
  win_rate: number | null
  max_drawdown: number | null
  updated_at: string | null
  /** The row's own data time (#1199); absent until the API returns it. */
  data_as_of?: string | null
}

/**
 * The published board of one platform × window, best first, up to `depth`.
 * `complete` is true only when the API itself said the board ended there
 * (`hasMore: false` on a page it did not fail closed): a board cut by `depth`,
 * or ended by a page the API withheld (`ranking_visibility: 'partial'`, which
 * also answers `hasMore: false`), is not known to be whole.
 */
async function readPublishedBoard(
  platform: string,
  window: string,
  depth: number
): Promise<{ traders: PublishedTrader[]; complete: boolean }> {
  const traders: PublishedTrader[] = []
  let complete = false
  for (let offset = 0; offset < depth; offset += PAGE_LIMIT) {
    const limit = Math.min(PAGE_LIMIT, depth - offset)
    const url = `${RANKINGS_URL}?window=${window}&platform=${platform}&limit=${limit}&offset=${offset}`
    let response = await guardedFetch(url, { headers: { accept: 'application/json' } })
    // Our own rate limit is a reason to wait, not a result. (An exchange's 429
    // is never retried: that source is recorded as could-not-verify.)
    for (let retry = 0; response.status === 429 && retry < OWN_API_RETRIES; retry += 1) {
      const reset = Number(response.headers.get('x-ratelimit-reset'))
      const wait = Number.isFinite(reset) && reset > Date.now() ? reset - Date.now() : 30_000
      await sleep(Math.min(wait, 65_000) + 1_000)
      response = await guardedFetch(url, { headers: { accept: 'application/json' } })
    }
    if (!response.ok) throw new Error(`rankings API ${response.status} for ${platform} ${window}`)
    const body = (await response.json()) as {
      data?: { traders?: PublishedTrader[]; hasMore?: boolean; ranking_visibility?: string }
    }
    const page = body.data?.traders
    if (!Array.isArray(page))
      throw new Error(`rankings API answer has no data.traders (${platform})`)
    traders.push(...page)
    if (body.data?.hasMore === false) {
      complete = body.data.ranking_visibility !== 'partial'
      break
    }
    if (!body.data?.hasMore || page.length < limit) break
  }
  return { traders, complete }
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error('trader read timed out')
          error.name = 'TimeoutError'
          reject(error)
        }, ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

interface ExchangeBoard {
  rows: ParsedLeaderboardRow[]
  readAt: string
  requests: number
  terminationReason: string | null
  /** Why the board was not read to its own end; null when it was. */
  stop: Failure | null
  /** Read whole: yes, no, or null when the exchange gave nothing to check it against. */
  complete: boolean | null
}

/**
 * The exchange's board for one source × window, through the adapter's own
 * `captureLeaderboard` (request construction, paging, end detection) and
 * `parseLeaderboard`. The page cap is the adapter's own `meta.max_pages`
 * knob, so a capped read ends as the adapter's `caller_limit`. A blocked or
 * failed request ends the read; pages already answered are kept and the board
 * is marked not read to its end. Nothing is retried here.
 */
async function readExchangeBoard(
  entry: (typeof PLATFORM_CATALOG)[number],
  window: string,
  session: FetchSession,
  maxPages: number,
  capReason: string
): Promise<ExchangeBoard> {
  const adapter = getAdapter(entry.adapter)
  const src = sourceRow(entry, { max_pages: maxPages })
  const timeframe = windowDays(window) as RankingTimeframe
  const readAt = new Date().toISOString()
  const before = counters.exchange
  let pages: readonly RawPage[] = []
  let terminationReason: string | null = null
  let stop: Failure | null = null
  let complete: boolean | null = false
  exchangeGapMs = boardRequestGapMs(entry, HOST_GAP_MS)
  const guard = { blockedStatus: null as number | null }
  boardGuard = guard
  try {
    if (!adapter.captureLeaderboard) throw new Error('adapter has no board capture')
    const capture = await adapter.captureLeaderboard(session, src, timeframe, {
      signal: AbortSignal.timeout(BOARD_TIMEOUT_MS),
    })
    pages = capture.parsePages
    terminationReason = capture.terminationReason
    const read = boardReadComplete({
      ...boardCaptureFacts(capture),
      partialCoverage: 'boardPartial' in entry ? entry.boardPartial : null,
    })
    complete = read.complete
    if (read.complete !== true) {
      stop =
        terminationReason === 'caller_limit'
          ? { kind: 'page_cap', reason: capReason }
          : {
              kind: read.complete === null ? 'unknown_extent' : 'partial',
              reason: read.reason ?? 'board not read whole',
            }
    }
  } catch (error) {
    // A capture that failed part-way carries the pages it did read.
    const partial = (error as { capture?: { parsePages?: RawPage[]; terminationReason?: string } })
      ?.capture
    pages = partial?.parsePages ?? []
    terminationReason = partial?.terminationReason ?? null
    const status = Number((error as { status?: unknown })?.status)
    const cause = (error as { cause?: unknown })?.cause
    stop = classifyFetchError(
      (error as Error)?.name === 'LeaderboardCaptureUpstreamError' &&
        !(Number.isFinite(status) && status > 0) &&
        cause
        ? cause
        : error
    )
  } finally {
    exchangeGapMs = HOST_GAP_MS
    boardGuard = null
  }
  // Whatever the capture made of it, a refused answer stops the source.
  if (guard.blockedStatus !== null) {
    stop = { kind: 'blocked', reason: `HTTP ${guard.blockedStatus} without a browser session` }
    complete = false
  }
  const ctx = {
    sourceSlug: src.slug,
    currency: src.currency,
    tfLabelMap: src.tf_label_map,
    scrapedAt: readAt,
    meta: src.meta,
    timeframe,
  }
  const rows: ParsedLeaderboardRow[] = []
  try {
    for (const page of pages) rows.push(...adapter.parseLeaderboard(page.payload, ctx).rows)
  } catch (error) {
    stop = { kind: 'error', reason: `board parse failed: ${String((error as Error)?.message)}` }
    complete = false
    rows.length = 0
  }
  return {
    rows,
    readAt,
    requests: counters.exchange - before,
    terminationReason,
    stop,
    complete,
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  counters.cap = args.maxRequests
  const startedAt = new Date().toISOString()
  const catalog = PLATFORM_CATALOG.filter(
    (entry) => !args.platforms || args.platforms.includes(entry.platform)
  )
  if (args.platforms) {
    const known = new Set(PLATFORM_CATALOG.map((entry) => entry.platform))
    const unknown = args.platforms.filter((platform) => !known.has(platform))
    if (unknown.length > 0) throw new Error(`no adapter mapping for: ${unknown.join(', ')}`)
  }
  const boardCapable = PLATFORM_CATALOG.filter((entry) => 'boardWindows' in entry).map(
    (entry) => entry.platform
  )
  const notBoard = args.boardPlatforms.filter((platform) => !boardCapable.includes(platform))
  if (notBoard.length > 0) {
    throw new Error(
      `no board mode for: ${notBoard.join(', ')} (available: ${boardCapable.join(', ')})`
    )
  }
  const notSelected = args.boardPlatforms.filter(
    (platform) => args.platforms && !args.platforms.includes(platform)
  )
  if (notSelected.length > 0) {
    throw new Error(`--board-platforms not in --platforms: ${notSelected.join(', ')}`)
  }
  const boardMode = new Set(args.boardPlatforms)

  // Which public platforms' periods are derived boards (#1199): only there is a
  // row's own data time the time of its ROI and PnL. Unknown = watermark.
  let derivedPeriods = new Map<string, Set<string>>()
  try {
    const response = await guardedFetch(CAPABILITIES_URL)
    const body = (await response.json()) as { data?: unknown }
    derivedPeriods = derivedPeriodsByPlatform(body?.data)
  } catch (error) {
    console.error(`[spot-check] capabilities unavailable, ages use the watermark: ${String(error)}`)
  }
  if (derivedPeriods.size === 0) {
    console.error('[spot-check] no derived periods known; every age uses the board watermark')
  }
  const isDerived = (platform: string, window: string) =>
    derivedPeriods.get(platform)?.has(String(windowDays(window))) === true

  // 1. Samples, from the public API only.
  const combos: Array<{
    entry: (typeof PLATFORM_CATALOG)[number]
    window: string
    boardSize: number
    sample: Array<PublishedTrader & { board_position: number }>
    /** Board mode only: the whole published board, and whether --depth cut it. */
    published?: PublishedTrader[]
    publishedComplete?: boolean
  }> = []
  for (const entry of catalog) {
    for (const window of args.windows) {
      const { traders: board, complete: publishedComplete } = await readPublishedBoard(
        entry.platform,
        window,
        args.depth
      )
      if (board.length === 0) continue
      if (boardMode.has(entry.platform)) {
        combos.push({
          entry,
          window,
          boardSize: board.length,
          sample: [],
          published: board,
          publishedComplete,
        })
        continue
      }
      combos.push({
        entry,
        window,
        boardSize: board.length,
        sample: executionOrder(
          sampleTraders(board, args.sample, { seed: args.seed, top: args.top }),
          args.seed
        ),
      })
    }
  }
  console.error(
    `[spot-check] ${combos.length} source×window boards sampled (${counters.own} API requests)`
  )

  const sessions = new Map<string, FetchSession>()
  const sourceStop = new Map<string, Failure>()
  const sourceStreak = new Map<string, number>()
  const resultsByCombo = combos.map(() => [] as TraderResult[])
  const boardByCombo = new Map<number, ReturnType<typeof boardMembership>>()

  // 2a. Board mode: one exchange board per source × window, joined on trader
  //     id. A board has no daily series, so no gap here is ever "explained by
  //     the exchange series"; a large gap on a row older than
  //     BOARD_TIMING_MAX_AGE_MINUTES is left undetermined (classifyBoardTrader).
  for (const [index, combo] of combos.entries()) {
    if (!combo.published) continue
    const { entry, window, published } = combo
    const nobody = alignBoards(published, [])
    const none = (failure: Failure) => {
      resultsByCombo[index] = published.map((trader, at) => ({
        trader_key: trader.trader_key,
        board_position: at + 1,
        rank: trader.rank,
        unverified: failure,
      }))
      boardByCombo.set(
        index,
        boardMembership(nobody, {
          exchangeComplete: false,
          publishedComplete: combo.publishedComplete,
          stopReason: failure.reason,
        })
      )
    }
    if (!boardWindowSupported(entry, window)) {
      none({
        kind: 'no_board_window',
        reason: `exchange board is not ranked over ${window} (native: ${(entry as { boardWindows: readonly string[] }).boardWindows.join(', ')})`,
      })
      continue
    }
    const stopped = sourceStop.get(entry.platform)
    if (stopped) {
      none(stopped)
      continue
    }
    const budgetLeft = counters.cap - counters.exchange
    const maxPages = Math.min(args.boardMaxPages, budgetLeft)
    if (maxPages < 1) {
      none(BUDGET_SPENT)
      continue
    }
    if (!sessions.has(entry.platform)) sessions.set(entry.platform, plainHttpSession(entry.slug))
    const board = await readExchangeBoard(
      entry,
      window,
      sessions.get(entry.platform) as FetchSession,
      maxPages,
      maxPages < args.boardMaxPages
        ? `request budget left room for ${maxPages} pages only`
        : `page cap reached (${maxPages} pages)`
    )
    console.error(
      `[spot-check] board ${entry.platform} ${window}: ${board.rows.length} rows in ${board.requests} requests` +
        (board.stop ? ` (${board.stop.reason})` : '')
    )
    // Blocked, or the adapter needs a real page: the source is not asked again.
    if (board.stop && SOURCE_LEVEL_FAILURES.has(board.stop.kind)) {
      sourceStop.set(entry.platform, board.stop)
    }
    if (board.rows.length === 0) {
      none(board.stop ?? { kind: 'error', reason: 'exchange board answered no rows' })
      continue
    }
    const alignment = alignBoards(published, board.rows)
    resultsByCombo[index] = alignment.pairs.map((pair) => {
      const rowTime = publishedRowTime(
        pair.published,
        board.readAt,
        isDerived(combo.entry.platform, combo.window)
      )
      return {
        trader_key: pair.published.trader_key,
        board_position: pair.published.board_position,
        rank: pair.published.rank,
        age_hours: ageHours(rowTime.at, board.readAt),
        age_basis: rowTime.basis,
        updated_at: pair.published.updated_at,
        data_as_of: pair.published.data_as_of ?? null,
        exchange_read_at: board.readAt,
        // The age limit is compared on exact minutes, not the rounded hours.
        fields: classifyBoardTrader(
          pair.published,
          pair.exchange,
          ageMinutes(rowTime.at, board.readAt)
        ),
      }
    })
    boardByCombo.set(
      index,
      boardMembership(alignment, {
        exchangeComplete: board.complete,
        publishedComplete: combo.publishedComplete,
        terminationReason: board.terminationReason,
        stopReason: board.stop?.reason ?? null,
      })
    )
  }

  // 2b. Profile mode, through the adapter. Round-robin: one trader from every
  //     board per round, so when the request cap ends the run every source has
  //     been read equally often and a blocked source has cost almost nothing.
  const rounds = Math.max(0, ...combos.map((combo) => combo.sample.length))
  for (let round = 0; round < rounds; round += 1) {
    for (const [index, combo] of combos.entries()) {
      const trader = combo.sample[round]
      if (!trader) continue
      const { entry, window } = combo
      const base = {
        trader_key: trader.trader_key,
        board_position: trader.board_position,
        rank: trader.rank,
      }
      if ('unverifiable' in entry && entry.unverifiable && !sourceStop.has(entry.platform)) {
        sourceStop.set(entry.platform, { kind: 'no_profile', reason: entry.unverifiable })
      }
      const stopped = sourceStop.get(entry.platform)
      if (stopped) {
        resultsByCombo[index].push({ ...base, unverified: stopped })
        continue
      }
      if (counters.exchange >= counters.cap) {
        resultsByCombo[index].push({ ...base, unverified: BUDGET_SPENT })
        continue
      }
      const adapter = getAdapter(entry.adapter)
      const src = sourceRow(entry)
      const timeframe = windowDays(window) as Timeframe
      if (!sessions.has(entry.platform)) sessions.set(entry.platform, plainHttpSession(entry.slug))
      const session = sessions.get(entry.platform) as FetchSession
      try {
        const scrapedAt = new Date().toISOString()
        const bundle = await withTimeout(
          adapter.getProfile(session, src, trader.trader_key, timeframe, null, {
            intent: 'interactive_deferred',
          }),
          TRADER_TIMEOUT_MS
        )
        // One parse per captured page, exactly as the worker's profile
        // processors do; the block for the requested window is the answer.
        const ctx = {
          sourceSlug: src.slug,
          currency: src.currency,
          tfLabelMap: src.tf_label_map,
          scrapedAt,
          meta: src.meta,
        }
        const profiles = bundle.pages.map((page) => adapter.parseProfile(page.payload, ctx))
        const stats: ParsedStats | undefined = profiles
          .flatMap((profile) => profile.stats)
          .find((block) => block.timeframe === timeframe)
        sourceStreak.set(entry.platform, 0)
        if (!stats) {
          resultsByCombo[index].push({
            ...base,
            unverified: { kind: 'no_window', reason: `exchange profile has no ${window} block` },
          })
          continue
        }
        const rowTime = publishedRowTime(trader, scrapedAt, isDerived(entry.platform, window))
        const age = ageHours(rowTime.at, scrapedAt)
        const seriesRange = (metric: string) =>
          recentRange(
            profiles
              .flatMap((profile) => profile.series)
              .find((block) => block.timeframe === timeframe && block.metric === metric)?.points,
            lookbackHoursFor(age)
          )
        const histories = { roi: seriesRange('roi'), pnl: seriesRange('pnl') }
        resultsByCombo[index].push({
          ...base,
          age_hours: age,
          age_basis: rowTime.basis,
          updated_at: trader.updated_at,
          data_as_of: trader.data_as_of ?? null,
          exchange_read_at: scrapedAt,
          exchange_series_range: histories,
          fields: classifyTrader(trader, stats, histories),
        })
      } catch (error) {
        const failure: Failure = classifyFetchError(error)
        resultsByCombo[index].push({ ...base, unverified: failure })
        if (SOURCE_LEVEL_FAILURES.has(failure.kind)) {
          const streak = (sourceStreak.get(entry.platform) ?? 0) + 1
          sourceStreak.set(entry.platform, streak)
          if (streak >= SOURCE_FAILURE_STREAK) sourceStop.set(entry.platform, failure)
        }
      }
    }
    console.error(
      `[spot-check] round ${round + 1}/${rounds}: ${counters.exchange}/${counters.cap} exchange requests`
    )
  }

  const summaries = []
  const details = []
  for (const [index, combo] of combos.entries()) {
    const results = resultsByCombo[index]
    const board = boardByCombo.get(index)
    const mode = combo.published ? 'board' : 'profile'
    summaries.push(
      summariseCombo(
        combo.entry.platform,
        combo.window,
        results,
        mode === 'board' ? { mode, board } : {}
      )
    )
    details.push({
      platform: combo.entry.platform,
      window: combo.window,
      mode,
      board_size: combo.boardSize,
      results,
    })
  }

  const report = {
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    args,
    requests: { exchange: counters.exchange, own_api: counters.own, cap: counters.cap },
    summaries,
    details,
  }
  const markdown = renderMarkdown(summaries)
  if (args.json) writeFileSync(args.json, `${JSON.stringify(report, null, 2)}\n`)
  if (args.markdown) writeFileSync(args.markdown, `${markdown}\n`)
  console.log(markdown)
}

main().catch((error) => {
  console.error(`[spot-check] failed: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
