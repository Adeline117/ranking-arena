/**
 * UI-safe disclosure contracts for source-specific PnL semantics.
 *
 * Never infer these semantics from the source slug alone: old and new rows can
 * coexist during a cutover. Callers may use the specialized GMX copy only when
 * every independently persisted contract field agrees.
 */

import type { TraderCoreModules } from './types'

const DAY_SECONDS = 86_400
const SUPPORTED_WINDOWS = new Set([7, 30, 90])

export interface GmxRealizedNetDisclosure {
  kind: 'gmx_realized_net_completed_utc_days'
  windowFrom: number
  windowTo: number
  windowDurationDays: 7 | 30 | 90
}

export interface GmxMaxCapitalRoiDisclosure {
  kind: 'gmx_realized_net_on_window_max_capital'
  windowFrom: number
  windowTo: number
  windowDurationDays: 7 | 30 | 90
}

function integer(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null
}

/**
 * Returns a renderable disclosure only for the fully proven GMX v2 contract.
 * Legacy GMX rows, mixed-basis rows, partial fetches, and malformed windows all
 * fail closed to the generic PnL UI.
 */
export function readGmxRealizedNetDisclosure(
  source: string,
  extras: Record<string, unknown> | null | undefined
): GmxRealizedNetDisclosure | null {
  if (source !== 'gmx' || !extras) return null
  if (
    extras.pnl_basis !== 'gmx_period_realized_net' ||
    extras.pnl_includes_unrealized !== false ||
    extras.pnl_components_complete !== true ||
    extras.profile_series_contract !== 'unavailable_same_basis' ||
    extras.profile_window_metrics_complete === false ||
    extras.window_semantics !== 'completed_utc_days'
  ) {
    return null
  }

  const windowFrom = integer(extras.window_from)
  const windowTo = integer(extras.window_to)
  const windowDurationDays = integer(extras.window_duration_days)
  if (
    windowFrom === null ||
    windowTo === null ||
    windowDurationDays === null ||
    !SUPPORTED_WINDOWS.has(windowDurationDays) ||
    windowFrom <= 0 ||
    windowTo <= windowFrom ||
    windowFrom % DAY_SECONDS !== 0 ||
    windowTo % DAY_SECONDS !== 0 ||
    windowTo - windowFrom !== windowDurationDays * DAY_SECONDS
  ) {
    return null
  }

  return {
    kind: 'gmx_realized_net_completed_utc_days',
    windowFrom,
    windowTo,
    windowDurationDays: windowDurationDays as 7 | 30 | 90,
  }
}

/**
 * Core-module guard used while a period switch may still expose the previous
 * React Query result. The copy is safe only when request period, response
 * period, provenance, persisted window, and the visible PnL value all agree.
 */
export function readGmxRealizedNetModuleDisclosure(
  source: string,
  expectedTimeframe: 7 | 30 | 90,
  modules:
    | Pick<TraderCoreModules, 'timeframe' | 'stats' | 'extras' | 'provenance'>
    | null
    | undefined
): GmxRealizedNetDisclosure | null {
  if (
    !modules ||
    modules.timeframe !== expectedTimeframe ||
    modules.provenance.source !== source ||
    typeof modules.stats.pnl !== 'number' ||
    !Number.isFinite(modules.stats.pnl)
  ) {
    return null
  }

  const disclosure = readGmxRealizedNetDisclosure(source, modules.extras)
  return disclosure?.windowDurationDays === expectedTimeframe ? disclosure : null
}

/**
 * GMX ROI is not an exchange-generic return: it divides the same realized-net
 * numerator by maxCapital inside the selected complete-day window. Keep this
 * independent from the PnL label so a missing ROI-basis proof cannot be inferred.
 */
