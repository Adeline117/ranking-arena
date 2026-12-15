'use client'

import { useState, useEffect, useCallback } from 'react'
import { useAdminAuth } from '../../hooks/useAdminAuth'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { tokens } from '@/lib/design-tokens'
import { useTabsA11y } from '@/lib/hooks/useTabsA11y'

// ============================================
// Types
// ============================================

interface PlatformHealth {
  platform: string
  displayName: string
  lastUpdate: string | null
  ageHours: number | null
  currentCount: number
  countRatio: number | null
  status: 'healthy' | 'warning' | 'critical'
}

interface PipelineData {
  status: string
  timestamp: string
  summary: {
    platformHealthy: number
    platformWarning: number
    platformCritical: number
    totalPlatforms: number
  }
  platformHealth: PlatformHealth[]
}

// D-06 (#1224): the job-stats, recent-failures, and enrichment tabs read
// pipeline_logs / a deleted enrichment API. pipeline_logs has no V1 writer, so
// those tabs showed numbers frozen when cron stopped. This page now shows only
// the worker-written registry freshness that /api/health/pipeline serves.
type TabId = 'overview' | 'freshness'

// ============================================
// Helpers
// ============================================

function statusColor(status: string): string {
  switch (status) {
    case 'healthy':
      return 'var(--color-accent-success)'
    case 'warning':
      return 'var(--color-accent-warning)'
    case 'critical':
    case 'degraded':
      return 'var(--color-accent-error)'
    default:
      return 'var(--color-text-tertiary)'
  }
}

function statusBg(status: string): string {
  switch (status) {
    case 'healthy':
      return 'rgba(34, 197, 94, 0.08)'
    case 'warning':
      return 'rgba(250, 204, 21, 0.08)'
    case 'critical':
    case 'degraded':
      return 'rgba(239, 68, 68, 0.08)'
    default:
      return 'transparent'
  }
}

function formatAge(hours: number | null): string {
  if (hours == null) return 'N/A'
  if (hours < 1) return `${Math.round(hours * 60)}m ago`
  if (hours < 24) return `${hours.toFixed(1)}h ago`
  return `${Math.round(hours / 24)}d ago`
}

function formatTime(iso: string | null): string {
  if (!iso) return 'N/A'
  return new Date(iso).toLocaleString()
}

// ============================================
// Styles
// ============================================

