'use client'

/**
 * First-screen metric cards for the trader profile (#694): exchange, Arena
 * Score, ROI, PnL, win rate and max drawdown for the window the header shows.
 * Previously these numbers only appeared at the very bottom of the page
 * (server summary) while the first block was recent trades.
 *
 * Every card is always present; a value the data layer does not have renders
 * as "—" (never 0 and never a value borrowed from another window). While the
 * values are still loading the cards show a skeleton instead (#825), so "—"
 * only ever means "missing".
 */

import { memo, type CSSProperties } from 'react'
import { tokens } from '@/lib/design-tokens'
import { NULL_DISPLAY, formatDrawdown, formatROI, formatScoreWhole } from '@/lib/utils/format'
import { formatVerifiedPnl } from '@/lib/utils/pnl-currency'
import {
  isContradictoryDrawdown,
  isContradictoryRoiPnl,
  isContradictoryWinRate,
} from '@/lib/utils/metric-plausibility'
import { Skeleton } from '@/app/components/ui/Skeleton'
import WinRateBasisQualifier from '@/app/components/ui/WinRateBasisQualifier'
import type { WinRateBasis } from '@/lib/utils/win-rate-basis'
import RoiBasisQualifier from '@/app/components/ui/RoiBasisQualifier'
import type { RoiBasis } from '@/lib/utils/roi-basis'
import ExchangeMddQualifier, {
  exchangeMddCopy as resolveExchangeMddCopy,
  formatExchangeMdd,
  isShownExchangeMdd,
  type ExchangeMdd,
} from '@/app/components/ui/ExchangeMddQualifier'
import {
  SOURCE_FIELD_GAP_NOTE_KEYS,
  sourceFieldGapNote,
  type SourceFieldGapNote,
} from '@/lib/rankings/source-field-gap-note'

export interface TraderHeadlineMetricsProps {
  exchange: string | null
  /**
   * Platform key(s) of the account: the public name (e.g. `okx_futures`) and,
   * for a serving slug, its public alias. With it a missing win rate or
   * drawdown that the exchange itself never publishes says so (#954) instead
   * of a bare "—". Absent = blanks stay unexplained.
   */
  platform?: string | readonly string[] | null
  /** Already-localized window label, e.g. "90D". */
  windowLabel: string
  arenaScore: number | null
  roi: number | null
  pnl: number | null
  /**
   * #802: the verified settlement currency of `pnl` (USDT/USDC/USDx/USD).
   * Without one the PnL is not shown ("—" + pnlCurrencyUnverified): the unit
   * is never guessed as "$".
   */
  pnlCurrency?: string | null
  winRate: number | null
  /**
   * #630/#825: recorded non-per-trade basis of `winRate` (OKX = profitable
   * days). The card's label then says so; null/absent = per trade.
   */
  winRateBasis?: WinRateBasis | null
  /** #1033: set when the ROI was computed by Arena (gtrade). */
  roiBasis?: RoiBasis | null
  maxDrawdown: number | null
  /**
   * #1624 / #1658: the exchange's own drawdown of the window the card shows
   * (HTX in ROI percentage points, Phemex at its 100% display cap). Used only
   * while `maxDrawdown` is missing; then the card shows it with the per-source
   * marker, the same as the period table (#1615).
   */
  exchangeMdd?: ExchangeMdd | null
  /**
   * Why a missing PnL is withheld (#799), e.g. the public cohort has no
   * currency-attested PnL for serving accounts. Only used while no PnL is
   * shown; a shown value is never annotated.
   */
  pnlNote?: string
  /**
   * The account's values are still being fetched (#825): every card but the
   * exchange shows a skeleton, never "—" (which means "missing").
   */
  loading?: boolean
  t: (key: string) => string
}

const finite = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value)

const toneColor = (value: number | null): string =>
  !finite(value)
    ? tokens.colors.text.primary
    : value >= 0
      ? 'var(--color-accent-success)'
      : 'var(--color-accent-error)'

const CARD_STYLE: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: tokens.spacing[1],
  padding: `${tokens.spacing[3]} ${tokens.spacing[4]}`,
  background: tokens.colors.bg.secondary,
  border: `1px solid ${tokens.colors.border.primary}`,
  borderRadius: tokens.radius.lg,
  minWidth: 0,
}

const LABEL_STYLE: CSSProperties = {
  margin: 0,
  fontSize: tokens.typography.fontSize.xs,
  color: tokens.colors.text.tertiary,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
}

const VALUE_STYLE: CSSProperties = {
  margin: 0,
  fontSize: tokens.typography.fontSize.lg,
  fontWeight: tokens.typography.fontWeight.bold,
  fontVariantNumeric: 'tabular-nums',
  // #921: a value is never cut. On a narrow phone card "+200.0K USDT" wraps
  // between the figure and its currency instead of ending in "US…".
  overflowWrap: 'anywhere',
}

const GAP_NOTE_STYLE: CSSProperties = {
  display: 'block',
  marginTop: tokens.spacing[1],
  fontSize: tokens.typography.fontSize.xs,
  fontWeight: tokens.typography.fontWeight.normal,
  color: tokens.colors.text.tertiary,
}

