'use client'

// 2026-07-12 治 SSR 裸 key:模块顶层同步注册全量 en 字典(路由级代码分割 →
// 只进本路由 chunk,不碰首页 LCP)。SSR 与客户端首绘同模块图 → t() 两端可解
// 全量 key,零键名泄漏、零水合错配,页面保持静态预渲染。
import enFull from '@/lib/i18n/en'
import { registerFullDict } from '@/lib/i18n'
registerFullDict('en', enFull as unknown as Record<string, string>)

import { useState, useEffect, useCallback, useMemo } from 'react'
import { tokens } from '@/lib/design-tokens'
import { Text, Button } from '@/app/components/base'
import ErrorState from '@/app/components/ui/ErrorState'
import EmptyState from '@/app/components/ui/EmptyState'
import { useLanguage, type TranslationFunction } from '@/app/components/Providers/LanguageProvider'
import { formatTimeAgo } from '@/lib/utils/date'
import { PRODUCT_FACTS } from '@/lib/config/product-facts'
import { SOURCE_TYPE_MAP } from '@/lib/constants/exchanges'

interface RankingFreshnessDetails {
  checkedAt: string
  sourceSummary: {
    total: number
    fresh: number
    stale: number
    critical: number
    unknown: number
  }
  coverage: {
    expectedSourceBoards: number
    visibleSourceBoards: number
  }
  thresholds: {
    staleHours: number
    criticalHours: number
  }
  latestSuccessfulPublicationAt: string | null
  publicationSeason: '90D'
  sources: Array<{
    platform: string
    displayName: string
    lastUpdate: string | null
    ageHours: number | null
    status: 'fresh' | 'stale' | 'critical' | 'unknown' | 'quarantined'
    recordCount: number
  }>
}

interface HealthCheck {
  status: 'pass' | 'fail' | 'skip'
  message?: string
  latency?: number
  details?: RankingFreshnessDetails
}

interface HealthData {
  status: 'healthy' | 'degraded' | 'unhealthy'
  timestamp: string
  version: string
  uptime: number
  checks: Record<string, HealthCheck>
}

/** Semantic health level, decoupled from the various raw status strings. */
type Level = 'operational' | 'degraded' | 'down'

const STATUS_FETCH_TIMEOUT_MS = 12_000

function levelFor(raw: string): Level {
  if (raw === 'pass' || raw === 'healthy' || raw === 'ok') return 'operational'
  if (raw === 'fail' || raw === 'unhealthy' || raw === 'down') return 'down'
  return 'degraded'
}

function levelForSource(raw: RankingFreshnessDetails['sources'][number]['status']): Level {
  if (raw === 'fresh') return 'operational'
  if (raw === 'critical') return 'down'
  return 'degraded'
}

// 面向用户的组件名(#695):/api/health 的检查键是工程名(api/database/redis/
// freshness)。状态页只展示用户能感知的三项,并用本地化名称;Redis 等内部依赖
// 不对外展示(它异常时 /api/health 仍返回 202,用户侧排行服务照常)。
const PUBLIC_COMPONENT_LABEL_KEY: Record<string, string> = {
  api: 'statusComponentWebsite',
  database: 'statusComponentData',
  freshness: 'statusComponentRankings',
}
const PUBLIC_COMPONENT_INCIDENT_KEY: Record<string, string> = {
  api: 'statusIncidentWebsite',
  database: 'statusIncidentData',
  freshness: 'statusIncidentRankings',
}

const BOARD_TYPE_LABEL_KEY: Record<string, string> = {
  futures: 'categoryFutures',
  spot: 'categorySpot',
  web3: 'categoryWeb3',
}

/** 交易所名 + 板块名(合约/现货/链上),区分同名交易所的不同来源板。 */
function sourceBoardLabel(platform: string, displayName: string, t: TranslationFunction): string {
  const type = SOURCE_TYPE_MAP[platform]
  const key = type ? BOARD_TYPE_LABEL_KEY[type] : undefined
  if (!key || new RegExp(type, 'i').test(displayName)) return displayName
  return `${displayName} · ${t(key)}`
}

const LEVEL_COLOR: Record<Level, string> = {
  operational: tokens.colors.accent.success,
  degraded: tokens.colors.accent.warning,
  down: tokens.colors.accent.error,
}
const LEVEL_LABEL_KEY: Record<Level, string> = {
  operational: 'statusLevelOperational',
  degraded: 'statusLevelDegraded',
  down: 'statusLevelDown',
}

