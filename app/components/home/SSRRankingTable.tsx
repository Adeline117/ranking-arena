/**
 * SSRRankingTable — Server-rendered ranking shell.
 *
 * One row DOM serves both viewports: desktop gets the same grid information
 * architecture as RankingTable, while CSS reflows those cells into the
 * hydrated compact mobile rows (.mrow, MobileRankRows.tsx). Keeping a single link/value tree avoids
 * duplicate accessible content and the old mobile-card → desktop-table flash.
 */

import type { CSSProperties } from 'react'
import type { InitialTrader } from '@/lib/getInitialTraders'
import { avatarSrc } from '@/lib/utils/avatar-proxy'
import { formatDisplayName } from '@/app/components/ranking/utils'
import { getScoreColor } from '@/lib/utils/score-colors'
import {
  formatDrawdown,
  formatPercentOneDecimal,
  formatROI,
  formatScoreWhole,
} from '@/lib/utils/format'
import { isContradictoryDrawdown, isContradictoryWinRate } from '@/lib/utils/metric-plausibility'
import Metric from '@/app/components/ui/Metric'
import RoiBasisQualifier from '@/app/components/ui/RoiBasisQualifier'
import { publishedRoiBasis } from '@/lib/utils/roi-basis'
import {
  SOURCE_FIELD_GAP_NOTE_KEYS,
  sourceFieldGapNote,
} from '@/lib/rankings/source-field-gap-note'
import VerifiedPnlMetric from '@/app/components/ranking/VerifiedPnlMetric'
import ScoreMiniBar from '@/app/components/ranking/ScoreMiniBar'
import { getStaticTranslation } from '@/lib/i18n/server'
import { EXCHANGE_NAMES } from '@/lib/constants/exchanges'
import { traderProfilePath } from '@/lib/seo/trader-url'

function getInitial(name: string): string {
  if (!name) return '?'
  const clean = name.startsWith('@') ? name.slice(1) : name
  if (clean.startsWith('0x')) return clean.charAt(2).toUpperCase()
  return clean.charAt(0).toUpperCase()
}

/** Same exchange label as the client row (parseSourceInfo), so hydration does not jump. */
function getExchangeLabel(source: string | null | undefined): string {
  if (!source) return ''
  const key = source.toLowerCase()
  return EXCHANGE_NAMES[key] || source.split('_')[0].replace(/^\w/, (c) => c.toUpperCase())
}

function getSourceTypeLabel(sourceType: InitialTrader['source_type']): string {
  if (sourceType === 'web3') return 'On-chain'
  if (sourceType === 'futures') return 'Futures'
  return 'Spot'
}

function RankBadge({ rank }: { rank: number }) {
  if (rank <= 3) {
    return <span className={`ssr-rank-medal ssr-rank-medal-${rank}`}>{rank}</span>
  }

  return <span className="ssr-rank-number">{rank}</span>
}

interface Props {
  traders: InitialTrader[]
}

