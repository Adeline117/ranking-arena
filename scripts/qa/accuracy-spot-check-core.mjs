/**
 * Pure parts of the accuracy spot check (issue #952): which traders to sample,
 * how the two sides are brought to one unit, how a pair of values is judged,
 * and how the result is tabulated. No network, no clock, no file access: the
 * CLI (accuracy-spot-check.ts) owns all of that.
 */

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
  },
  {
    platform: 'bitget_futures',
    adapter: 'bitget',
    slug: 'bitget_futures',
    productType: 'futures',
    meta: { boardKey: 'futures' },
  },
  {
    platform: 'bitget_spot',
    adapter: 'bitget',
    slug: 'bitget_spot',
    productType: 'spot',
    meta: { boardKey: 'spot' },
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
  },
  {
    platform: 'htx_spot',
    adapter: 'htx',
    slug: 'htx_spot',
    productType: 'spot',
    meta: { boardKey: 'spot' },
  },
  {
    platform: 'kucoin',
    adapter: 'kucoin',
    slug: 'kucoin_futures',
    productType: 'futures',
    meta: {},
  },
  { platform: 'lbank', adapter: 'lbank', slug: 'lbank_futures', productType: 'futures', meta: {} },
  { platform: 'mexc', adapter: 'mexc', slug: 'mexc_futures', productType: 'futures', meta: {} },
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

const SEVERITY = { match: 0, drift: 1, mismatch: 2 }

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
 */
export function summariseCombo(platform, window, results) {
  const summary = {
    platform,
    window,
    sampled: results.length,
    compared: 0,
    match: 0,
    drift: 0,
    mismatch: 0,
    missing: 0,
    unverified: 0,
    not_attempted: 0,
    unverified_reasons: {},
    fields: Object.fromEntries(FIELDS.map((field) => [field, emptyFieldCounts()])),
    worst: [],
  }
  for (const result of results) {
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
      counts.compared += 1
      counts[outcome.status] += 1
      if (outcome.explained_by === 'exchange_series') counts.drift_explained_by_series += 1
      if (outcome.status !== 'match') {
        summary.worst.push({
          trader_key: result.trader_key,
          board_position: result.board_position,
          field,
          status: outcome.status,
          kind: outcome.kind ?? null,
          explained_by: outcome.explained_by ?? null,
          ours: outcome.ours,
          exchange: outcome.exchange,
          rel: outcome.rel,
          age_hours: result.age_hours ?? null,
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
const FIELD_LABEL = { roi: '收益率', pnl: '盈亏', win_rate: '胜率', max_drawdown: '最大回撤' }

/** Markdown: the per-source table, then mismatches and unverified sources. */
export function renderMarkdown(summaries, { worstPerCombo = 5 } = {}) {
  const lines = []
  lines.push(
    '| 来源 | 周期 | 抽样 | 已比对 | 一致 | 漂移 | 不一致 | 一侧缺值 | 未能核对 | 预算内未读 | 收益率一致率 | 盈亏一致率 |'
  )
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
  for (const s of summaries) {
    lines.push(
      `| ${s.platform} | ${s.window} | ${s.sampled} | ${s.compared} | ${s.match} | ${s.drift} | ${s.mismatch} | ${s.missing} | ${s.unverified} | ${s.not_attempted} | ${rate(s.fields.roi.match, s.fields.roi.compared)} | ${rate(s.fields.pnl.match, s.fields.pnl.compared)} |`
    )
  }
  lines.push('')
  lines.push('### 其余字段（有则比）')
  lines.push('')
  lines.push('| 来源 | 周期 | 胜率 已比对/一致/漂移/不一致 | 最大回撤 已比对/一致/漂移/不一致 |')
  lines.push('| --- | --- | --- | --- |')
  for (const s of summaries) {
    if (s.compared + s.missing === 0) continue
    const cell = (f) => `${f.compared} / ${f.match} / ${f.drift} / ${f.mismatch}`
    lines.push(
      `| ${s.platform} | ${s.window} | ${cell(s.fields.win_rate)} | ${cell(s.fields.max_drawdown)} |`
    )
  }
  lines.push('')
  lines.push('### 不一致与漂移明细（每个来源×周期最多列 ' + worstPerCombo + ' 条，不一致在前）')
  lines.push('')
  lines.push(
    '| 来源 | 周期 | 交易员 | 榜位 | 字段 | 判定 | 我方 | 交易所 | 相对差 | 数据龄(小时) |'
  )
  lines.push('| --- | --- | --- | ---: | --- | --- | ---: | ---: | ---: | ---: |')
  let listed = 0
  for (const s of summaries) {
    for (const w of s.worst.slice(0, worstPerCombo)) {
      listed += 1
      const verdict =
        w.status === 'mismatch'
          ? `不一致：${KIND_LABEL[w.kind] ?? w.kind}`
          : w.explained_by === 'exchange_series'
            ? '漂移（交易所自身序列近期经过此值）'
            : '漂移'
      lines.push(
        `| ${s.platform} | ${s.window} | \`${w.trader_key}\` | ${w.board_position} | ${FIELD_LABEL[w.field]} | ${verdict} | ${formatNumber(w.ours)} | ${formatNumber(w.exchange)} | ${(w.rel * 100).toFixed(1)}% | ${w.age_hours ?? '—'} |`
      )
    }
  }
  if (listed === 0) lines.push('| — | — | — | — | — | 无 | — | — | — | — |')
  lines.push('')
  lines.push('### 未能核对')
  lines.push('')
  lines.push('| 来源 | 周期 | 条数 | 原因 |')
  lines.push('| --- | --- | ---: | --- |')
  let unverified = 0
  for (const s of summaries) {
    for (const [reason, count] of Object.entries(s.unverified_reasons)) {
      unverified += 1
      lines.push(`| ${s.platform} | ${s.window} | ${count} | ${reason} |`)
    }
  }
  if (unverified === 0) lines.push('| — | — | 0 | — |')
  return lines.join('\n')
}
