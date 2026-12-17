#!/usr/bin/env node
// Hermetic stand-in for Supabase's HTTP surface. E2E runs point the app here so
// a pull request can exercise real pages without any production credential.
//
// Only the PostgREST features the core path uses are implemented. A relation
// without a fixture returns an empty list, which is what an empty table returns
// and what the app must already survive. Each period has its own trader names
// so a test can prove that switching period really changed the data.
import { randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

export const PERIODS = ['7D', '30D', '90D']

/**
 * A claimable Hyperliquid wallet identity. Its address belongs to the
 * well-known public Hardhat/Anvil test key #0, so a test can sign real
 * EIP-191 claim challenges for it; it holds no value on any network.
 */
export const CLAIM_WALLET_TRADER = {
  source: 'hyperliquid',
  address: '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266',
}

const TRADERS_PER_PERIOD = 30

function buildRow(period, index, nowIso) {
  const rank = index + 1
  const source = index % 2 === 0 ? 'binance_futures' : 'hyperliquid'
  return {
    season_id: period,
    source,
    source_type: source === 'hyperliquid' ? 'web3' : 'futures',
    source_trader_id: `e2e-${period.toLowerCase()}-${rank}`,
    handle: `E2E ${period} Trader ${rank}`,
    avatar_url: null,
    rank,
    rank_change: 0,
    is_new: false,
    arena_score: 95 - index,
    roi: 300 - index * 5,
    pnl: 500_000 - index * 10_000,
    win_rate: 60,
    max_drawdown: 12,
    trades_count: 200,
    followers: 100,
    copiers: 10,
    profitability_score: 50,
    risk_control_score: 30,
    execution_score: 10,
    score_completeness: 'full',
    metrics_estimated: false,
    is_outlier: false,
    trading_style: null,
    avg_holding_hours: null,
    sharpe_ratio: 1.5,
    sortino_ratio: null,
    profit_factor: null,
    calmar_ratio: null,
    trader_type: null,
    computed_at: nowIso,
    // Public view flags: false on every ordinary row (never null).
    idle_window: false,
    mdd_contradiction: false,
    // #802: NULL = settlement currency not verified (the PnL shows as unknown).
    pnl_currency: null,
  }
}

export const TEST_USER = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'e2e@example.com',
  password: 'e2e-password',
}

function buildAccessToken() {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const exp = Math.floor(Date.now() / 1000) + 3600
  return [
    encode({ alg: 'HS256', typ: 'JWT' }),
    encode({ sub: TEST_USER.id, email: TEST_USER.email, role: 'authenticated', exp }),
    'fake-signature',
  ].join('.')
}

function buildAuthUser() {
  return {
    id: TEST_USER.id,
    aud: 'authenticated',
    role: 'authenticated',
    email: TEST_USER.email,
    email_confirmed_at: '2026-01-01T00:00:00.000Z',
    created_at: '2026-01-01T00:00:00.000Z',
    app_metadata: { provider: 'email' },
    user_metadata: {},
  }
}

function buildSession() {
  return {
    access_token: buildAccessToken(),
    refresh_token: 'fake-refresh-token',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: buildAuthUser(),
  }
}

// One trader ranked in every period, so a test can switch period on its profile.
export const SHARED_TRADER_ROI = { '7D': 111, '30D': 222, '90D': 333 }

function buildSharedRow(period, nowIso) {
  return {
    ...buildRow(period, TRADERS_PER_PERIOD, nowIso),
    source: 'binance_futures',
    source_type: 'futures',
    source_trader_id: 'e2e-shared',
    handle: 'E2E Shared Trader',
    roi: SHARED_TRADER_ROI[period],
    // A verified currency, so the profile shows its PnL with the unit (#802).
    pnl_currency: 'USDT',
  }
}

