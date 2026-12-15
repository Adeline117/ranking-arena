'use client'

import { useSearchParams } from 'next/navigation'
import { tokens } from '@/lib/design-tokens'
import type { LeaderboardTimeRange } from '@/lib/data/visible-leaderboard-sources'
import { useVisibleLeaderboardSources } from '@/lib/hooks/useVisibleLeaderboardSources'
import { trackEvent } from '@/lib/analytics/track'
import { useLanguage } from '../Providers/LanguageProvider'
import ExchangeLogo from '../ui/ExchangeLogo'
import {
  orderedVisiblePartners,
  partnerLabelWithCount,
  sourceProductLabel,
} from './exchange-partners'

const TIME_RANGES: readonly LeaderboardTimeRange[] = ['7D', '30D', '90D']

export default function ExchangePartners() {
  const searchParams = useSearchParams()
  const { t } = useLanguage()
  const rawTimeRange = searchParams.get('range')?.toUpperCase()
  const timeRange = TIME_RANGES.includes(rawTimeRange as LeaderboardTimeRange)
    ? (rawTimeRange as LeaderboardTimeRange)
    : '90D'

  const { data, isLoading, error, refetch } = useVisibleLeaderboardSources(timeRange)

  const exchanges = orderedVisiblePartners(data ?? [])
  const doubledExchanges = [...exchanges, ...exchanges]
  const animationSeconds = Math.max(35, exchanges.length * 3)

  const productLabel = (source: Parameters<typeof sourceProductLabel>[0]) =>
    sourceProductLabel(source, t)

  // #847: with no source to list the strip is not rendered — a lone "No data"
  // line between the hero and the rankings read as "the rankings are empty".
  if (!isLoading && !error && exchanges.length === 0) return null

  return (
    <div
      style={{
        overflow: 'hidden',
        padding: '10px 0',
        borderBottom: `1px solid var(--color-border-primary)`,
        position: 'relative',
        contain: 'layout style paint', // Prevent internal animation from causing external CLS
        height: 47, // Fixed height prevents CLS when component lazy-loads
      }}
    >
      {/* Fade edges */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          bottom: 0,
          width: 40,
          background: `linear-gradient(to right, var(--color-bg-primary), transparent)`,
          zIndex: 1,
          pointerEvents: 'none',
        }}
      />
      <div
        style={{
          position: 'absolute',
          right: 0,
          top: 0,
          bottom: 0,
          width: 40,
          background: `linear-gradient(to left, var(--color-bg-primary), transparent)`,
          zIndex: 1,
          pointerEvents: 'none',
        }}
      />

      <div
        className="exchange-scroll-track"
        aria-busy={isLoading}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 20,
          animation:
            exchanges.length > 0 ? `exchange-scroll ${animationSeconds}s linear infinite` : 'none',
          width: 'max-content',
          // A static state (empty / failed) would otherwise sit at the left
          // edge under the 40px fade and lose its first characters.
          marginInline: exchanges.length > 0 ? undefined : 'auto',
          willChange: 'transform', // Promote to compositor layer — prevents layout recalc during animation
        }}
      >
        {error ? (
          <button
            type="button"
            className="exchange-item"
            onClick={() => void refetch()}
            style={{
              border: 0,
              background: 'transparent',
              color: 'var(--color-text-secondary)',
              cursor: 'pointer',
              padding: '4px 10px',
            }}
          >
            {t('loadFailed')}
          </button>
        ) : isLoading ? (
          Array.from({ length: 8 }, (_, index) => (
            <span
              key={index}
              className="skeleton"
              aria-hidden="true"
              style={{ width: 96, height: 26, borderRadius: tokens.radius.md }}
            />
          ))
        ) : (
          doubledExchanges.map((ex, i) => {
            const duplicate = i >= exchanges.length
            const label = `${ex.exchangeName} · ${productLabel(ex)}`
            const labelWithCount = partnerLabelWithCount(label, ex, t('traders'))
            const content = (
              <>
                <ExchangeLogo exchange={ex.exchangeSlug} size={18} />
                {label}
              </>
            )
            const sharedStyle: React.CSSProperties = {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: tokens.typography.fontSize.sm,
              fontWeight: tokens.typography.fontWeight.semibold,
              color: 'var(--color-text-secondary)',
              whiteSpace: 'nowrap',
              flexShrink: 0,
              textDecoration: 'none',
              padding: '4px 10px',
              borderRadius: tokens.radius.md,
              // Only transition compositable properties — avoid 'all' which triggers uncomposited animations
              transition: `background-color ${tokens.transition.base}, color ${tokens.transition.base}`,
            }
            return (
              <a
                key={`${ex.registrySlug}-${i}`}
                href={`/?range=${timeRange}&exchange=${encodeURIComponent(ex.filterSource)}`}
                aria-label={labelWithCount}
                aria-hidden={duplicate || undefined}
                tabIndex={duplicate ? -1 : undefined}
                title={labelWithCount}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
                  e.preventDefault()
                  trackEvent('ranking_filter', {
                    kind: 'source_marquee',
                    value: ex.filterSource,
                    registry_slug: ex.registrySlug,
                    time_range: timeRange,
                  })
                  // Scroll to ranking table and trigger exchange filter
                  const event = new CustomEvent('arena:filter-exchange', {
                    // The receiver owns the request and only commits this URL
                    // cohort after it has matching rows. Writing here first
                    // would leave an exchange URL pointing at old all-board
                    // rows when the request fails.
                    detail: { exchange: ex.filterSource, timeRange },
                  })
                  window.dispatchEvent(event)
                  document
                    .querySelector('.home-ranking-section')
                    ?.scrollIntoView({ behavior: 'smooth' })
                }}
                className="exchange-item"
                style={{ ...sharedStyle, cursor: 'pointer' }}
              >
                {content}
              </a>
            )
          })
        )}
      </div>

      <style>{`
        @keyframes exchange-scroll {
          0% { transform: translateX(0); }
          100% { transform: translateX(-50%); }
        }
        @media (prefers-reduced-motion: reduce) {
          .exchange-scroll-track { animation: none !important; transform: none !important; }
        }
        .exchange-scroll-track:hover,
        .exchange-scroll-track:focus-within {
          animation-play-state: paused !important;
        }
        .exchange-item:hover {
          background: var(--color-bg-hover) !important;
          color: var(--color-text-primary) !important;
        }
        .exchange-item:focus-visible {
          outline: 2px solid var(--color-accent-primary);
          outline-offset: 2px;
        }
      `}</style>
    </div>
  )
}
