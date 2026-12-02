/**
 * PnL with its verified settlement currency (#802): "+82.2K USDT".
 *
 * The one way a ranking row (desktop, mobile, SSR first paint) shows a PnL.
 * A row without a verified currency (public_ranked_leaderboard.pnl_currency)
 * shows "—" with the pnlCurrencyUnverified explanation; the unit is never
 * guessed as "$". Pure (no hooks): renders in server and client trees.
 */
import Metric, { type MetricProps } from '@/app/components/ui/Metric'
import { NULL_DISPLAY } from '@/lib/utils/format'
import { formatVerifiedPnl } from '@/lib/utils/pnl-currency'

export interface VerifiedPnlMetricProps extends Pick<
  MetricProps,
  'size' | 'align' | 'showArrow' | 'as' | 'className' | 'style'
> {
  pnl: number | null | undefined
  currency: string | null | undefined
  /** Localized pnlCurrencyUnverified, shown when a PnL is withheld for its unit. */
  unverifiedLabel: string
  /** Tooltip of a shown value (e.g. the source's PnL methodology). */
  title?: string
}

export default function VerifiedPnlMetric({
  pnl,
  currency,
  unverifiedLabel,
  title,
  ...metric
}: VerifiedPnlMetricProps) {
  const display = formatVerifiedPnl(pnl, currency)
  if (display !== NULL_DISPLAY) {
    return <Metric value={pnl} display={display} format="pnl" title={title} {...metric} />
  }
  const withheld = typeof pnl === 'number' && Number.isFinite(pnl)
  const Wrapper = metric.as === 'div' ? 'div' : 'span'
  return withheld ? (
    <Wrapper role="img" aria-label={unverifiedLabel} title={unverifiedLabel}>
      <Metric value={null} display={NULL_DISPLAY} format="pnl" {...metric} />
    </Wrapper>
  ) : (
    <Metric value={null} display={NULL_DISPLAY} format="pnl" {...metric} />
  )
}