// One ranked trader whose source did not publish the optional metrics. Win
// rate and drawdown are required for publication (see
// hasConcretePublicRankingMetrics), so only the nullable columns are null here.
// The page must show these as unknown, never as a computed 0.
function buildNullMetricsRow(period, nowIso) {
  return {
    ...buildRow(period, TRADERS_PER_PERIOD + 1, nowIso),
    source: 'binance_futures',
    source_type: 'futures',
    source_trader_id: 'e2e-null-metrics',
    handle: 'E2E Null Metrics Trader',
    trades_count: null,
    followers: null,
    copiers: null,
    sharpe_ratio: null,
  }
}

// A ranked trader the exchange publishes no win rate for, and whose reported
// drawdown was refused (a loss with 0% drawdown): both metrics are EMPTY, not
// zero. Every surface must show "—" for them.
export const PARTIAL_TRADER = { id: 'e2e-partial', handle: 'E2E Partial Trader' }

function buildPartialRow(period, nowIso) {
  return {
    ...buildRow(period, TRADERS_PER_PERIOD + 3, nowIso),
    source: 'binance_futures',
    source_type: 'futures',
    source_trader_id: PARTIAL_TRADER.id,
    handle: PARTIAL_TRADER.handle,
    roi: -12.5,
    pnl: -4_000,
    win_rate: null,
    max_drawdown: null,
    score_completeness: 'minimal',
    mdd_contradiction: true,
  }
}

// One optional risk metric missing each (score_completeness 'partial'): the
// present one is shown, the missing one renders as "—".
export const NO_WIN_RATE_TRADER = { id: 'e2e-no-winrate', handle: 'E2E No WinRate Trader' }
export const NO_DRAWDOWN_TRADER = { id: 'e2e-no-drawdown', handle: 'E2E No Drawdown Trader' }

function buildOneMetricMissingRow(period, nowIso, trader, offset, missing) {
  return {
    ...buildRow(period, TRADERS_PER_PERIOD + offset, nowIso),
    source: 'binance_futures',
    source_type: 'futures',
    source_trader_id: trader.id,
    handle: trader.handle,
    [missing]: null,
    score_completeness: 'partial',
  }
}

// An account with no ROI and no PnL in the period: published, ranked last, not
// scored. Lists hide it by default, the sitemap leaves it out and its profile
// is noindex.
export const IDLE_TRADER = { id: 'e2e-idle', handle: 'E2E Idle Trader' }

function buildIdleRow(period, nowIso) {
  return {
    ...buildRow(period, TRADERS_PER_PERIOD + 6, nowIso),
    source: 'binance_futures',
    source_type: 'futures',
    source_trader_id: IDLE_TRADER.id,
    handle: IDLE_TRADER.handle,
    arena_score: 0.01,
    roi: 0,
    pnl: 0,
    win_rate: null,
    max_drawdown: null,
    profitability_score: null,
    risk_control_score: null,
    execution_score: null,
    score_completeness: 'minimal',
    idle_window: true,
  }
}

// One trader on a source the public ranking publishes under an ALIAS. The
// ranking row says `bybit`; the serving resolver (arena_resolve_trader) knows
// the same account as the arena slug `bybit_copytrade` and accepts either name
// — exactly the production shape for bybit / bitunix / blofin / xt. Pages must
// read the public ranking by the alias and link to the alias URL.
export const ALIAS_TRADER = {
  publicSource: 'bybit',
  servingSource: 'bybit_copytrade',
  id: 'e2e-alias',
  handle: 'E2E Alias Trader',
}

function buildAliasRow(period, nowIso) {
  return {
    ...buildRow(period, TRADERS_PER_PERIOD + 2, nowIso),
    source: ALIAS_TRADER.publicSource,
    source_type: 'futures',
    source_trader_id: ALIAS_TRADER.id,
    handle: ALIAS_TRADER.handle,
  }
}