function TraderHeadlineMetrics({
  exchange,
  platform = null,
  windowLabel,
  arenaScore,
  roi,
  pnl,
  pnlCurrency,
  winRate,
  winRateBasis = null,
  roiBasis = null,
  maxDrawdown,
  exchangeMdd: exchangeMddInput = null,
  pnlNote,
  loading = false,
  t,
}: TraderHeadlineMetricsProps) {
  const pnlDisplay = formatVerifiedPnl(pnl, pnlCurrency)
  const pnlShown = pnlDisplay !== NULL_DISPLAY
  // A value withheld only for its unit always says so.
  const pnlWithheldNote = pnlShown ? undefined : finite(pnl) ? t('pnlCurrencyUnverified') : pnlNote
  // #774: exchange 0s that the window's PnL/ROI contradicts render as "—".
  const winRateContradictory = isContradictoryWinRate(winRate, pnl)
  const drawdownContradictory = isContradictoryDrawdown(maxDrawdown, pnl, roi)
  // #988: both shown values are the exchange's own; say so instead of leaving
  // a reader to suspect a mistake.
  const signMismatch = pnlShown && isContradictoryRoiPnl(roi, pnl)
  // #1624 / #1658: with no published drawdown, the exchange's own one,
  // labelled per source. The value waits for the marker copy, as in the
  // period table.
  const exchangeMddShown =
    !finite(maxDrawdown) && isShownExchangeMdd(exchangeMddInput) ? exchangeMddInput : null
  const exchangeMddCopy = exchangeMddShown
    ? resolveExchangeMddCopy(t, exchangeMddShown.basis)
    : null
  const exchangeMdd = exchangeMddCopy !== null ? exchangeMddShown : null
  const cards: Array<{
    key: string
    label: string
    value: string
    color?: string
    /** Explains a value Arena refused to show. */
    note?: string
    /** Win-rate card only: the value is not a per-trade rate. */
    basis?: WinRateBasis | null
    /** ROI card only: the value was computed by Arena. */
    roiBasis?: RoiBasis | null
    /** A blank the exchange itself explains: it never publishes this field. */
    gap?: SourceFieldGapNote | null
    /** PnL card only: ROI and PnL have opposite signs at the exchange. */
    signMismatch?: boolean
    /** Drawdown card only: the value is the exchange's own drawdown (#1624, #1658). */
    exchangeMdd?: boolean
  }> = [
    { key: 'exchange', label: t('exchange'), value: exchange || NULL_DISPLAY },
    { key: 'score', label: t('arenaScore'), value: formatScoreWhole(arenaScore) },
    {
      key: 'roi',
      label: `${t('roi')} (${windowLabel})`,
      value: formatROI(roi),
      color: toneColor(roi),
      roiBasis: finite(roi) ? roiBasis : null,
    },
    {
      key: 'pnl',
      label: `${t('pnl')} (${windowLabel})`,
      value: pnlDisplay,
      color: toneColor(pnlShown ? pnl : null),
      note: pnlWithheldNote,
      signMismatch,
    },
    {
      key: 'win',
      label: t('winRate'),
      value: finite(winRate) && !winRateContradictory ? `${winRate.toFixed(1)}%` : NULL_DISPLAY,
      note: winRateContradictory ? t('winRateContradictionRejected') : undefined,
      basis: winRateBasis,
      gap: finite(winRate) ? null : sourceFieldGapNote(platform, 'win_rate'),
    },
    {
      key: 'mdd',
      label: t('maxDrawdown'),
      value:
        exchangeMdd !== null
          ? formatExchangeMdd(exchangeMdd.value)
          : drawdownContradictory
            ? NULL_DISPLAY
            : formatDrawdown(maxDrawdown),
      note: drawdownContradictory ? t('drawdownContradictionRejected') : undefined,
      gap:
        finite(maxDrawdown) || exchangeMdd !== null
          ? null
          : sourceFieldGapNote(platform, 'max_drawdown'),
      exchangeMdd: exchangeMdd !== null,
    },
  ]

  return (
    <dl
      data-testid="trader-headline-metrics"
      aria-busy={loading || undefined}
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
        gap: tokens.spacing[2],
        margin: `${tokens.spacing[3]} 0 ${tokens.spacing[4]}`,
      }}
    >
      {cards.map((card) => (
        <div key={card.key} data-metric={card.key} style={CARD_STYLE}>
          {/* The basis label may wrap rather than be cut off on a narrow card,
              so it stays readable on mobile (the title carries the detail). */}
          <dt
            style={
              card.basis || card.roiBasis ? { ...LABEL_STYLE, whiteSpace: 'normal' } : LABEL_STYLE
            }
          >
            {card.label}
            <WinRateBasisQualifier basis={card.basis} t={t} />
            <RoiBasisQualifier basis={card.roiBasis} t={t} />
          </dt>
          {loading && card.key !== 'exchange' ? (
            <dd style={{ margin: 0 }} data-loading="true">
              <Skeleton width="60%" height={22} />
            </dd>
          ) : (
            <dd
              style={{ ...VALUE_STYLE, color: card.color ?? tokens.colors.text.primary }}
              title={card.note}
            >
              {card.note ? (
                <span role="img" aria-label={card.note}>
                  {card.value}
                </span>
              ) : (
                card.value
              )}
              {card.exchangeMdd && exchangeMddCopy && exchangeMdd && (
                <ExchangeMddQualifier copy={exchangeMddCopy} basis={exchangeMdd.basis} />
              )}
              {card.signMismatch && (
                <span
                  data-testid={`metric-sign-note-${card.key}`}
                  title={t('roiPnlSignMismatchTip')}
                  style={GAP_NOTE_STYLE}
                >
                  {t('roiPnlSignMismatchLabel')}
                </span>
              )}
              {card.gap && (
                <span
                  data-testid={`metric-gap-${card.key}`}
                  title={t(SOURCE_FIELD_GAP_NOTE_KEYS[card.gap].tip)}
                  style={GAP_NOTE_STYLE}
                >
                  {t(SOURCE_FIELD_GAP_NOTE_KEYS[card.gap].label)}
                </span>
              )}
            </dd>
          )}
        </div>
      ))}
    </dl>
  )
}

export default memo(TraderHeadlineMetrics)
