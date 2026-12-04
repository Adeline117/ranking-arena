/**
 * `quarantined`: the publication isolated this source from at least one
 * season's cohort (not fresh / count-check failed), so it is NOT on the public
 * leaderboard for that season even though the registry still promises it.
 *
 * `held`: the source is past the stale threshold, but every late season's
 * newest crawl read the whole board within that threshold and only waits for
 * the count gate to adopt the board's new size (#925). The public board keeps
 * the last PASSED snapshot meanwhile. Listed, not counted as stale; past the
 * critical threshold it is `critical` like any other source. A season the
 * gate has just adopted stays held until the next rank publication moves its
 * watermark, for a bounded time.
 */
export const FRESHNESS_STATUSES = [
  'fresh',
  'stale',
  'critical',
  'unknown',
  'quarantined',
  'held',
] as const

export type FreshnessStatus = (typeof FRESHNESS_STATUSES)[number]

export interface PlatformFreshnessStatus {
  platform: string
  displayName: string
  lastUpdate: string | null
  ageMs: number | null
  ageHours: number | null
  status: FreshnessStatus
  recordCount: number
  /** Present when the publication isolated this source from a season. */
  quarantine?: SourceQuarantine[]
  /** Present when status is `held`: the seasons waiting for the count gate. */
  hold?: SourceCountGateHold[]
}

export const COUNT_GATE_HOLD_REASONS = ['count_gate_pending', 'count_gate_adopted'] as const
export type SourceCountGateHoldReason = (typeof COUNT_GATE_HOLD_REASONS)[number]

export interface SourceCountGateHold {
  season: string
  /**
   * `count_gate_pending`: the gate still waits for its quorum.
   * `count_gate_adopted`: the gate passed a later crawl; the public watermark
   * moves at the next rank publication.
   */
  reason: SourceCountGateHoldReason
  /** When the newest complete crawl of this season was taken. */
  lastCrawlAt: string
  /** Rows that crawl read, and the baseline the count gate compared against. */
  actualCount: number
  baselineUsed: number | null
}

export interface SourceQuarantine {
  season: string
  reasons: string[]
  /** First isolation of the current unbroken run. */
  since: string
  /** Last publication that (re)confirmed the isolation. */
  lastConfirmedAt: string
}