// The arena.* RPCs the serving read path calls. Anything else answers `[]`,
// which every caller treats as "no data".
export function callRpc(name, args, now = new Date()) {
  const isAliasSource =
    args?.p_source == null ||
    args.p_source === ALIAS_TRADER.publicSource ||
    args.p_source === ALIAS_TRADER.servingSource
  if (name === 'arena_serving_sources') {
    return [ALIAS_TRADER.servingSource, ALIAS_TRADER.publicSource]
  }
  if (name === 'arena_resolve_trader') {
    // The claimable wallet is a live but unranked account: only the serving
    // resolver knows it (identity resolution no longer reads trader_sources).
    if (
      args?.p_handle === CLAIM_WALLET_TRADER.address &&
      (args?.p_source == null || args.p_source === CLAIM_WALLET_TRADER.source)
    ) {
      return {
        source: CLAIM_WALLET_TRADER.source,
        publicSource: CLAIM_WALLET_TRADER.source,
        fetchRegion: 'vps_sg',
        exchangeTraderId: CLAIM_WALLET_TRADER.address,
        nickname: null,
        avatarMirrorUrl: null,
        avatarOriginUrl: null,
      }
    }
    const matches =
      isAliasSource &&
      (args?.p_handle === ALIAS_TRADER.id || args?.p_handle === ALIAS_TRADER.handle)
    return matches
      ? {
          source: ALIAS_TRADER.servingSource,
          fetchRegion: 'vps_sg',
          exchangeTraderId: ALIAS_TRADER.id,
          nickname: ALIAS_TRADER.handle,
          avatarMirrorUrl: null,
          avatarOriginUrl: null,
        }
      : null
  }
  if (name === 'arena_first_screen') {
    if (args?.p_source !== ALIAS_TRADER.servingSource || args?.p_trader !== ALIAS_TRADER.id) {
      return null
    }
    return {
      source: ALIAS_TRADER.servingSource,
      exchangeTraderId: ALIAS_TRADER.id,
      nickname: ALIAS_TRADER.handle,
      avatarMirrorUrl: null,
      avatarOriginUrl: null,
      walletAddress: null,
      traderKind: 'human',
      botStrategy: null,
      currency: 'USDT',
      entries: [7, 30, 90].map((timeframe) => ({
        timeframe,
        rank: 1,
        headlineRoi: 1,
        headlinePnl: null,
        headlineWinRate: 0.55,
        currency: 'USDT',
        // The exchange's raw board row, as FRACTIONS (0.55 / 0.31) — several real
        // sources do this. The page must show the published percent values from
        // the ranking row (60 / 12), never these through a percent formatter.
        extras: { winRate: 0.55, maxDrawdown: 0.31 },
        asOf: now.toISOString(),
      })),
    }
  }
  if (name === 'submit_trader_claim_v2') {
    // The atomic RPC's success shape: one reviewing V2 signature claim.
    const at = now.toISOString()
    return [
      {
        id: `e2e-claim-${args?.p_challenge_id ?? 'unknown'}`,
        user_id: args?.p_user_id,
        trader_id: args?.p_trader_id,
        source: args?.p_source,
        status: 'reviewing',
        submission_version: 2,
        verification_method: 'signature',
        verification_data: { challenge_id: args?.p_challenge_id },
        reject_reason: null,
        reviewed_by: null,
        reviewed_at: null,
        verified_at: null,
        created_at: at,
        updated_at: at,
      },
    ]
  }
  // The signed-in settings page loads its profile-backed sections (security,
  // notifications, privacy) only when this RPC answers with the full contract
  // (#1284). Shape: Functions.get_own_profile_sensitive.Returns in
  // lib/supabase/database.types.ts; the page reads it with .maybeSingle().
  if (name === 'get_own_profile_sensitive') {
    return {
      email: TEST_USER.email,
      email_digest: 'none',
      interests: [],
      market_pairs: [],
      notify_comment: true,
      notify_follow: true,
      notify_like: true,
      notify_mention: true,
      notify_message: true,
      notify_trader_events: true,
      onboarding_completed: true,
      original_email: TEST_USER.email,
      pro_expires_at: null,
      pro_plan: null,
      search_history: [],
      settings_version: 1,
      stripe_subscription_id: null,
      totp_enabled: false,
      utm_campaign: null,
      utm_medium: null,
      utm_source: null,
      wallet_address: null,
    }
  }
  return []
}

