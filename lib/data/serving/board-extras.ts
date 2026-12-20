/**
 * Board-card extras projection (spec §2.4-1).
 *
 * The first screen renders ONLY what the leaderboard itself exposed — the
 * raw board row is stored verbatim in arena.leaderboard_entries.raw and
 * surfaced by the arena_first_screen RPC as entries[].extras. This module
 * projects that per-source raw shape into superset metric keys (matching
 * lib/constants/metric-registry.ts) so the hero strip reuses the same
 * registry-driven formatting as the core modules.
 *
 * Only keys that something renders are projected: `copier_count` (the profile's
 * copier figure), `win_rate` / `mdd`, for HTX `exchange_mdd_roi_points`
 * (#1611, below), for Phemex and MEXC `exchange_mdd_capped` (#1658, #1671, below), and for MEXC / Gate / XT `exchange_style_labels` (#1621,
 * below). `win_rate` / `mdd` are the exchange's raw,
 * unit-inconsistent values and are REPLACED by the published ranking values in
 * overlayPublicFirstScreenRanking before any page sees them. `sparkline`,
 * `copier_pnl` and `aum` used to be projected too; nothing read them.
 *
 * Data-driven: one small declarative projection per source slug, generic
 * key-scan fallback for everything else. Adding an exchange means adding a
 * projection entry (or nothing, if the generic scan covers it) — never UI
 * code. The per-source maps can later migrate into arena.sources.meta
 * (board_fields) without changing consumers.
 */

type Dict = Record<string, unknown>

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** UTA itemVoList → metric map: [{showColumnCode, comparedValue}, ...]. */
function utaColumns(raw: Dict): Record<string, number | null> {
  const out: Record<string, number | null> = {}
  const cols = raw.itemVoList
  if (Array.isArray(cols)) {
    for (const col of cols as Dict[]) {
      const code = col.showColumnCode
      if (typeof code === 'string') out[code] = num(col.comparedValue)
    }
  }
  return out
}

/** Bitget family (futures/spot/cfd/bots): UTA columns + legacy keys. */
function bitgetProjection(raw: Dict): Dict {
  const cols = utaColumns(raw)
  return {
    win_rate: cols.winning_rate ?? num(raw.winRate),
    mdd: cols.max_retracement ?? num(raw.drawDown ?? raw.maxDrawdown),
    copier_count: num(raw.followCount ?? raw.copyTraderNum ?? raw.traceUserNum),
  }
}

/** Generic fallback: scan the common key spellings seen across sources. */
function genericProjection(raw: Dict): Dict {
  return {
    win_rate: num(raw.winRate ?? raw.win_rate ?? raw.winningRate),
    mdd: num(raw.mdd ?? raw.maxDrawdown ?? raw.max_drawdown ?? raw.drawDown),
    copier_count: num(raw.copiers ?? raw.copierCount ?? raw.followCount ?? raw.copyTraderNum),
  }
}

/** first-screen entries[].extras key: HTX's own drawdown above 100% (#1611). */
export const EXCHANGE_MDD_ROI_POINTS_KEY = 'exchange_mdd_roi_points'

/**
 * HTX (#1611): the board's `mdd` is a fraction measured in ROI percentage
 * points (ROI 2000% → 1800% is a 200% drawdown), so it can exceed 1. The
 * published max drawdown stays within [0, 100] and is empty for such a row;
 * the exchange's own value is carried apart, in percent with the HTX parser's
 * rounding (lib/ingest/adapters/htx/parsers.ts, 1.57 → 157), only above 100%.
 */
function htxProjection(raw: Dict): Dict {
  const mdd = num(raw.mdd)
  return {
    ...genericProjection(raw),
    [EXCHANGE_MDD_ROI_POINTS_KEY]: mdd !== null && mdd > 1 ? Math.round(mdd * 1e6) / 1e4 : null,
  }
}

/** first-screen entries[].extras key: Phemex's / MEXC's own drawdown at its 100% cap (#1658, #1671). */
export const EXCHANGE_MDD_CAPPED_KEY = 'exchange_mdd_capped'

/**
 * Phemex (#1658): one board row carries both windows (`mdd30d`, `mdd90d`, as
 * fractions), so the entry's timeframe picks the field. The exchange page
 * caps the drawdown it shows at 100.00%; the published max drawdown is empty
 * at 100% or more. The exchange's figure is carried apart, as the 100 the
 * exchange shows, only when its value is 1 (100%) or more; never above 100.
 */
function phemexProjection(raw: Dict, timeframe?: number): Dict {
  const mdd = timeframe === 30 || timeframe === 90 ? num(raw[`mdd${timeframe}d`]) : null
  return {
    ...genericProjection(raw),
    [EXCHANGE_MDD_CAPPED_KEY]: mdd !== null && mdd >= 1 ? 100 : null,
  }
}

/** first-screen entries[].extras key: the exchange's own style labels (#1621). */
export const EXCHANGE_STYLE_LABELS_KEY = 'exchange_style_labels'

/**
 * At most this many labels are carried; the rest of the row's labels are
 * dropped. MEXC rows carry up to 12 tags and the trade-frequency tag comes
 * near the end, so the cap sits above that (#1621 option B categorizes them).
 */
export const MAX_EXCHANGE_STYLE_LABELS = 16

/**
 * A value that is a code rather than display text: digits only (MEXC `1002`),
 * UPPER_SNAKE or all caps (`HIGH_PRESSURE`, `GOLD`), or an untranslated
 * camelCase key (Gate `HighLeverageName`). Text with a space, lower-case words
 * and CJK text are kept.
 */
