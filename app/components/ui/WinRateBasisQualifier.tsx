import type { CSSProperties } from 'react'
import { tokens } from '@/lib/design-tokens'
import { parseWinRateBasis, WIN_RATE_BASIS_COPY } from '@/lib/utils/win-rate-basis'

const QUALIFIER_STYLE: CSSProperties = {
  marginLeft: tokens.spacing[1],
  fontSize: tokens.typography.fontSize.xs,
  fontWeight: tokens.typography.fontWeight.normal,
  color: 'var(--color-text-tertiary)',
  whiteSpace: 'nowrap',
  // #1628: an atomic box gives the line a break point before the marker.
  display: 'inline-block',
  cursor: 'help',
}

/**
 * Short qualifier rendered next to a win rate whose basis is not per trade
 * (#630: OKX reports the share of profitable days). Renders nothing for the
 * per-trade default. Hook-free, so server components can use it too.
 */
export default function WinRateBasisQualifier({
  basis,
  t,
  short = false,
}: {
  basis: unknown
  t: (key: string) => string
  short?: boolean
}) {
  const parsed = parseWinRateBasis(basis)
  if (!parsed) return null
  const copy = WIN_RATE_BASIS_COPY[parsed]
  const tooltip = t(copy.tooltip)
  return (
    <span
      className="win-rate-basis"
      data-win-rate-basis={parsed}
      title={tooltip}
      style={QUALIFIER_STYLE}
    >
      {t(short ? copy.shortLabel : copy.label)}
    </span>
  )
}