/**
 * Degraded states a test can switch the fake into (see POST /__e2e/scenario).
 * Each only changes the ranking relations; auth, profiles and writes stay as
 * they are, so a test isolates one failure at a time.
 */
export const SCENARIOS = [
  // The default: every period has a fresh, ranked cohort.
  'normal',
  // The ranking views answer, but with no rows.
  'leaderboard-empty',
  // The ranking views fail as PostgREST does when the database errors.
  'leaderboard-error',
  // Scores were recomputed recently, but the exchange data behind them was
  // captured days ago (source watermark is old).
  'leaderboard-stale-source',
  // The scoring job stopped days ago (`computed_at` is old); watermarks are fresh.
  'leaderboard-stale-computed',
  // The cache (Upstash REST) answers every command with a server error; the
  // database is healthy. Pages must degrade to the database, not fail.
  'cache-unavailable',
]

export const STALE_AGE_MS = 3 * 24 * 60 * 60 * 1000

const LEADERBOARD_RELATIONS = new Set([
  'public_ranked_leaderboard',
  'leaderboard_ranks',
  'leaderboard_source_freshness',
])

export function buildFixtures(now = new Date(), scenario = 'normal') {
  const staleIso = new Date(now.getTime() - STALE_AGE_MS).toISOString()
  const computedIso = scenario === 'leaderboard-stale-computed' ? staleIso : now.toISOString()
  const capturedIso = scenario === 'leaderboard-stale-source' ? staleIso : now.toISOString()
  const ranked =
    scenario === 'leaderboard-empty'
      ? []
      : PERIODS.flatMap((period) => [
          ...Array.from({ length: TRADERS_PER_PERIOD }, (_, index) =>
            buildRow(period, index, computedIso)
          ),
          // #1199: these rows carry their own data time (never newer than the
          // source watermark); every other row has none, like rows written
          // before the column existed, and shows the source watermark.
          { ...buildSharedRow(period, computedIso), data_as_of: capturedIso },
          { ...buildNullMetricsRow(period, computedIso), data_as_of: null },
          buildPartialRow(period, computedIso),
          buildOneMetricMissingRow(period, computedIso, NO_WIN_RATE_TRADER, 4, 'win_rate'),
          buildOneMetricMissingRow(period, computedIso, NO_DRAWDOWN_TRADER, 5, 'max_drawdown'),
          buildIdleRow(period, computedIso),
          { ...buildAliasRow(period, computedIso), data_as_of: capturedIso },
        ])
  const freshness = PERIODS.flatMap((season_id) =>
    ['binance_futures', 'hyperliquid', ALIAS_TRADER.publicSource].map((source) => ({
      season_id,
      source,
      source_as_of: capturedIso,
    }))
  )
  return {
    public_ranked_leaderboard: ranked,
    leaderboard_ranks: ranked,
    leaderboard_source_freshness: freshness,
    public_ranked_leaderboard_source_evidence: freshness.map(({ season_id, source }) => ({
      season_id,
      source,
      evidence_grade: 'attempt_bound',
    })),
    user_profiles: [
      {
        id: TEST_USER.id,
        handle: 'e2e_user',
        email: TEST_USER.email,
        banned_at: null,
        deleted_at: null,
      },
    ],
    trader_sources: [
      ...ranked.map((row) => ({
        source: row.source,
        source_trader_id: row.source_trader_id,
        handle: row.handle,
        avatar_url: null,
        is_active: true,
      })),
    ],
  }
}

function parseList(text) {
  return text
    .replace(/^\(|\)$/g, '')
    .split(',')
    .map((item) => item.replace(/^"|"$/g, ''))
}