/**
 * Status indicator with colorblind-safe redundancy: each level has a distinct
 * SHAPE (check / triangle-alert / x) in addition to color. Mirrors the arrow
 * pattern in Metric — color is reinforcement, never the only signal.
 */
function StatusIcon({
  level,
  size = 14,
  t,
}: {
  level: Level
  size?: number
  t: TranslationFunction
}) {
  const color = LEVEL_COLOR[level]
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: color,
    strokeWidth: 2.2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    style: { flexShrink: 0, marginRight: tokens.spacing[2] },
    role: 'img',
    'aria-label': t(LEVEL_LABEL_KEY[level]),
  }
  if (level === 'operational') {
    // circle + check
    return (
      <svg {...common}>
        <circle cx="12" cy="12" r="9" />
        <path d="M8.5 12.5l2.5 2.5 4.5-5" />
      </svg>
    )
  }
  if (level === 'degraded') {
    // triangle + exclamation
    return (
      <svg {...common}>
        <path d="M12 4L2.5 20h19L12 4z" />
        <line x1="12" y1="10" x2="12" y2="14" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
    )
  }
  // down: circle + x
  return (
    <svg {...common}>
      <circle cx="12" cy="12" r="9" />
      <line x1="9" y1="9" x2="15" y2="15" />
      <line x1="15" y1="9" x2="9" y2="15" />
    </svg>
  )
}

interface Incident {
  key: string
  name: string
  level: Level
  message: string
}

