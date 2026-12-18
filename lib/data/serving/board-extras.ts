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
 * copier figure), `win_rate` / `mdd`, and for HTX `exchange_mdd_roi_points`
 * (#1611, below). The latter two are the exchange's raw,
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

const PROJECTIONS: Record<string, (raw: Dict) => Dict> = {
  bitget_futures: bitgetProjection,
  bitget_spot: bitgetProjection,
  bitget_cfd: bitgetProjection,
  bitget_bots: bitgetProjection,
  htx_futures: htxProjection,
  htx_spot: htxProjection,
}

/**
 * Project a raw board row into superset-keyed extras. NULL/undefined values
 * are dropped (spec §6 NULL-collapse: absent ≠ zero), so consumers can
 * render `key in extras` cells without dash placeholders.
 */
export function projectBoardExtras(
  source: string,
  raw: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return {}
  const project = PROJECTIONS[source] ?? genericProjection
  const projected = project(raw)
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(projected)) {
    if (value !== null && value !== undefined) out[key] = value
  }
  return out
}