// PostgREST filter syntax: `column=op.value`, optionally `not.op.value`.
function matches(row, column, expression) {
  const negated = expression.startsWith('not.')
  const body = negated ? expression.slice(4) : expression
  const dot = body.indexOf('.')
  const op = body.slice(0, dot)
  const value = body.slice(dot + 1)
  const cell = row[column]
  let result
  switch (op) {
    case 'eq':
      result = String(cell) === value
      break
    case 'neq':
      result = String(cell) !== value
      break
    case 'gt':
      result = cell > (typeof cell === 'number' ? Number(value) : value)
      break
    case 'gte':
      result = cell >= (typeof cell === 'number' ? Number(value) : value)
      break
    case 'lt':
      result = cell < (typeof cell === 'number' ? Number(value) : value)
      break
    case 'lte':
      result = cell <= (typeof cell === 'number' ? Number(value) : value)
      break
    case 'in':
      result = parseList(value).includes(String(cell))
      break
    case 'is':
      result = value === 'null' ? cell == null : String(cell) === value
      break
    case 'ilike':
    case 'like': {
      const needle = value.replace(/[%*]/g, '').toLowerCase()
      result = String(cell ?? '')
        .toLowerCase()
        .includes(needle)
      break
    }
    default:
      // An unknown operator must not silently look like a match.
      result = false
  }
  return negated ? !result : result
}

// `or=(handle.ilike.%x%,id.eq.y)`; values with commas are not used by the app.
function matchesAny(row, expression) {
  return parseList(expression).some((term) => {
    const dot = term.indexOf('.')
    return matches(row, term.slice(0, dot), term.slice(dot + 1))
  })
}

const RESERVED_PARAMS = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'])

export function queryRelation(rows, searchParams) {
  let result = rows.filter((row) =>
    [...searchParams.entries()].every(([key, value]) => {
      if (RESERVED_PARAMS.has(key)) return true
      return key === 'or' ? matchesAny(row, value) : matches(row, key, value)
    })
  )

  const order = searchParams.get('order')
  if (order) {
    const terms = order.split(',').map((term) => {
      const [column, direction] = term.split('.')
      return { column, sign: direction === 'desc' ? -1 : 1 }
    })
    result = [...result].sort((a, b) => {
      for (const { column, sign } of terms) {
        if (a[column] === b[column]) continue
        return a[column] > b[column] ? sign : -sign
      }
      return 0
    })
  }

  const offset = Number(searchParams.get('offset') ?? 0)
  const limit = searchParams.has('limit') ? Number(searchParams.get('limit')) : result.length
  return result.slice(offset, offset + limit)
}

// Relations a test can write to. Everything else accepts a write and forgets it.
const WRITABLE_RELATIONS = new Set(['trader_watchlist', 'posts'])