function looksLikeCode(text: string): boolean {
  if (/\s/.test(text)) return false
  return /^\d+$/.test(text) || /_/.test(text) || /^[A-Z0-9]+$/.test(text) || /[a-z][A-Z]/.test(text)
}

/**
 * The exchange's own labels as it wrote them (#1621): trimmed, empty and
 * code-only values dropped, duplicates collapsed, at most
 * MAX_EXCHANGE_STYLE_LABELS. Kept raw here; the trader page maps them onto
 * Arena's unified categories (lib/rankings/trading-style-categories.ts, owner
 * option B on #953) and cites them in the tooltip. Not an input to scoring.
 * Null when nothing is left.
 */
function styleLabels(values: unknown[]): string[] | null {
  const out: string[] = []
  for (const value of values) {
    if (typeof value !== 'string') continue
    const text = value.trim()
    if (text.length === 0 || looksLikeCode(text) || out.includes(text)) continue
    out.push(text)
    if (out.length === MAX_EXCHANGE_STYLE_LABELS) break
  }
  return out.length > 0 ? out : null
}

function dicts(v: unknown): Dict[] {
  return Array.isArray(v) ? v.filter((d): d is Dict => typeof d === 'object' && d !== null) : []
}

/**
 * Raw key of a MEXC row synthesized by derive-boards (30D / 90D, #1671): the
 * profile's max drawdown in percent, written only when it is 100 or more.
 * Not `mdd`, which the generic projection would read as a board value.
 */
export const MEXC_DERIVED_EXCHANGE_MDD_RAW_KEY = 'exchange_mdd_pct'

/**
 * MEXC's own drawdown at its 100% display cap (#1671, as Phemex #1658): the
 * native 7D board row carries `maxDrawdown7` as a fraction (1 = 100%); the
 * 30D / 90D rows are synthesized by derive-boards and carry the profile's
 * value in percent under MEXC_DERIVED_EXCHANGE_MDD_RAW_KEY. Never above 100.
 */
function mexcExchangeMddCapped(raw: Dict, timeframe?: number): number | null {
  if (timeframe === 7) {
    const fraction = num(raw.maxDrawdown7)
    return fraction !== null && fraction >= 1 ? 100 : null
  }
  if (timeframe === 30 || timeframe === 90) {
    const percent = num(raw[MEXC_DERIVED_EXCHANGE_MDD_RAW_KEY])
    return percent !== null && percent >= 100 ? 100 : null
  }
  return null
}

/** MEXC: `tags[]` of `{code, content, desc}`; only `content` is display text. */
function mexcProjection(raw: Dict, timeframe?: number): Dict {
  return {
    ...genericProjection(raw),
    [EXCHANGE_STYLE_LABELS_KEY]: styleLabels(dicts(raw.tags).map((tag) => tag.content)),
    [EXCHANGE_MDD_CAPPED_KEY]: mexcExchangeMddCapped(raw, timeframe),
  }
}

/**
 * Gate: `label_info.text[].label_name` (短线, 高频, 保守, ...) and
 * `style_label[].label_title` (重仓博弈, ...). `label_info.badge` holds
 * images, not text.
 */
function gateProjection(raw: Dict): Dict {
  const info = (raw.label_info ?? null) as Dict | null
  return {
    ...genericProjection(raw),
    [EXCHANGE_STYLE_LABELS_KEY]: styleLabels([
      ...dicts(info?.text).map((label) => label.label_name),
      ...dicts(raw.style_label).map((label) => label.label_title),
    ]),
  }
}

/** XT: `label` is a plain string array (" Long term" arrives with a leading space). */
function xtProjection(raw: Dict): Dict {
  return {
    ...genericProjection(raw),
    [EXCHANGE_STYLE_LABELS_KEY]: Array.isArray(raw.label) ? styleLabels(raw.label) : null,
  }
}

const PROJECTIONS: Record<string, (raw: Dict, timeframe?: number) => Dict> = {
  bitget_futures: bitgetProjection,
  bitget_spot: bitgetProjection,
  bitget_cfd: bitgetProjection,
  bitget_bots: bitgetProjection,
  htx_futures: htxProjection,
  htx_spot: htxProjection,
  phemex_futures: phemexProjection,
  // #1621: the board rows of these sources carry the exchange's style labels.
  // Bitget (labelVos) and HTX (tagMappings) send them only on the profile.
  mexc_futures: mexcProjection,
  gate_futures: gateProjection,
  gate_cfd: gateProjection,
  xt_futures: xtProjection,
  xt_spot: xtProjection,
}

/**
 * Project a raw board row into superset-keyed extras. NULL/undefined values
 * are dropped (spec §6 NULL-collapse: absent ≠ zero), so consumers can
 * render `key in extras` cells without dash placeholders. `timeframe` is the
 * entry's window, for a source whose one row carries several (Phemex) or
 * whose rows differ by window (MEXC).
 */
export function projectBoardExtras(
  source: string,
  raw: Record<string, unknown> | null | undefined,
  timeframe?: number
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return {}
  const project = PROJECTIONS[source] ?? genericProjection
  const projected = project(raw, timeframe)
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(projected)) {
    if (value !== null && value !== undefined) out[key] = value
  }
  return out
}

/**
 * The exchange's own style labels on one raw board row (#1621), read by the
 * same projection the first screen uses, so the labels the trader page cites
 * and the labels the ingest worker categorizes are the same list. Null for a
 * source whose board rows carry no labels, or when the row has none.
 */
export function boardStyleLabels(
  source: string,
  raw: Record<string, unknown> | null | undefined,
  timeframe?: number
): string[] | null {
  const labels = projectBoardExtras(source, raw, timeframe)[EXCHANGE_STYLE_LABELS_KEY]
  return Array.isArray(labels) ? (labels as string[]) : null
}