export interface FreshnessReport {
  ok: boolean
  checked_at: string
  summary: {
    total: number
    fresh: number
    stale: number
    critical: number
    unknown: number
    quarantined: number
    held: number
  }
  thresholds: {
    stale_hours: number
    critical_hours: number
  }
  platforms: PlatformFreshnessStatus[]
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`)
  }
  return value as Record<string, unknown>
}

function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new TypeError(`${label} must be a non-empty string`)
  }
  return value
}

function timestamp(value: unknown, label: string): string {
  const text = nonEmptyString(value, label)
  if (!Number.isFinite(Date.parse(text))) throw new TypeError(`${label} must be a timestamp`)
  return text
}

function nullableTimestamp(value: unknown, label: string): string | null {
  return value === null ? null : timestamp(value, label)
}

function finiteNonNegativeNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new TypeError(`${label} must be a finite non-negative number`)
  }
  return value
}

function nonNegativeInteger(value: unknown, label: string): number {
  const number = finiteNonNegativeNumber(value, label)
  if (!Number.isSafeInteger(number)) throw new TypeError(`${label} must be an integer`)
  return number
}

function nullableFiniteNonNegativeNumber(value: unknown, label: string): number | null {
  return value === null ? null : finiteNonNegativeNumber(value, label)
}

function status(value: unknown, label: string): FreshnessStatus {
  if (!FRESHNESS_STATUSES.includes(value as FreshnessStatus)) {
    throw new TypeError(`${label} is invalid`)
  }
  return value as FreshnessStatus
}

function quarantineList(value: unknown, index: number): SourceQuarantine[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`freshness platform ${index} quarantine must be an array`)
  }
  return value.map((entry, entryIndex) => {
    const label = `freshness platform ${index} quarantine ${entryIndex}`
    const item = record(entry, label)
    if (!Array.isArray(item.reasons) || !item.reasons.every((r) => typeof r === 'string')) {
      throw new TypeError(`${label} reasons must be strings`)
    }
    return {
      season: nonEmptyString(item.season, `${label} season`),
      reasons: item.reasons as string[],
      since: timestamp(item.since, `${label} since`),
      lastConfirmedAt: timestamp(item.lastConfirmedAt, `${label} lastConfirmedAt`),
    }
  })
}

function holdList(value: unknown, index: number): SourceCountGateHold[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`freshness platform ${index} hold must be an array`)
  }
  return value.map((entry, entryIndex) => {
    const label = `freshness platform ${index} hold ${entryIndex}`
    const item = record(entry, label)
    if (!COUNT_GATE_HOLD_REASONS.includes(item.reason as SourceCountGateHoldReason)) {
      throw new TypeError(`${label} reason is invalid`)
    }
    return {
      season: nonEmptyString(item.season, `${label} season`),
      reason: item.reason as SourceCountGateHoldReason,
      lastCrawlAt: timestamp(item.lastCrawlAt, `${label} lastCrawlAt`),
      actualCount: nonNegativeInteger(item.actualCount, `${label} actualCount`),
      baselineUsed:
        item.baselineUsed === null
          ? null
          : nonNegativeInteger(item.baselineUsed, `${label} baselineUsed`),
    }
  })
}

/**
 * Validate the authenticated admin response before it can be rendered.
 *
 * A 401 body, an HTML error page parsed as null, or a partially deployed
 * contract must never become an empty/healthy dashboard.
 */
export function parseFreshnessReport(value: unknown): FreshnessReport {
  const report = record(value, 'freshness report')
  if (typeof report.ok !== 'boolean') throw new TypeError('freshness report ok must be boolean')

  const summaryRecord = record(report.summary, 'freshness summary')
  const summary = {
    total: nonNegativeInteger(summaryRecord.total, 'freshness summary total'),
    fresh: nonNegativeInteger(summaryRecord.fresh, 'freshness summary fresh'),
    stale: nonNegativeInteger(summaryRecord.stale, 'freshness summary stale'),
    critical: nonNegativeInteger(summaryRecord.critical, 'freshness summary critical'),
    unknown: nonNegativeInteger(summaryRecord.unknown, 'freshness summary unknown'),
    // Older deployments did not report quarantine; absent means none.
    quarantined:
      summaryRecord.quarantined === undefined
        ? 0
        : nonNegativeInteger(summaryRecord.quarantined, 'freshness summary quarantined'),
    // Older deployments did not report count-gate holds; absent means none.
    held:
      summaryRecord.held === undefined
        ? 0
        : nonNegativeInteger(summaryRecord.held, 'freshness summary held'),
  }

  const thresholdRecord = record(report.thresholds, 'freshness thresholds')
  const thresholds = {
    stale_hours: finiteNonNegativeNumber(thresholdRecord.stale_hours, 'freshness stale threshold'),
    critical_hours: finiteNonNegativeNumber(
      thresholdRecord.critical_hours,
      'freshness critical threshold'
    ),
  }
  if (thresholds.critical_hours <= thresholds.stale_hours) {
    throw new TypeError('freshness critical threshold must exceed stale threshold')
  }

  if (!Array.isArray(report.platforms)) {
    throw new TypeError('freshness platforms must be an array')
  }
  const seenPlatforms = new Set<string>()
  const platforms = report.platforms.map((value, index): PlatformFreshnessStatus => {
    const platformRecord = record(value, `freshness platform ${index}`)
    const platform = nonEmptyString(platformRecord.platform, `freshness platform ${index} id`)
    if (seenPlatforms.has(platform)) throw new TypeError('freshness platforms must be unique')
    seenPlatforms.add(platform)

    return {
      platform,
      displayName: nonEmptyString(
        platformRecord.displayName,
        `freshness platform ${index} displayName`
      ),
      lastUpdate: nullableTimestamp(
        platformRecord.lastUpdate,
        `freshness platform ${index} lastUpdate`
      ),
      ageMs: nullableFiniteNonNegativeNumber(
        platformRecord.ageMs,
        `freshness platform ${index} ageMs`
      ),
      ageHours: nullableFiniteNonNegativeNumber(
        platformRecord.ageHours,
        `freshness platform ${index} ageHours`
      ),
      status: status(platformRecord.status, `freshness platform ${index} status`),
      recordCount: nonNegativeInteger(
        platformRecord.recordCount,
        `freshness platform ${index} recordCount`
      ),
      ...(platformRecord.quarantine === undefined
        ? {}
        : { quarantine: quarantineList(platformRecord.quarantine, index) }),
      ...(platformRecord.hold === undefined ? {} : { hold: holdList(platformRecord.hold, index) }),
    }
  })

  const statusCounts = Object.fromEntries(
    FRESHNESS_STATUSES.map((freshnessStatus) => [
      freshnessStatus,
      platforms.filter((platform) => platform.status === freshnessStatus).length,
    ])
  ) as Record<FreshnessStatus, number>
  if (
    summary.total !== platforms.length ||
    summary.total !==
      summary.fresh +
        summary.stale +
        summary.critical +
        summary.unknown +
        summary.quarantined +
        summary.held ||
    summary.fresh !== statusCounts.fresh ||
    summary.stale !== statusCounts.stale ||
    summary.critical !== statusCounts.critical ||
    summary.unknown !== statusCounts.unknown ||
    summary.quarantined !== statusCounts.quarantined ||
    summary.held !== statusCounts.held
  ) {
    throw new TypeError('freshness summary does not match platform statuses')
  }

  const expectedOk =
    summary.stale === 0 &&
    summary.critical === 0 &&
    summary.unknown === 0 &&
    summary.quarantined === 0 &&
    summary.held === 0
  if (report.ok !== expectedOk) throw new TypeError('freshness ok does not match summary')

  return {
    ok: report.ok,
    checked_at: timestamp(report.checked_at, 'freshness checked_at'),
    summary,
    thresholds,
    platforms,
  }
}
