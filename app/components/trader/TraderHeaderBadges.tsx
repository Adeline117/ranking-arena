'use client'

/**
 * TraderHeaderBadges
 *
 * Extracted from TraderHeader.tsx (2026-04-09) to cut the god component down
 * from 731 lines. This file owns the inline badge row that sits next to the
 * trader name: verified / exchange / arena-score / confidence / rank
 * percentile / trading style / bot / data-source / web3 / rank-trend sparkline
 * / linked-exchange cluster.
 *
 * Pure presentation — zero state. All behavior is prop-driven.
 */

import { formatScoreWhole } from '@/lib/utils/format'
import dynamic from 'next/dynamic'
import { tokens } from '@/lib/design-tokens'
import { Box, Text } from '../base'
import { knownExchangeName } from '@/app/components/trader/exchange-display-name'
import ExchangeLogo from '../ui/ExchangeLogo'
import { Badge, getSourceCategory } from './TraderHeaderHelpers'
import { getScoreColor } from '@/lib/utils/score-colors'
import { isValidScore } from './performance/ScoreBar'
import { RANK_HISTORY_PUBLICATION_AVAILABLE } from './rank-history-publication'

const Web3VerifiedBadge = dynamic(
  () => import('./Web3VerifiedBadge').then((m) => ({ default: m.Web3VerifiedBadge })),
  { ssr: false }
)
const VerifiedBadge = dynamic(() => import('./VerifiedBadge'), { ssr: false })
const RankTrendSparkline = dynamic(() => import('./RankTrendSparkline'), { ssr: false })
const CrossExchangePercentileBadge = dynamic(() => import('./CrossExchangePercentileBadge'), {
  ssr: false,
})

export interface TraderHeaderBadgesProps {
  source?: string
  isRegistered?: boolean
  isVerifiedTrader?: boolean
  isBot?: boolean
  arenaScore?: number | null
  /**
   * #847: the page shows the score in its headline metric cards, so the name
   * row does not repeat the number (the confidence warning stays).
   */
  hideScoreValue?: boolean
  /** Ranked but no trading in the period on screen: say so, show no score. */
  idleWindow?: boolean
  scoreConfidence?: string | null
  tradesCount?: number | null
  rank?: number | null
  /** Rank board of `rank` (#728); null/absent = publication not split. */
  rankBoard?: string | null
  /** Board window of `rank`; undefined = 90D. */
  headlineWindow?: string
  tradingStyle?: string | null
  isAuthorized?: boolean
  dataSource?: 'authorized' | 'public_api' | 'enrichment' | 'historical' | null
  authorizedSince?: string | null
  platform?: string
  traderKey?: string
  linkedPlatforms?: string[]
  t: (key: string) => string
}

// Text-only category chips (no emoji-as-icon — that reads as templated/unfinished
// on the trader-detail header, the first thing a visitor evaluating a trader sees;
// the label already names the style). Colors are mid-saturation and legible in
// both themes; they intentionally sit outside the token scale as category hues.
const TRADING_STYLE_CONFIG: Record<string, { label: string; color: string }> = {
  day_trader: { label: 'Day Trader', color: '#60a5fa' },
  swing_trader: { label: 'Swing Trader', color: '#34d399' },
  scalper: { label: 'Scalper', color: '#f472b6' },
  position_trader: { label: 'Position Trader', color: '#a78bfa' },
  high_frequency: { label: 'High Frequency', color: '#fb923c' },
}

