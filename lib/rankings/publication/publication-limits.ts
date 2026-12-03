/**
 * Publication size limits, configurable per season and per source (#727,
 * phase 5 step 2). Defaults keep today's behaviour exactly: every source of
 * every season publishes its board's top 1,000 ranks, and one generation holds
 * at most 64,000 rows.
 *
 *   SOURCE_PUBLICATION_RANK_LIMITS  JSON, optional:
 *     {
 *       "default": 1000,                      // every season, every source
 *       "sources": { "bybit": 3000 },         // these sources, every season
 *       "seasons": {
 *         "90D": { "default": 2000, "sources": { "bybit_mt5": 1000 } }
 *       }
 *     }
 *   Precedence for one source in one season: seasons.<S>.sources.<src>,
 *   sources.<src>, seasons.<S>.default, default, 1000. Unknown keys, a
 *   non-integer, a value outside 1..SOURCE_PUBLICATION_RANK_LIMIT_CEILING or a
 *   malformed source name refuse the season (never a silent fallback).
 *
 *   RANK_PUBLICATION_MAX_ROWS_PER_GENERATION  integer, optional: 1..64,000.
 *   64,000 is also the database's bound (claim function and table CHECK,
 *   20260729014500); raising it needs a migration first, so a larger value is
 *   refused here.
 */

import type { PublicationWindow } from './source-publication-evidence'

export const SOURCE_PUBLICATION_DEFAULT_RANK_LIMIT = 1000
/** Sanity ceiling for one source's rank limit (largest board today ~47,000). */
export const SOURCE_PUBLICATION_RANK_LIMIT_CEILING = 100_000
export const SOURCE_PUBLICATION_RANK_LIMITS_ENV = 'SOURCE_PUBLICATION_RANK_LIMITS'

/** The database bound on one generation (20260729014500); config may only lower it. */
export const DATABASE_MAX_ROWS_PER_GENERATION = 64_000
export const RANK_PUBLICATION_MAX_ROWS_ENV = 'RANK_PUBLICATION_MAX_ROWS_PER_GENERATION'

const SEASONS: readonly PublicationWindow[] = ['7D', '30D', '90D']
const SOURCE_NAME = /^[a-z0-9]+(?:_[a-z0-9]+)*$/

export class PublicationLimitsConfigError extends Error {
  readonly code = 'invalid_publication_limits'
  constructor(message: string) {
    super(message)
    this.name = 'PublicationLimitsConfigError'
  }
}

export interface SourcePublicationRankLimits {
  season: PublicationWindow
  /** Limit of every source without its own entry. */
  defaultLimit: number
  /** Sources whose limit differs from defaultLimit. */
  bySource: ReadonlyMap<string, number>
  limitFor(source: string): number
  /** One log line: `rank limits: default 1000, bybit=3000 (SOURCE_PUBLICATION_RANK_LIMITS)`. */
  description: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function fail(message: string): never {
  throw new PublicationLimitsConfigError(`${SOURCE_PUBLICATION_RANK_LIMITS_ENV}: ${message}`)
}

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], where: string) {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key))
  if (unknown.length > 0) fail(`unknown key(s) ${unknown.join(', ')} in ${where}`)
}

function limitValue(value: unknown, where: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > SOURCE_PUBLICATION_RANK_LIMIT_CEILING
  ) {
    fail(`${where} must be an integer in 1..${SOURCE_PUBLICATION_RANK_LIMIT_CEILING}`)
  }
  return value
}

function sourceLimits(value: unknown, where: string): Map<string, number> {
  if (value === undefined) return new Map()
  if (!isRecord(value)) fail(`${where} must be an object`)
  const limits = new Map<string, number>()
  for (const [source, limit] of Object.entries(value)) {
    if (!SOURCE_NAME.test(source))
      fail(`${where} has a malformed source name ${JSON.stringify(source)}`)
    limits.set(source, limitValue(limit, `${where}.${source}`))
  }
  return limits
}

/**
 * The rank limits of one season. `raw` is the environment value (undefined or
 * empty = defaults).
 */
export function resolveSourcePublicationRankLimits(
  season: PublicationWindow,
  raw: string | undefined = process.env[SOURCE_PUBLICATION_RANK_LIMITS_ENV]
): SourcePublicationRankLimits {
  let defaultLimit = SOURCE_PUBLICATION_DEFAULT_RANK_LIMIT
  let bySource = new Map<string, number>()
  const configured = raw !== undefined && raw.trim() !== ''

  if (configured) {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      fail('is not valid JSON')
    }
    if (!isRecord(parsed)) fail('must be a JSON object')
    onlyKeys(parsed, ['default', 'sources', 'seasons'], 'the top level')
    if (parsed.default !== undefined) defaultLimit = limitValue(parsed.default, 'default')
    const everySeason = sourceLimits(parsed.sources, 'sources')

    let seasonDefault: number | undefined
    let seasonSources = new Map<string, number>()
    if (parsed.seasons !== undefined) {
      if (!isRecord(parsed.seasons)) fail('seasons must be an object')
      onlyKeys(parsed.seasons, SEASONS, 'seasons')
      for (const [name, value] of Object.entries(parsed.seasons)) {
        if (!isRecord(value)) fail(`seasons.${name} must be an object`)
        onlyKeys(value, ['default', 'sources'], `seasons.${name}`)
        // Validate every season, not only the one being published.
        const thisDefault =
          value.default === undefined
            ? undefined
            : limitValue(value.default, `seasons.${name}.default`)
        const theseSources = sourceLimits(value.sources, `seasons.${name}.sources`)
        if (name === season) {
          seasonDefault = thisDefault
          seasonSources = theseSources
        }
      }
    }
    defaultLimit = seasonDefault ?? defaultLimit
    bySource = new Map([...everySeason, ...seasonSources])
    for (const [source, limit] of bySource) {
      if (limit === defaultLimit) bySource.delete(source)
    }
  }

  const overrides = [...bySource]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([source, limit]) => `${source}=${limit}`)
  return {
    season,
    defaultLimit,
    bySource,
    limitFor: (source) => bySource.get(source) ?? defaultLimit,
    description: `rank limits: default ${defaultLimit}${
      overrides.length > 0 ? `, ${overrides.join(', ')}` : ''
    } (${configured ? SOURCE_PUBLICATION_RANK_LIMITS_ENV : 'built-in'})`,
  }
}

/** The generation row bound: 1..64,000 (the database bound), default 64,000. */
export function resolveMaxRowsPerGeneration(
  raw: string | undefined = process.env[RANK_PUBLICATION_MAX_ROWS_ENV]
): number {
  if (raw === undefined || raw.trim() === '') return DATABASE_MAX_ROWS_PER_GENERATION
  const value = Number(raw.trim())
  if (!/^\d+$/.test(raw.trim()) || !Number.isSafeInteger(value) || value < 1) {
    throw new PublicationLimitsConfigError(
      `${RANK_PUBLICATION_MAX_ROWS_ENV} must be a positive integer`
    )
  }
  if (value > DATABASE_MAX_ROWS_PER_GENERATION) {
    throw new PublicationLimitsConfigError(
      `${RANK_PUBLICATION_MAX_ROWS_ENV}=${value} exceeds the database bound of ${DATABASE_MAX_ROWS_PER_GENERATION} rows per generation (raising it needs a migration)`
    )
  }
  return value
}
