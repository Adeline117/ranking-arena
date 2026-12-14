/**
 * ROI basis (#1033).
 *
 * A published ROI is normally the exchange's own figure. For a pure DEX whose
 * board publishes no ROI, Arena computes one (#708: gtrade, window realized
 * net PnL / peak open collateral) and the scoring worker records the basis in
 * `public_ranked_leaderboard.roi_basis`. An absent basis means the exchange's
 * own ROI.
 *
 * Only a value read from the published row selects the qualifier; the source
 * slug is never used to guess it.
 */

export type RoiBasis = 'peak_open_collateral_usd'

/** Unknown, absent or malformed values fail closed to "exchange-provided". */
export function parseRoiBasis(value: unknown): RoiBasis | null {
  return value === 'peak_open_collateral_usd' ? value : null
}

/** A basis is only ever reported next to the ROI it qualifies. */
export function publishedRoiBasis(roi: unknown, basis: unknown): RoiBasis | null {
  return typeof roi === 'number' && Number.isFinite(roi) ? parseRoiBasis(basis) : null
}

export const ROI_BASIS_COPY: Record<
  RoiBasis,
  { label: string; shortLabel: string; tooltip: string }
> = {
  peak_open_collateral_usd: {
    label: 'roiBasisArenaComputed',
    shortLabel: 'roiBasisArenaComputedShort',
    tooltip: 'gtradePeakCollateralRoiTooltip',
  },
}