const sty = {
  container: {
    minHeight: '100vh',
    background: 'var(--color-bg-primary)',
    color: 'var(--color-text-primary)',
  } as React.CSSProperties,
  inner: {
    padding: '24px',
    maxWidth: '1400px',
    margin: '0 auto',
  } as React.CSSProperties,
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '24px',
  } as React.CSSProperties,
  title: {
    fontSize: '22px',
    fontWeight: 700,
  } as React.CSSProperties,
  subtitle: {
    fontSize: '13px',
    color: 'var(--color-text-tertiary)',
    marginTop: '4px',
  } as React.CSSProperties,
  summaryGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
    gap: '12px',
    marginBottom: '24px',
  } as React.CSSProperties,
  card: (borderColor: string) => ({
    backgroundColor: 'var(--color-bg-secondary)',
    border: `1px solid ${borderColor}`,
    borderRadius: tokens.radius.lg,
    padding: '16px',
    textAlign: 'center' as const,
  }),
  cardValue: {
    fontSize: '28px',
    fontWeight: 700,
  } as React.CSSProperties,
  cardLabel: {
    fontSize: '11px',
    color: 'var(--color-text-tertiary)',
    marginTop: '4px',
    textTransform: 'uppercase' as const,
    letterSpacing: '0.5px',
  } as React.CSSProperties,
  tabs: {
    display: 'flex',
    gap: '4px',
    marginBottom: '20px',
    borderBottom: '1px solid var(--color-border-primary)',
    paddingBottom: '0',
  } as React.CSSProperties,
  tab: (active: boolean) =>
    ({
      padding: '10px 18px',
      fontSize: '13px',
      fontWeight: active ? 600 : 400,
      color: active ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)',
      backgroundColor: 'transparent',
      border: 'none',
      borderBottom: active ? '2px solid var(--color-accent-primary)' : '2px solid transparent',
      cursor: 'pointer',
      marginBottom: '-1px',
    }) as React.CSSProperties,
  table: {
    width: '100%',
    borderCollapse: 'collapse' as const,
    backgroundColor: 'var(--color-bg-secondary)',
    borderRadius: tokens.radius.lg,
    overflow: 'hidden',
  } as React.CSSProperties,
  th: {
    padding: '10px 14px',
    textAlign: 'left' as const,
    fontSize: '11px',
    fontWeight: 600,
    color: 'var(--color-text-tertiary)',
    textTransform: 'uppercase' as const,
    letterSpacing: '0.5px',
    borderBottom: '1px solid var(--color-border-primary)',
  } as React.CSSProperties,
  td: {
    padding: '8px 14px',
    fontSize: '13px',
    borderBottom: '1px solid var(--color-border-primary)',
  } as React.CSSProperties,
  dot: (status: string) => ({
    width: '8px',
    height: '8px',
    borderRadius: '50%',
    backgroundColor: statusColor(status),
    display: 'inline-block',
    marginRight: '6px',
  }),
  badge: (color: string) => ({
    display: 'inline-block',
    padding: '2px 8px',
    borderRadius: '10px',
    fontSize: '11px',
    fontWeight: 600,
    backgroundColor: color,
    color: tokens.colors.white,
  }),
  barContainer: {
    width: '100%',
    height: '6px',
    borderRadius: '3px',
    backgroundColor: 'var(--color-bg-tertiary)',
    overflow: 'hidden' as const,
    position: 'relative' as const,
  } as React.CSSProperties,
  barFill: (pct: number, color: string) => ({
    width: `${Math.min(100, pct)}%`,
    height: '100%',
    borderRadius: '3px',
    backgroundColor: color,
    transition: 'width 0.3s',
  }),
  btn: {
    padding: '8px 16px',
    borderRadius: '8px',
    border: '1px solid var(--color-border-secondary)',
    backgroundColor: 'transparent',
    color: 'var(--color-text-secondary)',
    cursor: 'pointer',
    fontSize: '13px',
  } as React.CSSProperties,
  autoLabel: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    fontSize: '12px',
    color: 'var(--color-text-tertiary)',
    cursor: 'pointer',
  } as React.CSSProperties,
  loading: {
    textAlign: 'center' as const,
    padding: '48px',
    color: 'var(--color-text-tertiary)',
  } as React.CSSProperties,
  errorBox: {
    padding: '12px 16px',
    backgroundColor: 'rgba(239, 68, 68, 0.08)',
    border: '1px solid rgba(239, 68, 68, 0.2)',
    borderRadius: tokens.radius.lg,
    marginBottom: '16px',
    fontSize: '13px',
    color: 'var(--color-accent-error)',
  } as React.CSSProperties,
}

// ============================================
// Component
// ============================================

