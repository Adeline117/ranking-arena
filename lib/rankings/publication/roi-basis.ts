/**
 * Basis label of a published ROI that Arena computed (#1033).
 *
 * `public.leaderboard_ranks.roi` is normally the exchange's own figure. For a
 * pure DEX whose board publishes no ROI, the owner allowed Arena to compute
 * one (#708: gtrade, window realized net PnL / peak open collateral). Such a
 * value must be labelled wherever it is shown, so the scoring worker writes
 * `leaderboard_ranks.roi_basis` (20261204221302) in the same row.
 *
 * The label is decided from the reviewed contracts, never from the source
 * name, and only when BOTH hold for every registry slug behind the public
 * source:
 *
 *   1. the registered board contract (`lib/metric-trust.ts`) has no ROI field
 *      at all — a board row of this source can never carry its own ROI, so a
 *      published ROI can only have come from the profile;
 *   2. the registered profile capture contract declares ROI as a registered
 *      derivation (`lib/ingest/profile-capture/contract.ts`), and that
 *      derivation has a basis label below.
 *
 * Anything else is NULL. In particular a source whose board contract carries
 * ROI is never labelled, even if its profile contract declares a derivation:
 * its published ROI may be the exchange's own, and labelling that as computed
 * by Arena is the error this rule exists to prevent. GMX is such a source
 * (its board contract normalizes realizedPnl / maxCapital), so it stays NULL.
 */

import {
  getProfileCaptureContract,
  isProfileMetricDerivation,
  type ProfileCaptureContract,
} from '@/lib/ingest/profile-capture/contract'
import { getRegisteredMetricSourceContract, type MetricSourceContract } from '@/lib/metric-trust'

/** Basis label per registered ROI derivation (`<id>@<n>`). */
export const ROI_BASIS_BY_DERIVATION: Readonly<Record<string, string>> = Object.freeze({
  'gtrade-peak-open-collateral-roi@1': 'peak_open_collateral_usd',
})

/** What the column may hold: a lower-case identifier. */
const ROI_BASIS = /^[a-z][a-z0-9_]{0,63}$/

export interface RoiBasisRegistries {
  boardContract: (registrySlug: string) => Pick<MetricSourceContract, 'fields'> | null
  profileContract: (registrySlug: string) => Pick<ProfileCaptureContract, 'metrics'> | null
  basisByDerivation: Readonly<Record<string, string>>
}

const REGISTERED: RoiBasisRegistries = {
  boardContract: getRegisteredMetricSourceContract,
  profileContract: getProfileCaptureContract,
  basisByDerivation: ROI_BASIS_BY_DERIVATION,
}

/** The basis of one registry slug's ROI when Arena computed it, else null. */
export function registrySlugDerivedRoiBasis(
  registrySlug: string,
  registries: RoiBasisRegistries = REGISTERED
): string | null {
  const board = registries.boardContract(registrySlug)
  // No reviewed board contract: nothing proves the board has no ROI.
  if (!board) return null
  if (board.fields.some((field) => field.metric === 'roi')) return null
  const roi = registries.profileContract(registrySlug)?.metrics.roi
  if (!roi || !isProfileMetricDerivation(roi)) return null
  const basis = registries.basisByDerivation[roi.derivation]
  return typeof basis === 'string' && ROI_BASIS.test(basis) ? basis : null
}

/**
 * The basis of a public source's ROI: every registry slug behind it must be
 * Arena-derived on the same basis. An empty list, or any slug that is not, is
 * NULL.
 */
export function derivedRoiBasis(
  registrySlugs: readonly string[],
  registries: RoiBasisRegistries = REGISTERED
): string | null {
  if (registrySlugs.length === 0) return null
  const first = registrySlugDerivedRoiBasis(registrySlugs[0], registries)
  if (first === null) return null
  return registrySlugs.every((slug) => registrySlugDerivedRoiBasis(slug, registries) === first)
    ? first
    : null
}

/** Basis per public source of a publication; only labelled sources are present. */
export function roiBasisBySource(
  aliases: ReadonlyArray<{ source: string; registry_slugs: readonly string[] }>,
  registries: RoiBasisRegistries = REGISTERED
): Map<string, string> {
  const labelled = new Map<string, string>()
  for (const alias of aliases) {
    const basis = derivedRoiBasis(alias.registry_slugs, registries)
    if (basis !== null) labelled.set(alias.source, basis)
  }
  return labelled
}

/** The value written next to a row's ROI: never a label without an ROI. */
export function publishedRoiBasis(roi: number | null, sourceBasis: string | null): string | null {
  return roi !== null && Number.isFinite(roi) ? sourceBasis : null
}