export function TraderHeaderBadges({
  source,
  isRegistered,
  isVerifiedTrader = false,
  isBot = false,
  arenaScore,
  hideScoreValue = false,
  idleWindow = false,
  scoreConfidence,
  rank,
  rankBoard = null,
  headlineWindow,
  tradingStyle,
  isAuthorized = false,
  dataSource,
  authorizedSince,
  platform,
  traderKey,
  linkedPlatforms,
  t,
}: TraderHeaderBadgesProps): React.ReactElement {
  const tradingStyleCfg =
    tradingStyle && tradingStyle !== 'unknown' ? TRADING_STYLE_CONFIG[tradingStyle] : undefined
  const hasArenaScore = isValidScore(arenaScore, 100)
  const exchangeName = knownExchangeName(source)
  const confidenceState =
    scoreConfidence === 'full' ||
    scoreConfidence === 'partial' ||
    scoreConfidence === 'minimal' ||
    scoreConfidence === 'insufficient'
      ? scoreConfidence
      : 'unknown'
  const confidenceIsSevere =
    confidenceState === 'minimal' ||
    confidenceState === 'insufficient' ||
    confidenceState === 'unknown'
  const confidenceColor = confidenceIsSevere
    ? tokens.colors.accent.error
    : tokens.colors.accent.warning
  const confidenceTitle =
    confidenceState === 'minimal'
      ? t('confidenceMinimal')
      : confidenceState === 'partial'
        ? t('confidencePartial')
        : confidenceState === 'insufficient'
          ? t('confidenceInsufficient')
          : t('confidenceUnknown')
  const confidenceBadgeLabel =
    confidenceState === 'minimal'
      ? t('confidenceBadgeMinimal')
      : confidenceState === 'partial'
        ? t('confidenceBadgePartial')
        : confidenceState === 'insufficient'
          ? t('confidenceBadgeInsufficient')
          : t('confidenceBadgeUnknown')

  return (
    <>
      {/* Verified trader checkmark */}
      {isVerifiedTrader && <VerifiedBadge key="verified" size="md" variant="prominent" />}
      {!isVerifiedTrader && isRegistered && (
        <Box
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 20,
            height: 20,
            flexShrink: 0,
            background: `linear-gradient(135deg, ${tokens.colors.accent.success}, ${tokens.colors.accent.success})`,
            borderRadius: tokens.radius.full,
          }}
          title={t('verifiedUser')}
        >
          <svg
            width="10"
            height="10"
            viewBox="0 0 24 24"
            fill="none"
            stroke="white"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points="20 6 9 17 4 12" />
          </svg>
        </Box>
      )}

      {/* Exchange badge (#825: serving slugs resolve to their exchange) */}
      {exchangeName && (
        <Badge key="exchange" color={tokens.colors.accent.primary}>
          <Text
            size="xs"
            weight="bold"
            style={{
              color: tokens.colors.accent.primary,
              letterSpacing: '0.3px',
              whiteSpace: 'nowrap',
            }}
          >
            {exchangeName}
          </Text>
        </Badge>
      )}

      {/* Ranked, but no trading in this period: no score to show. */}
      {idleWindow && (
        <Badge color={tokens.colors.text.tertiary}>
          <Text
            data-testid="header-idle-window"
            size="xs"
            style={{
              fontSize: tokens.typography.fontSize.xs,
              color: tokens.colors.text.secondary,
              whiteSpace: 'nowrap',
            }}
          >
            {t('noTradingThisPeriod')}
          </Text>
        </Badge>
      )}

      {/* Arena score */}
      {!idleWindow && hasArenaScore && !hideScoreValue && (
        <Badge
          key="score"
          color={getScoreColor(arenaScore)}
          style={{ padding: '2px 8px', flexShrink: 0 }}
          title={`Arena Score: ${formatScoreWhole(arenaScore)}`}
        >
          <svg
            width="10"
            height="10"
            viewBox="0 0 24 24"
            fill="none"
            stroke={getScoreColor(arenaScore)}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ marginRight: 2 }}
          >
            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
          </svg>
          <Text
            size="xs"
            weight="black"
            style={{
              color: getScoreColor(arenaScore),
              fontVariantNumeric: 'tabular-nums',
              letterSpacing: '-0.02em',
            }}
          >
            {formatScoreWhole(arenaScore)}
          </Text>
        </Badge>
      )}

      {/* Low confidence warning */}
      {!idleWindow && hasArenaScore && confidenceState !== 'full' && (
        <Badge
          key="confidence"
          color={confidenceColor}
          style={{
            padding: '2px 8px',
            flexShrink: 0,
          }}
          title={confidenceTitle}
        >
          <svg
            width="10"
            height="10"
            viewBox="0 0 24 24"
            fill="none"
            stroke={confidenceColor}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ marginRight: 2 }}
          >
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
            <line x1="12" y1="9" x2="12" y2="13" />
            <line x1="12" y1="17" x2="12.01" y2="17" />
          </svg>
          <Text
            size="xs"
            weight="bold"
            style={{
              color: confidenceColor,
            }}
          >
            {confidenceBadgeLabel}
          </Text>
        </Badge>
      )}

      {/* Cross-exchange percentile — accurate "beats X% of all tracked traders"
          derived from the overall 90D rank / total tracked count (NOT the
          blended display score). The flagship moat framing. */}
      {/* Denominator is the 90D tracked count, so a 7D/30D rank must not use it. */}
      {/* A board rank (#728) is divided by its own board's count
          (get_hero_stats_by_rank_board), never by both boards' total. */}
      {rank != null && rank > 0 && (headlineWindow == null || headlineWindow === '90d') && (
        <CrossExchangePercentileBadge rank={rank} rankBoard={rankBoard} />
      )}

      {/* USDx board (#728): rank and score are within the USDx board, money is USDx. */}
      {rankBoard === 'usdx' && (
        <Badge key="rank-board" color={tokens.colors.text.secondary}>
          <Text size="xs" weight="semibold" style={{ color: tokens.colors.text.secondary }}>
            {t('rankBoardUsdx')}
          </Text>
        </Badge>
      )}

      {/* Trading Style Tag */}
      {tradingStyleCfg && (
        <Badge
          key="trading-style"
          color={tradingStyleCfg.color}
          style={{
            padding: '2px 8px',
            flexShrink: 0,
          }}
          title={tradingStyleCfg.label}
        >
          <Text
            size="xs"
            weight="bold"
            style={{ color: tradingStyleCfg.color, fontSize: 11, letterSpacing: '0.3px' }}
          >
            {tradingStyleCfg.label}
          </Text>
        </Badge>
      )}

      {/* Bot badge */}
      {isBot && (
        <Badge
          key="bot"
          color="var(--color-brand)"
          style={{ padding: '2px 8px', flexShrink: 0 }}
          title={t('botTooltip')}
        >
          <span style={{ fontSize: 11, marginRight: 2 }}>{'⚡'}</span>
          <Text size="xs" weight="bold" style={{ color: 'var(--color-brand)' }}>
            {t('botLabel')}
          </Text>
        </Badge>
      )}

      {/* Data Source Badge: Verified (blue) vs Public (gray) */}
      {(isAuthorized || dataSource === 'authorized') && (
        <Badge
          key="data-source"
          color={tokens.colors.accent.primary}
          style={{ padding: '2px 8px', flexShrink: 0 }}
          title={
            authorizedSince
              ? `${t('dataSourceVerifiedTooltip')} · ${t('verifiedSince')} ${new Date(authorizedSince).toLocaleDateString()}`
              : t('dataSourceVerifiedTooltip')
          }
        >
          <svg
            width="10"
            height="10"
            viewBox="0 0 24 24"
            fill="none"
            stroke={tokens.colors.accent.primary}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ marginRight: 2 }}
          >
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
          </svg>
          <Text
            size="xs"
            weight="bold"
            style={{ color: tokens.colors.accent.primary, letterSpacing: '0.3px' }}
          >
            {t('dataSourceVerified')}
          </Text>
        </Badge>
      )}
      {!isAuthorized && dataSource !== 'authorized' && dataSource && (
        <Badge
          key="data-source-public"
          color={tokens.colors.text.tertiary}
          style={{ padding: '2px 8px', flexShrink: 0 }}
          title={t('dataSourcePublicTooltip')}
        >
          <Text
            size="xs"
            weight="bold"
            style={{ color: tokens.colors.text.tertiary, letterSpacing: '0.3px' }}
          >
            {t('dataSourcePublic')}
          </Text>
        </Badge>
      )}

      {/* Web3 verified badge */}
      {getSourceCategory(source) === 'web3' && <Web3VerifiedBadge key="web3" size="sm" />}

      {/* Arena Score 30D trend sparkline */}
      {RANK_HISTORY_PUBLICATION_AVAILABLE && platform && traderKey && (
        <RankTrendSparkline platform={platform} traderKey={traderKey} width={100} height={28} />
      )}

      {/* Linked exchange badges for multi-account users */}
      {linkedPlatforms && linkedPlatforms.length >= 2 && (
        <Box
          key="linked-exchanges"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            marginLeft: 4,
            padding: '2px 6px',
            background: 'var(--color-accent-primary-08)',
            borderRadius: tokens.radius.full,
            border: '1px solid var(--color-accent-primary-15)',
          }}
          title={`${linkedPlatforms.length} linked accounts`}
        >
          {[...new Set(linkedPlatforms)].slice(0, 5).map((p) => (
            <Box
              key={p}
              style={{
                width: 14,
                height: 14,
                borderRadius: '50%',
                overflow: 'hidden',
                flexShrink: 0,
              }}
            >
              <ExchangeLogo exchange={p} size={14} />
            </Box>
          ))}
          {[...new Set(linkedPlatforms)].length > 5 && (
            <Text size="xs" style={{ color: tokens.colors.text.tertiary, fontSize: 10 }}>
              +{[...new Set(linkedPlatforms)].length - 5}
            </Text>
          )}
        </Box>
      )}
    </>
  )
}