export default function PipelineMonitoringDashboard() {
  const { t } = useLanguage()
  const { email, accessToken, isAdmin, authChecking } = useAdminAuth()
  const [pipelineData, setPipelineData] = useState<PipelineData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<TabId>('overview')
  // B2 tabs a11y: both sections render into the single content region.
  const tabsA11y = useTabsA11y({
    tabs: ['overview', 'freshness'] as const,
    active: activeTab,
    onChange: setActiveTab,
    idPrefix: 'pipeline',
    sharedPanelId: 'pipeline-panel',
  })
  const [autoRefresh, setAutoRefresh] = useState(true)

  const fetchData = useCallback(async () => {
    if (!accessToken) return
    try {
      setLoading(true)

      const pipelineRes = await fetch('/api/health/pipeline', {
        headers: { Authorization: `Bearer ${accessToken}` },
      })

      if (!pipelineRes.ok) throw new Error(`Pipeline API: ${pipelineRes.status}`)

      const pData = await pipelineRes.json()
      setPipelineData(pData)

      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [accessToken])

  useEffect(() => {
    if (isAdmin && accessToken) fetchData()
  }, [isAdmin, accessToken, fetchData])

  // Auto-refresh every 60s
  useEffect(() => {
    if (!autoRefresh || !isAdmin) return
    const interval = setInterval(fetchData, 60_000)
    return () => clearInterval(interval)
  }, [autoRefresh, isAdmin, fetchData])

  if (authChecking) {
    return <div style={sty.loading}>{t('verifyingPermission')}</div>
  }

  if (!isAdmin) {
    return (
      <div style={sty.container}>
        <div style={{ padding: 40, textAlign: 'center' }}>
          <h1>{t('noPermissionAccess')}</h1>
          <p style={{ color: 'var(--color-text-secondary)' }}>{t('adminPrivilegesRequired')}</p>
        </div>
      </div>
    )
  }

  if (loading && !pipelineData) {
    return (
      <div style={sty.container}>
        <div style={sty.loading}>{t('loadingPipelineMonitoring')}</div>
      </div>
    )
  }

  const d = pipelineData

  return (
    <div style={sty.container}>
      <div style={sty.inner}>
        {/* Header */}
        <div style={sty.header}>
          <div>
            <h1 style={sty.title}>{t('pipelineHealthMonitor')}</h1>
            <div style={sty.subtitle}>
              {d
                ? t('pipelineStatusUpdated')
                    .replace('{status}', d.status.toUpperCase())
                    .replace('{time}', new Date(d.timestamp).toLocaleTimeString())
                : t('loading')}
            </div>
          </div>
          <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
            <label style={sty.autoLabel}>
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(e) => setAutoRefresh(e.target.checked)}
              />
              {t('autoRefreshInterval').replace('{n}', '60')}
            </label>
            <button style={sty.btn} onClick={fetchData}>
              {loading ? t('refreshing') : t('refresh')}
            </button>
          </div>
        </div>

        {error && <div style={sty.errorBox}>{error}</div>}

        {/* Summary Cards */}
        {d && (
          <div style={sty.summaryGrid}>
            <div style={sty.card('var(--color-accent-success)')}>
              <div style={{ ...sty.cardValue, color: 'var(--color-accent-success)' }}>
                {d.summary.platformHealthy}
              </div>
              <div style={sty.cardLabel}>{t('statusHealthyLower')}</div>
            </div>
            <div style={sty.card('var(--color-accent-warning)')}>
              <div
                style={{
                  ...sty.cardValue,
                  color:
                    d.summary.platformWarning > 0
                      ? 'var(--color-accent-warning)'
                      : 'var(--color-text-primary)',
                }}
              >
                {d.summary.platformWarning}
              </div>
              <div style={sty.cardLabel}>{t('statusWarningLower')}</div>
            </div>
            <div style={sty.card('var(--color-accent-error)')}>
              <div
                style={{
                  ...sty.cardValue,
                  color:
                    d.summary.platformCritical > 0
                      ? 'var(--color-accent-error)'
                      : 'var(--color-text-primary)',
                }}
              >
                {d.summary.platformCritical}
              </div>
              <div style={sty.cardLabel}>{t('statusCriticalLower')}</div>
            </div>
            <div style={sty.card('var(--color-border-primary)')}>
              <div style={sty.cardValue}>{d.summary.totalPlatforms}</div>
              <div style={sty.cardLabel}>{t('platforms')}</div>
            </div>
          </div>
        )}

        {/* Tabs */}
        <div
          style={sty.tabs}
          {...tabsA11y.getTabListProps()}
          aria-label="Pipeline monitoring sections"
        >
          {(
            [
              ['overview', t('tabOverview')],
              ['freshness', t('tabDataFreshness')],
            ] as [TabId, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              {...tabsA11y.getTabProps(id)}
              style={sty.tab(activeTab === id)}
              onClick={() => setActiveTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Tab content */}
        <div {...tabsA11y.getSharedPanelProps()}>
          {activeTab === 'overview' && d && <OverviewTab data={d} />}
          {activeTab === 'freshness' && d && <FreshnessTab platforms={d.platformHealth} />}
        </div>
      </div>
    </div>
  )
}

// ============================================
// Tab: Overview
// ============================================

function OverviewTab({ data }: { data: PipelineData }) {
  const { t } = useLanguage()
  const healthyPct =
    data.summary.totalPlatforms > 0
      ? Math.round((data.summary.platformHealthy / data.summary.totalPlatforms) * 100)
      : 0

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {/* Platform health breakdown */}
      <div
        style={{
          backgroundColor: 'var(--color-bg-secondary)',
          borderRadius: tokens.radius.lg,
          padding: '20px',
          border: '1px solid var(--color-border-primary)',
        }}
      >
        <div style={{ fontSize: '15px', fontWeight: 600, marginBottom: '16px' }}>
          {t('platformHealth')}
        </div>
        <div style={{ display: 'flex', gap: '24px', flexWrap: 'wrap' }}>
          <div>
            <span
              style={{ fontSize: '24px', fontWeight: 700, color: 'var(--color-accent-success)' }}
            >
              {data.summary.platformHealthy}
            </span>
            <span
              style={{ color: 'var(--color-text-tertiary)', marginLeft: '6px', fontSize: '13px' }}
            >
              {t('statusHealthyLower')}
            </span>
          </div>
          <div>
            <span
              style={{ fontSize: '24px', fontWeight: 700, color: 'var(--color-accent-warning)' }}
            >
              {data.summary.platformWarning}
            </span>
            <span
              style={{ color: 'var(--color-text-tertiary)', marginLeft: '6px', fontSize: '13px' }}
            >
              {t('statusWarningLower')}
            </span>
          </div>
          <div>
            <span style={{ fontSize: '24px', fontWeight: 700, color: 'var(--color-accent-error)' }}>
              {data.summary.platformCritical}
            </span>
            <span
              style={{ color: 'var(--color-text-tertiary)', marginLeft: '6px', fontSize: '13px' }}
            >
              {t('statusCriticalLower')}
            </span>
          </div>
        </div>
        <div style={{ marginTop: '12px' }}>
          <div style={sty.barContainer}>
            <div style={sty.barFill(healthyPct, 'var(--color-accent-success)')} />
          </div>
          <div style={{ fontSize: '11px', color: 'var(--color-text-tertiary)', marginTop: '4px' }}>
            {t('pctPlatformsHealthy').replace('{n}', String(healthyPct))}
          </div>
        </div>
      </div>
    </div>
  )
}

// ============================================
// Tab: Data Freshness
// ============================================

function FreshnessTab({ platforms }: { platforms: PlatformHealth[] }) {
  const { t } = useLanguage()
  const [filter, setFilter] = useState<'all' | 'warning' | 'critical'>('all')

  const filtered = platforms.filter((p) => {
    if (filter === 'all') return true
    if (filter === 'warning') return p.status === 'warning' || p.status === 'critical'
    return p.status === 'critical'
  })

  return (
    <div>
      <div style={{ display: 'flex', gap: '8px', marginBottom: '16px' }}>
        {(['all', 'warning', 'critical'] as const).map((f) => (
          <button
            key={f}
            aria-pressed={filter === f}
            onClick={() => setFilter(f)}
            style={{
              padding: '6px 14px',
              borderRadius: '6px',
              border: 'none',
              backgroundColor: filter === f ? 'var(--color-bg-tertiary)' : 'transparent',
              color: filter === f ? 'var(--color-text-primary)' : 'var(--color-text-tertiary)',
              cursor: 'pointer',
              fontSize: '13px',
              fontWeight: filter === f ? 600 : 400,
            }}
          >
            {f === 'all'
              ? t('filterAll').replace('{n}', String(platforms.length))
              : f === 'warning'
                ? t('filterWarningPlus').replace(
                    '{n}',
                    String(platforms.filter((p) => p.status !== 'healthy').length)
                  )
                : t('filterCritical').replace(
                    '{n}',
                    String(platforms.filter((p) => p.status === 'critical').length)
                  )}
          </button>
        ))}
      </div>

      <div
        style={{
          borderRadius: tokens.radius.lg,
          overflow: 'hidden',
          border: '1px solid var(--color-border-primary)',
        }}
      >
        <table style={sty.table}>
          <thead>
            <tr>
              <th scope="col" style={sty.th}>
                {t('colPlatform')}
              </th>
              <th scope="col" style={sty.th}>
                {t('colStatus')}
              </th>
              <th scope="col" style={sty.th}>
                {t('colLastUpdate')}
              </th>
              <th scope="col" style={sty.th}>
                {t('colAge')}
              </th>
              <th scope="col" style={sty.th}>
                {t('colRecentCount')}
              </th>
              <th scope="col" style={sty.th}>
                {t('colRatio')}
              </th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((p) => (
              <tr key={p.platform} style={{ backgroundColor: statusBg(p.status) }}>
                <td style={sty.td}>
                  <span style={sty.dot(p.status)} aria-hidden="true" />
                  <span style={{ fontWeight: 600 }}>{p.displayName}</span>
                  <span
                    style={{
                      color: 'var(--color-text-tertiary)',
                      fontSize: '11px',
                      marginLeft: '6px',
                    }}
                  >
                    {p.platform}
                  </span>
                </td>
                <td style={sty.td}>
                  <span style={sty.badge(statusColor(p.status))}>{p.status.toUpperCase()}</span>
                </td>
                <td style={sty.td}>
                  <span style={{ fontSize: '12px' }}>{formatTime(p.lastUpdate)}</span>
                </td>
                <td style={sty.td}>
                  <span
                    style={{
                      color:
                        p.ageHours != null && p.ageHours > 6
                          ? 'var(--color-accent-warning)'
                          : 'var(--color-text-primary)',
                    }}
                  >
                    {formatAge(p.ageHours)}
                  </span>
                </td>
                <td style={sty.td}>{p.currentCount}</td>
                <td style={sty.td}>
                  <span
                    style={{
                      color:
                        p.countRatio != null && p.countRatio < 0.5
                          ? 'var(--color-accent-warning)'
                          : 'var(--color-text-primary)',
                      fontWeight: 500,
                    }}
                  >
                    {p.countRatio != null ? `${(p.countRatio * 100).toFixed(0)}%` : 'N/A'}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