export function readGmxMaxCapitalRoiModuleDisclosure(
  source: string,
  expectedTimeframe: 7 | 30 | 90,
  modules:
    | Pick<TraderCoreModules, 'timeframe' | 'stats' | 'extras' | 'provenance'>
    | null
    | undefined
): GmxMaxCapitalRoiDisclosure | null {
  if (
    !modules ||
    modules.timeframe !== expectedTimeframe ||
    modules.provenance.source !== source ||
    modules.extras.roi_basis !== 'max_capital_usd' ||
    typeof modules.stats.roi !== 'number' ||
    !Number.isFinite(modules.stats.roi)
  ) {
    return null
  }

  const pnlContract = readGmxRealizedNetDisclosure(source, modules.extras)
  if (!pnlContract || pnlContract.windowDurationDays !== expectedTimeframe) return null

  return {
    kind: 'gmx_realized_net_on_window_max_capital',
    windowFrom: pnlContract.windowFrom,
    windowTo: pnlContract.windowTo,
    windowDurationDays: pnlContract.windowDurationDays,
  }
}

/**
 * gTrade ROI is computed by Arena, not published by gains.trade (owner
 * decision 2026-12-05, #708 / #958): window realized net PnL divided by the
 * peak open collateral inside the window. The copy is safe only when every
 * persisted contract field says so; the source slug alone proves nothing.
 */
export interface GtradePeakCollateralRoiDisclosure {
  kind: 'gtrade_realized_net_on_peak_open_collateral'
  windowDurationDays: 7 | 30 | 90
}

export function readGtradePeakCollateralRoiModuleDisclosure(
  source: string,
  expectedTimeframe: 7 | 30 | 90,
  modules:
    | Pick<TraderCoreModules, 'timeframe' | 'stats' | 'extras' | 'provenance'>
    | null
    | undefined
): GtradePeakCollateralRoiDisclosure | null {
  if (
    source !== 'gtrade' ||
    !modules ||
    modules.timeframe !== expectedTimeframe ||
    modules.provenance.source !== source ||
    modules.extras.roi_basis !== 'peak_open_collateral_usd' ||
    modules.extras.roi_source !== 'derived_by_arena' ||
    modules.extras.pnl_includes_unrealized !== false ||
    modules.extras.profile_window_metrics_complete !== true ||
    typeof modules.stats.roi !== 'number' ||
    !Number.isFinite(modules.stats.roi)
  ) {
    return null
  }
  // The denominator the copy names must be on the row too: a ROI without a
  // positive persisted capital basis is not this formula.
  const peak = modules.extras.gtrade_peak_open_collateral_usd
  if (typeof peak !== 'number' || !Number.isFinite(peak) || peak <= 0) return null
  return {
    kind: 'gtrade_realized_net_on_peak_open_collateral',
    windowDurationDays: expectedTimeframe,
  }
}

/** Any source-specific ROI basis the UI must spell out. */
export type RoiDisclosure = GmxMaxCapitalRoiDisclosure | GtradePeakCollateralRoiDisclosure

export function readRoiModuleDisclosure(
  source: string,
  expectedTimeframe: 7 | 30 | 90,
  modules:
    | Pick<TraderCoreModules, 'timeframe' | 'stats' | 'extras' | 'provenance'>
    | null
    | undefined
): RoiDisclosure | null {
  return (
    readGmxMaxCapitalRoiModuleDisclosure(source, expectedTimeframe, modules) ??
    readGtradePeakCollateralRoiModuleDisclosure(source, expectedTimeframe, modules)
  )
}

/** i18n keys of the ROI label and tooltip a disclosure replaces the generic ones with. */
export function roiDisclosureCopyKeys(disclosure: RoiDisclosure): {
  label: 'gmxMaxCapitalRoiLabel' | 'gtradePeakCollateralRoiLabel'
  tooltip: 'gmxMaxCapitalRoiTooltip' | 'gtradePeakCollateralRoiTooltip'
} {
  return disclosure.kind === 'gtrade_realized_net_on_peak_open_collateral'
    ? { label: 'gtradePeakCollateralRoiLabel', tooltip: 'gtradePeakCollateralRoiTooltip' }
    : { label: 'gmxMaxCapitalRoiLabel', tooltip: 'gmxMaxCapitalRoiTooltip' }
}