export default async function SSRRankingTable({ traders }: Props) {
  // Keep the cacheable shell language-independent. The client tree localizes
  // after hydration, matching the rest of the homepage's static SSR strategy.
  const { t } = getStaticTranslation()
  if (!traders.length) {
    return (
      <div className="ssr-ranking-empty">
        <p>Loading rankings... / 加载排名中...</p>
        <p>Latest published ranking data will appear here / 最新已发布排行数据将在此显示</p>
      </div>
    )
  }

  return (
    <section className="ssr-ranking-table" aria-label={t('traderRankingsAria')}>
      {/* Reserves the client RankingFilters bar (category tabs + tools: 61px,
          +2px for the client container's border offset — measured) so the
          rows do not drop when the interactive table replaces this shell.
          Desktop only — critical CSS hides it below 768px. */}
      <div className="ssr-filter-bar" aria-hidden="true" />
      <div className="ssr-ranking-header ssr-ranking-grid" aria-hidden="true">
        <span>Rank</span>
        <span>Trader</span>
        <span>Score</span>
        <span>ROI (90D)</span>
        <span>PnL</span>
        <span>Win</span>
        <span>MDD</span>
      </div>
      {/* Mobile column header — same geometry as the client MobileRankHeader.
          The metric label follows html[data-rank-metric] like the rows. */}
      <div className="mrow-head" aria-hidden="true">
        <span>#</span>
        <span>Trader</span>
        <span className="mrow-head-score">Score</span>
        <span className="mrow-head-metric">
          <span className="mrow-head-metric-label">
            <span className="mrow-m mrow-m-roi">ROI</span>
            <span className="mrow-m mrow-m-pnl">PnL</span>
            <span className="mrow-m mrow-m-win">Win%</span>
            <span className="mrow-m mrow-m-mdd">MDD</span>
          </span>
        </span>
      </div>

      <div className="ssr-ranking-body mrow-list">
        {traders.map((trader) => {
          const rank = trader.rank
          const roi = trader.roi != null && Number.isFinite(trader.roi) ? trader.roi : null
          const roiBasis = publishedRoiBasis(roi, trader.roi_basis)
          // Idle-window rows were not scored: no score, and the label says why.
          const isIdleWindow = trader.idle_window === true
          const score =
            !isIdleWindow &&
            trader.arena_score != null &&
            Number.isFinite(Number(trader.arena_score))
              ? Number(trader.arena_score)
              : null
          const scoreColor = score != null ? getScoreColor(score) : null
          // #774: exchange 0s that the window's PnL/ROI contradicts render as "—".
          const winRateContradictory = isContradictoryWinRate(trader.win_rate, trader.pnl)
          const drawdownContradictory = isContradictoryDrawdown(
            trader.max_drawdown,
            trader.pnl,
            trader.roi
          )
          const winRate = winRateContradictory
            ? '—'
            : trader.win_rate != null && Number.isFinite(trader.win_rate)
              ? formatPercentOneDecimal(Number(trader.win_rate))
              : trader.trades_count === 0
                ? t('holderBadge')
                : '—'
          const drawdownDisplay = drawdownContradictory ? '—' : formatDrawdown(trader.max_drawdown)
          // #1128: a blank the exchange itself explains says so before
          // hydration too, so the cell does not flip from a dash to a label.
          const winRateGap =
            winRate === '—' && !winRateContradictory
              ? sourceFieldGapNote(trader.source, 'win_rate')
              : null
          const drawdownGap =
            drawdownDisplay === '—' && !drawdownContradictory && !trader.mdd_contradiction
              ? sourceFieldGapNote(trader.source, 'max_drawdown')
              : null
          const exchangeLabel = getExchangeLabel(trader.source)
          const derivedLabel = trader.period_derived === true ? t('rowDerivedPeriod') : null
          const derivedTip = t('traderDataSourceDerivedTip')
          const showDerived =
            derivedLabel !== null &&
            derivedLabel !== 'rowDerivedPeriod' &&
            derivedTip !== 'traderDataSourceDerivedTip'
          const href = traderProfilePath(trader.id, trader.source)
          // Same name the hydrated rows show, so a masked handle does not flash
          // "******930" before hydration (#1430).
          const name = formatDisplayName(trader.handle, trader.source, trader.id)

          return (
            <a
              key={`${trader.source}-${trader.id}`}
              href={href}
              className={`ssr-ranking-entry ssr-ranking-grid mrow${rank <= 3 ? ` ssr-ranking-entry-rank-${rank} mrow-top mrow-top-${rank}` : ''}`}
              aria-label={t('rankingEntryAria')
                .replace('{rank}', String(rank))
                .replace('{name}', name)
                .replace(
                  '{score}',
                  score != null
                    ? t('arenaScoreAria').replace('{score}', formatScoreWhole(score))
                    : t('arenaScoreUnknownAria')
                )
                .replace(
                  '{roi}',
                  roi != null
                    ? t('roiValueAria').replace('{value}', formatROI(roi))
                    : t('roiUnknown')
                )}
            >
              <div className="ssr-rank-cell mrow-rank">
                <RankBadge rank={rank} />
              </div>

              <div className="ssr-trader-cell mrow-trader">
                <span className="ssr-trader-avatar" aria-hidden="true">
                  {trader.avatar_url_mirror || trader.avatar_url ? (
                    <img
                      src={avatarSrc(trader.avatar_url_mirror || trader.avatar_url)}
                      alt=""
                      width={44}
                      height={44}
                      loading={rank <= 3 ? 'eager' : 'lazy'}
                      {...(rank === 1 ? { fetchPriority: 'high' as const } : {})}
                    />
                  ) : (
                    getInitial(name)
                  )}
                </span>
                <span className="ssr-trader-copy mrow-copy">
                  <span className="ssr-trader-name mrow-name">{name}</span>
                  <span className="ssr-source-tag mrow-tag">
                    {exchangeLabel ? `${exchangeLabel} · ` : ''}
                    {getSourceTypeLabel(trader.source_type)}
                    {isIdleWindow && (
                      <span className="rank-idle-window" data-testid="idle-window-label">
                        {' · '}
                        {t('noTradingThisPeriod')}
                      </span>
                    )}
                    {/* #1344: same mark as the interactive mobile row, so the
                        first paint explains a derived period too. */}
                    {showDerived && (
                      <span
                        className="mrow-tag-derived row-derived-period"
                        data-derived-period
                        title={`${derivedLabel}: ${derivedTip}`}
                      >
                        {' '}
                        <span aria-hidden="true">&#9432;</span>
                      </span>
                    )}
                  </span>
                </span>
              </div>

              {/* Score ring: 1px tier-colored border + neutral 18px number, no
                  fill (owner 2026-11-13) — mirrors ArenaScoreCircle. */}
              <div
                className="ssr-score-cell mrow-score-cell"
                aria-hidden="true"
                style={
                  scoreColor
                    ? ({
                        '--ssr-score-ring': scoreColor,
                        '--mrow-score-ring': scoreColor,
                      } as CSSProperties)
                    : undefined
                }
              >
                <span
                  className="ssr-score-badge mrow-score"
                  title={score != null ? t('scoreRingColorHint') : undefined}
                >
                  {score != null ? formatScoreWhole(score) : '—'}
                </span>
                {score != null && (
                  <ScoreMiniBar
                    score={score}
                    width={50}
                    height={4}
                    ariaLabel={t('arenaScoreOfHundredAria').replace(
                      '{score}',
                      formatScoreWhole(score)
                    )}
                  />
                )}
              </div>

              {/* #1033: an Arena-computed ROI is labelled before hydration too. */}
              <div
                className={`ssr-roi-cell mrow-m mrow-m-roi${roiBasis !== null ? ' mrow-m-stacked' : ''}`}
              >
                <Metric value={roi} format="roi" size="md" showArrow as="span" />
                <RoiBasisQualifier basis={roiBasis} t={t} short />
              </div>

              <div className="ssr-supporting-metrics">
                {/* PnL keeps gain/loss color; Win% and MDD are neutral
                    supporting stats (owner 2026-11-13). */}
                <div className="ssr-metric-cell ssr-pnl-cell mrow-m mrow-m-pnl">
                  <VerifiedPnlMetric
                    pnl={trader.pnl}
                    currency={trader.pnl_currency}
                    unverifiedLabel={t('pnlCurrencyUnverified')}
                    size="sm"
                    showArrow
                    as="span"
                  />
                </div>

                <div className="ssr-metric-cell ssr-winrate-cell mrow-m mrow-m-win">
                  <span
                    className="ssr-metric-value rank-stat"
                    title={winRateContradictory ? t('winRateContradictionRejected') : undefined}
                    role={winRateContradictory ? 'img' : undefined}
                    aria-label={
                      winRateContradictory ? t('winRateContradictionRejected') : undefined
                    }
                  >
                    {winRateGap ? (
                      <span
                        className="ssr-field-gap"
                        data-field-gap={winRateGap}
                        title={t(SOURCE_FIELD_GAP_NOTE_KEYS[winRateGap].tip)}
                      >
                        {t(SOURCE_FIELD_GAP_NOTE_KEYS[winRateGap].short)}
                      </span>
                    ) : (
                      winRate
                    )}
                  </span>
                </div>

                <div className="ssr-metric-cell ssr-mdd-cell mrow-m mrow-m-mdd">
                  <span
                    className="ssr-metric-value rank-stat"
                    title={
                      drawdownContradictory ||
                      (trader.mdd_contradiction && trader.max_drawdown == null)
                        ? t('drawdownContradictionRejected')
                        : undefined
                    }
                    role={drawdownContradictory ? 'img' : undefined}
                    aria-label={
                      drawdownContradictory ? t('drawdownContradictionRejected') : undefined
                    }
                  >
                    {drawdownGap ? (
                      <span
                        className="ssr-field-gap"
                        data-field-gap={drawdownGap}
                        title={t(SOURCE_FIELD_GAP_NOTE_KEYS[drawdownGap].tip)}
                      >
                        {t(SOURCE_FIELD_GAP_NOTE_KEYS[drawdownGap].short)}
                      </span>
                    ) : (
                      drawdownDisplay
                    )}
                  </span>
                </div>

                <div className="ssr-metric-cell ssr-sharpe-cell">
                  <span className="ssr-metric-value rank-stat">
                    {trader.sharpe != null && Number.isFinite(Number(trader.sharpe))
                      ? Number(trader.sharpe).toFixed(2)
                      : '—'}
                  </span>
                </div>
              </div>
            </a>
          )
        })}
      </div>
    </section>
  )
}