export default function StatusPage() {
  const { t, language } = useLanguage()
  const [health, setHealth] = useState<HealthData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const fetchData = useCallback(async () => {
    setError(null)
    setLoading(true)
    const controller = new AbortController()
    const timeout = setTimeout(
      () => controller.abort(new Error('Status request deadline exceeded')),
      STATUS_FETCH_TIMEOUT_MS
    )
    try {
      const hRes = await fetch('/api/health', {
        cache: 'no-store',
        signal: controller.signal,
      })
      // /api/health returns 503/202 on degraded/unhealthy but with a valid body —
      // only treat a truly unreadable response as a hard error.
      let parsedHealth: HealthData | null = null
      try {
        parsedHealth = (await hRes.json()) as HealthData
      } catch {
        parsedHealth = null
      }
      if (parsedHealth && parsedHealth.checks) {
        setHealth(parsedHealth)
      } else {
        throw new Error(`Health endpoint returned ${hRes.status} with no readable body`)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t('statusFetchFailed'))
    } finally {
      clearTimeout(timeout)
      setLoading(false)
    }
  }, [t])

  useEffect(() => {
    fetchData()
    const interval = setInterval(fetchData, 30000)
    return () => clearInterval(interval)
  }, [fetchData])

  // Live "current availability": fraction of MONITORED components (health checks
  // that ran, excluding skipped/unconfigured ones) that are
  // currently operational. This is a real, live figure derived from the health
  // API — NOT a fabricated historical uptime SLA.
  const { operationalCount, monitoredCount, incidents } = useMemo(() => {
    const inc: Incident[] = []
    let operational = 0
    let monitored = 0

    if (health) {
      for (const [name, check] of Object.entries(health.checks)) {
        if (check.status === 'skip') continue // not configured / not monitored
        if (!PUBLIC_COMPONENT_LABEL_KEY[name]) continue // internal dependency
        monitored++
        const level = levelFor(check.status)
        if (level === 'operational') operational++
        else
          inc.push({
            key: `svc:${name}`,
            name: t(PUBLIC_COMPONENT_LABEL_KEY[name]),
            level,
            message: t(PUBLIC_COMPONENT_INCIDENT_KEY[name]),
          })
      }
    }

    // Sort worst-first so real outages surface above stale-data warnings.
    inc.sort((a, b) => (a.level === 'down' ? 0 : 1) - (b.level === 'down' ? 0 : 1))
    return {
      operationalCount: operational,
      monitoredCount: monitored,
      incidents: inc,
    }
  }, [health, t])

  const freshnessDetails = health?.checks.freshness?.details

  // 来源计数全部取自同一份来源列表(#695):此前「N/23 个来源新鲜」把暂停展示的
  // 来源算进分母,与板块覆盖数对不上。这里分母只算在榜来源,暂停的单列。
  const sourceCounts = useMemo(() => {
    const sources = freshnessDetails?.sources ?? []
    const active = sources.filter((s) => s.status !== 'quarantined')
    return {
      active: active.length,
      fresh: active.filter((s) => s.status === 'fresh').length,
      paused: sources.length - active.length,
    }
  }, [freshnessDetails])

  // 2026-07-04 修 U12:此前总状态只看 health.status,忽略被监控平台的陈旧/退化,
  // 导致顶部绿勾「所有系统正常」与下方 57.1%/4-of-7 组件退化自相矛盾(数据可信度打脸)。
  // 改为取 health.status 与组件实况的较差者:任一组件退化(有 incident 或可用率<100%)
  // 则总状态至少 degraded。
  const baseLevel: Level = health ? levelFor(health.status) : 'degraded'
  const componentsDegraded = incidents.length > 0 || operationalCount < monitoredCount
  const overallLevel: Level =
    baseLevel === 'down' ? 'down' : componentsDegraded ? 'degraded' : baseLevel

  const cardStyle: React.CSSProperties = {
    background: tokens.colors.bg.secondary,
    border: `1px solid ${tokens.colors.border.primary}`,
    borderRadius: tokens.radius.lg,
    padding: tokens.spacing[6],
    marginBottom: tokens.spacing[4],
    transition: `border-color ${tokens.transition.base}`,
  }

  const rowStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: `${tokens.spacing[2]} 0`,
    borderBottom: `1px solid ${tokens.colors.border.primary}`,
    gap: tokens.spacing[3],
  }

  const sectionHeadingStyle: React.CSSProperties = {
    fontSize: tokens.typography.fontSize.sm,
    fontWeight: tokens.typography.fontWeight.semibold,
    marginBottom: tokens.spacing[4],
    color: tokens.colors.text.secondary,
  }

  // Hard failure with no data at all → real error surface, not a blank page.
  const hardError = !!error && !health

  return (
    <div
      style={{
        minHeight: '100vh',
        background: tokens.colors.bg.primary,
        color: tokens.colors.text.primary,
        fontFamily: tokens.typography.fontFamily.sans.join(', '),
      }}
    >
      <div
        style={{
          maxWidth: 640,
          margin: '0 auto',
          padding: `${tokens.spacing[6]} ${tokens.spacing[4]}`,
        }}
      >
        <header
          style={{
            marginBottom: tokens.spacing[8],
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: tokens.spacing[3],
            flexWrap: 'wrap',
          }}
        >
          <div>
            <Text as="h1" size="2xl" weight="bold" style={{ marginBottom: tokens.spacing[1] }}>
              {t('statusSystemStatus')}
            </Text>
            <Text as="p" size="sm" color="secondary">
              {loading && !health
                ? t('checking')
                : error
                  ? error
                  : t('statusLastChecked').replace(
                      '{ago}',
                      health ? formatTimeAgo(health.timestamp, language) : '—'
                    )}
            </Text>
          </div>
          <Button variant="secondary" size="sm" onClick={fetchData} disabled={loading}>
            {t('refresh')}
          </Button>
        </header>

        {hardError && (
          <ErrorState
            title={t('statusUnableToLoad')}
            description={error || t('statusServiceUnavailable')}
            retry={fetchData}
          />
        )}

        {!hardError && (
          <>
            {/* Overall availability + status */}
            {health && (
              <div
                className="card-hover"
                style={{
                  ...cardStyle,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: tokens.spacing[4],
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center' }}>
                  <StatusIcon level={overallLevel} size={18} t={t} />
                  <span
                    style={{
                      fontSize: tokens.typography.fontSize.lg,
                      fontWeight: tokens.typography.fontWeight.semibold,
                    }}
                  >
                    {overallLevel === 'operational'
                      ? t('statusAllOperational')
                      : overallLevel === 'degraded'
                        ? t('statusDegraded')
                        : t('statusDisruption')}
                  </span>
                </div>
                {monitoredCount > 0 && (
                  <Text as="p" size="sm" color="tertiary" style={{ textAlign: 'right' }}>
                    {t('statusComponentsOperational')
                      .replace('{n}', String(operationalCount))
                      .replace('{m}', String(monitoredCount))}
                  </Text>
                )}
              </div>
            )}

            {/* Active incidents / recent status */}
            {health && (
              <div className="card-hover" style={cardStyle}>
                <h2 style={sectionHeadingStyle}>{t('statusActiveIncidents')}</h2>
                {incidents.length === 0 ? (
                  <EmptyState
                    variant="compact"
                    icon={
                      <svg
                        width="26"
                        height="26"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke={tokens.colors.accent.success}
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <circle cx="12" cy="12" r="9" />
                        <path d="M8.5 12.5l2.5 2.5 4.5-5" />
                      </svg>
                    }
                    title={t('statusNoIncidents')}
                    description={t('statusNoIncidentsDesc')}
                  />
                ) : (
                  incidents.map((item) => (
                    <div key={item.key} style={rowStyle}>
                      <div style={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
                        <StatusIcon level={item.level} t={t} />
                        <span>{item.name}</span>
                      </div>
                      <span
                        style={{
                          fontSize: tokens.typography.fontSize.xs,
                          color: LEVEL_COLOR[item.level],
                          textAlign: 'right',
                        }}
                      >
                        {item.message}
                      </span>
                    </div>
                  ))
                )}
              </div>
            )}

            {/* Service checks */}
            {health && (
              <div className="card-hover" style={cardStyle}>
                <h2 style={sectionHeadingStyle}>{t('statusServices')}</h2>
                {Object.entries(health.checks)
                  .filter(
                    ([name, check]) => check.status !== 'skip' && PUBLIC_COMPONENT_LABEL_KEY[name]
                  )
                  .map(([name, check]) => {
                    const level = levelFor(check.status)
                    return (
                      <div key={name} style={rowStyle}>
                        <div style={{ display: 'flex', alignItems: 'center' }}>
                          <StatusIcon level={level} t={t} />
                          <span>{t(PUBLIC_COMPONENT_LABEL_KEY[name])}</span>
                        </div>
                        <span
                          style={{
                            fontSize: tokens.typography.fontSize.xs,
                            color:
                              level === 'operational'
                                ? tokens.colors.text.tertiary
                                : LEVEL_COLOR[level],
                            textAlign: 'right',
                          }}
                        >
                          {t(LEVEL_LABEL_KEY[level])}
                        </span>
                      </div>
                    )
                  })}
                <Text
                  as="p"
                  size="xs"
                  color="tertiary"
                  style={{ marginTop: tokens.spacing[3], lineHeight: 1.6 }}
                >
                  {t('statusCoreApiNote')}
                </Text>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    marginTop: tokens.spacing[3],
                    fontSize: tokens.typography.fontSize.xs,
                    color: tokens.colors.text.tertiary,
                  }}
                >
                  <span>{t('statusVersion')}</span>
                  <span style={{ fontFamily: tokens.typography.fontFamily.mono.join(', ') }}>
                    v{health.version}
                  </span>
                </div>
              </div>
            )}

            {/* Ranking freshness and publication evidence. The structured
                details come from the same registry authority as /api/health;
                missing details stay explicitly unknown instead of becoming 0. */}
            {health && (
              <div className="card-hover" style={cardStyle}>
                <h2 style={sectionHeadingStyle}>{t('statusDataFreshness')}</h2>
                {freshnessDetails ? (
                  <>
                    <div style={rowStyle}>
                      <div style={{ display: 'flex', alignItems: 'center' }}>
                        <StatusIcon
                          level={
                            freshnessDetails.coverage.expectedSourceBoards > 0 &&
                            freshnessDetails.coverage.visibleSourceBoards ===
                              freshnessDetails.coverage.expectedSourceBoards
                              ? 'operational'
                              : 'degraded'
                          }
                          t={t}
                        />
                        <span>{t('statusSourceBoardCoverage')}</span>
                      </div>
                      <span
                        style={{
                          fontSize: tokens.typography.fontSize.xs,
                          color: tokens.colors.text.tertiary,
                          textAlign: 'right',
                        }}
                      >
                        {freshnessDetails.coverage.expectedSourceBoards <= 0
                          ? t('unknown')
                          : freshnessDetails.coverage.visibleSourceBoards >=
                              freshnessDetails.coverage.expectedSourceBoards
                            ? t('statusBoardsAllVisible')
                            : t('statusBoardsMissing').replace(
                                '{count}',
                                String(
                                  freshnessDetails.coverage.expectedSourceBoards -
                                    freshnessDetails.coverage.visibleSourceBoards
                                )
                              )}
                      </span>
                    </div>

                    <div style={rowStyle}>
                      <div style={{ display: 'flex', alignItems: 'center' }}>
                        <StatusIcon
                          level={
                            sourceCounts.active > 0 && sourceCounts.fresh === sourceCounts.active
                              ? 'operational'
                              : 'degraded'
                          }
                          t={t}
                        />
                        <span>{t('statusRankingSourceFreshness')}</span>
                      </div>
                      <span
                        style={{
                          fontSize: tokens.typography.fontSize.xs,
                          color: tokens.colors.text.tertiary,
                          textAlign: 'right',
                        }}
                      >
                        {t('statusSourcesFresh')
                          .replace('{fresh}', String(sourceCounts.fresh))
                          .replace('{total}', String(sourceCounts.active))}
                        {sourceCounts.paused > 0 &&
                          ` · ${t('statusSourcesPaused').replace('{count}', String(sourceCounts.paused))}`}
                      </span>
                    </div>

                    <div style={rowStyle}>
                      <div style={{ display: 'flex', alignItems: 'center' }}>
                        <StatusIcon
                          level={
                            freshnessDetails.latestSuccessfulPublicationAt
                              ? 'operational'
                              : 'degraded'
                          }
                          t={t}
                        />
                        <span>{t('statusLatestPublication')}</span>
                      </div>
                      <span
                        style={{
                          fontSize: tokens.typography.fontSize.xs,
                          color: tokens.colors.text.tertiary,
                          textAlign: 'right',
                        }}
                      >
                        {freshnessDetails.latestSuccessfulPublicationAt
                          ? formatTimeAgo(freshnessDetails.latestSuccessfulPublicationAt, language)
                          : t('unknown')}
                      </span>
                    </div>

                    {freshnessDetails.sources
                      .slice()
                      .sort(
                        (a, b) =>
                          a.displayName.localeCompare(b.displayName) ||
                          a.platform.localeCompare(b.platform)
                      )
                      .map((source) => {
                        const paused = source.status === 'quarantined'
                        const level = levelForSource(source.status)
                        return (
                          <div key={source.platform} style={rowStyle}>
                            <div style={{ display: 'flex', alignItems: 'center' }}>
                              <StatusIcon level={level} t={t} />
                              <span>
                                {sourceBoardLabel(source.platform, source.displayName, t)}
                              </span>
                            </div>
                            <span
                              style={{
                                fontSize: tokens.typography.fontSize.xs,
                                color:
                                  level === 'operational'
                                    ? tokens.colors.text.tertiary
                                    : LEVEL_COLOR[level],
                                textAlign: 'right',
                              }}
                            >
                              {paused
                                ? t('statusSourcePaused')
                                : source.lastUpdate
                                  ? formatTimeAgo(source.lastUpdate, language)
                                  : t('unknown')}
                            </span>
                          </div>
                        )
                      })}
                  </>
                ) : (
                  <div style={rowStyle}>
                    <div style={{ display: 'flex', alignItems: 'center' }}>
                      <StatusIcon
                        level={health.checks.freshness?.status === 'fail' ? 'down' : 'degraded'}
                        t={t}
                      />
                      <span>{t('statusRankingAuthority')}</span>
                    </div>
                    <span
                      style={{
                        fontSize: tokens.typography.fontSize.xs,
                        color: tokens.colors.accent.warning,
                        fontFamily: tokens.typography.fontFamily.mono.join(', '),
                        textAlign: 'right',
                      }}
                    >
                      {t('statusAuthorityUnavailable')}
                    </span>
                  </div>
                )}
              </div>
            )}

            <div className="card-hover" style={cardStyle}>
              <h2 style={sectionHeadingStyle}>{t('statusKnownLimitations')}</h2>
              <ul
                style={{
                  margin: 0,
                  paddingLeft: tokens.spacing[5],
                  color: tokens.colors.text.secondary,
                  fontSize: tokens.typography.fontSize.sm,
                  lineHeight: 1.7,
                }}
              >
                <li>
                  {t('statusLimitationCadence')
                    .replace('{leaderboard}', `${PRODUCT_FACTS.leaderboardRefreshHours}h`)
                    .replace(
                      '{sources}',
                      `${PRODUCT_FACTS.sourceRefreshHours.min}-${PRODUCT_FACTS.sourceRefreshHours.max}h`
                    )}
                </li>
                <li>{t('statusLimitationCoverage')}</li>
                <li>{t('statusLimitationAvailability')}</li>
              </ul>
            </div>
          </>
        )}

        <p
          style={{
            textAlign: 'center' as const,
            fontSize: tokens.typography.fontSize.xs,
            color: tokens.colors.text.tertiary,
            marginTop: tokens.spacing[8],
          }}
        >
          {t('statusAutoRefresh')}
        </p>
      </div>
    </div>
  )
}
