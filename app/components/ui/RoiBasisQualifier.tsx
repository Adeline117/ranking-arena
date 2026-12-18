import type { CSSProperties } from 'react'
import { tokens } from '@/lib/design-tokens'
import { parseRoiBasis, ROI_BASIS_COPY } from '@/lib/utils/roi-basis'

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
 * Short qualifier rendered next to an ROI that Arena computed (#1033: gtrade,
 * realized net PnL over peak open collateral). Renders nothing for the
 * exchange's own ROI. Hook-free, so server components can use it too.
 */
export default function RoiBasisQualifier({
  basis,
  t,
  short = false,
}: {
  basis: unknown
  t: (key: string) => string
  short?: boolean
}) {
  const parsed = parseRoiBasis(basis)
  if (!parsed) return null
  const copy = ROI_BASIS_COPY[parsed]
  return (
    <span
      className="roi-basis"
      data-roi-basis={parsed}
      title={t(copy.tooltip)}
      style={QUALIFIER_STYLE}
    >
      {t(short ? copy.shortLabel : copy.label)}
    </span>
  )
}