export function startFakeSupabase({ port = 54399, log } = {}) {
  const stored = new Map([...WRITABLE_RELATIONS].map((relation) => [relation, []]))
  let scenario = 'normal'
  // Wallet-claim challenges (public.wallet_claim_challenges, #786) must
  // survive between issue and verify. Each PATCH applies to every matching
  // row in one synchronous step, like the service's conditional UPDATE.
  let walletClaimChallenges = []
  // An always-admit answer for rate-limit scripts. Returns undefined otherwise.
  const rateLimitRedis = (op, command) => {
    // @upstash/ratelimit runs its sliding-window Lua script via EVALSHA and
    // destructures `[remaining, limit]`. A null answer made every fail-closed
    // (sensitive) route return 503, so admit each request: one token used of
    // the configured limit (ARGV[1]).
    if ((op === 'EVALSHA' || op === 'EVAL') && String(command[3] ?? '').startsWith('ratelimit:')) {
      const keyCount = Number(command[2]) || 0
      const limit = Number(command[3 + keyCount]) || 1
      return [limit - 1, limit]
    }
    return undefined
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://fake-supabase.local')
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', '*')
    res.setHeader('Access-Control-Allow-Methods', '*')
    res.setHeader('Access-Control-Expose-Headers', 'content-range')
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const send = (status, body) => {
      if (log) appendFileSync(log, `${status} ${req.method} ${req.url}\n`)
      res.setHeader('Content-Type', 'application/json')
      res.writeHead(status)
      res.end(status === 204 || req.method === 'HEAD' ? undefined : JSON.stringify(body))
    }

    const readBody = (handler) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => handler(body ? JSON.parse(body) : null))
    }

    // Test control: `POST /__e2e/scenario {"name":"leaderboard-empty"}`. The
    // app never calls this path; a hermetic test switches it and resets it.
    if (url.pathname === '/__e2e/scenario') {
      if (req.method === 'GET') return send(200, { name: scenario })
      return readBody((body) => {
        const name = body?.name ?? 'normal'
        if (!SCENARIOS.includes(name)) return send(400, { error: `unknown scenario ${name}` })
        scenario = name
        send(200, { name })
      })
    }

    const rpc = url.pathname.match(/^\/rest\/v1\/rpc\/([^/]+)$/)
    if (rpc) return readBody((body) => send(200, callRpc(rpc[1], body)))

    const rest = url.pathname.match(/^\/rest\/v1\/([^/]+)$/)
    if (rest && scenario === 'leaderboard-error' && LEADERBOARD_RELATIONS.has(rest[1])) {
      return send(500, {
        code: 'XX000',
        message: 'e2e scenario: leaderboard database error',
        details: null,
        hint: null,
      })
    }
    if (rest && rest[1] === 'wallet_claim_challenges') {
      if (req.method === 'POST') {
        return readBody((body) => {
          const rows = [body].flat()
          if (
            rows.some((row) => walletClaimChallenges.some((other) => other.nonce === row.nonce))
          ) {
            return send(409, {
              code: '23505',
              message: 'duplicate key value violates unique constraint',
              details: null,
              hint: null,
            })
          }
          for (const row of rows) {
            walletClaimChallenges.push({
              id: `wcc-${walletClaimChallenges.length + 1}`,
              created_at: new Date().toISOString(),
              consumed_at: null,
              reservation_token: null,
              ...row,
            })
          }
          send(201, [])
        })
      }
      if (req.method === 'PATCH') {
        return readBody((body) => {
          const matched = queryRelation(walletClaimChallenges, url.searchParams)
          for (const row of matched) Object.assign(row, body)
          send(200, matched)
        })
      }
      if (req.method === 'DELETE') {
        const removed = new Set(queryRelation(walletClaimChallenges, url.searchParams))
        walletClaimChallenges = walletClaimChallenges.filter((row) => !removed.has(row))
        return send(204, [])
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        return send(200, queryRelation(walletClaimChallenges, url.searchParams))
      }
    }
    if (rest && rest[1] === 'posts' && req.method === 'POST') {
      // Like PostgREST with `Prefer: return=representation`: answer the stored
      // row(s), as one object when the client asked for `.single()`.
      return readBody((body) => {
        const created = [body].flat().map((row) => ({
          id: randomUUID(),
          created_at: new Date().toISOString(),
          status: 'active',
          deleted_at: null,
          ...row,
        }))
        stored.get('posts').push(...created)
        const wantsObject = (req.headers.accept ?? '').includes('vnd.pgrst.object')
        send(201, wantsObject ? created[0] : created)
      })
    }
    if (rest && stored.has(rest[1])) {
      const rows = stored.get(rest[1])
      if (req.method === 'POST') {
        return readBody((body) => {
          for (const row of [body].flat()) {
            const key = JSON.stringify([row.user_id, row.source, row.source_trader_id])
            const same = (other) =>
              JSON.stringify([other.user_id, other.source, other.source_trader_id]) === key
            if (!rows.some(same)) {
              rows.push({ id: rows.length + 1, created_at: new Date().toISOString(), ...row })
            }
          }
          send(201, [])
        })
      }
      if (req.method === 'DELETE') {
        const removed = new Set(queryRelation(rows, url.searchParams))
        stored.set(
          rest[1],
          rows.filter((row) => !removed.has(row))
        )
        return send(204, [])
      }
    }
    if (rest && (req.method === 'GET' || req.method === 'HEAD')) {
      // Fixtures are rebuilt per request so `computed_at` never ages out of
      // the app's freshness window during a long run.
      const source = stored.get(rest[1]) ?? buildFixtures(new Date(), scenario)[rest[1]] ?? []
      const rows = queryRelation(source, url.searchParams)
      res.setHeader('Content-Range', `0-${Math.max(rows.length - 1, 0)}/${rows.length}`)
      const wantsObject = (req.headers.accept ?? '').includes('vnd.pgrst.object')
      if (!wantsObject) return send(200, rows)
      if (rows.length === 1) return send(200, rows[0])
      return send(406, { code: 'PGRST116', message: 'expected one row', details: null, hint: null })
    }
    // Upstash REST: production requires it at boot, so answer as an empty Redis
    // that stores nothing. SET answers "OK" like a real Redis (including a
    // SET NX lock on an absent key); answering null made every cache lock
    // wait time out, so each request ran the lock-timeout path instead of the
    // normal one.
    const upstashResult = (command) => {
      const op = Array.isArray(command) ? String(command[0]).toUpperCase() : ''
      const rateLimitResult = rateLimitRedis(op, command)
      if (rateLimitResult !== undefined) return { result: rateLimitResult }
      if (op === 'SET') return { result: 'OK' }
      // An empty Redis answers a key scan with cursor 0 and no keys, not null.
      // The app destructures the reply (`[cursor, keys]`); null made a
      // pattern delete throw, which flips the app into "Redis DOWN" and turns
      // every fail-close rate limit after it into a 503.
      if (op === 'SCAN') return { result: ['0', []] }
      if (op === 'KEYS') return { result: [] }
      if (op === 'DEL' || op === 'UNLINK') return { result: 0 }
      return { result: null }
    }
    if (scenario === 'cache-unavailable' && url.pathname.startsWith('/upstash')) {
      return readBody(() => send(500, { error: 'e2e scenario: cache unavailable' }))
    }
    if (url.pathname === '/upstash') {
      return readBody((body) => send(200, upstashResult(body)))
    }
    if (url.pathname === '/upstash/pipeline' || url.pathname === '/upstash/multi-exec') {
      return readBody((body) =>
        send(
          200,
          (Array.isArray(body) ? body : []).map((command) => upstashResult(command))
        )
      )
    }
    if (url.pathname === '/auth/v1/token') {
      return readBody((body) => {
        const refresh = url.searchParams.get('grant_type') === 'refresh_token'
        const valid =
          refresh || (body?.email === TEST_USER.email && body?.password === TEST_USER.password)
        if (valid) return send(200, buildSession())
        send(400, {
          code: 400,
          error_code: 'invalid_credentials',
          msg: 'Invalid login credentials',
        })
      })
    }
    if (url.pathname === '/auth/v1/user') {
      const token = (req.headers.authorization ?? '').replace(/^Bearer /, '')
      const signedIn = token.split('.').length === 3 && token.endsWith('fake-signature')
      return signedIn ? send(200, buildAuthUser()) : send(401, { code: 401, msg: 'invalid token' })
    }
    if (url.pathname.startsWith('/auth/v1/')) return send(204, {})
    return send(200, [])
  })

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.FAKE_SUPABASE_PORT || 54399)
  await startFakeSupabase({ port, log: process.env.FAKE_SUPABASE_LOG })
  console.log(`fake-supabase listening on 127.0.0.1:${port}`)
}
