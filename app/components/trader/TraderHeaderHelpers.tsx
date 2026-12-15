import { tokens, alpha } from '@/lib/design-tokens'
import { Box, Button } from '../base'

export function getSourceCategory(source?: string): 'web3' | 'spot' | 'futures' | null {
  if (!source) return null
  if (source.includes('web3') || source === 'gmx') return 'web3'
  if (source.includes('spot')) return 'spot'
  if (source.includes('futures') || source === 'bybit' || source === 'okx') return 'futures'
  return null
}

// ─── Formatting Helpers ───────────────────────────────────────────────────────

export function formatAum(aum: number): string {
  if (aum >= 1_000_000) return `$${(aum / 1_000_000).toFixed(1)}M`
  if (aum >= 1_000) return `$${(aum / 1_000).toFixed(0)}K`
  return `$${aum.toFixed(0)}`
}

export function getActiveDays(activeSince?: string): number | null {
  if (!activeSince) return null
  const start = new Date(activeSince)
  if (isNaN(start.getTime())) return null
  const now = new Date()
  return Math.floor((now.getTime() - start.getTime()) / (1000 * 60 * 60 * 24))
}

export function formatActiveDays(days: number, t: (key: string) => string): string {
  return days > 365
    ? `${Math.floor(days / 365)}${t('activeYears')}`
    : `${days}${t('activeDaysUnit')}`
}

// ─── Sub-Components ───────────────────────────────────────────────────────────

interface BadgeProps {
  children: React.ReactNode
  color: string
  style?: React.CSSProperties
  title?: string
}

export function Badge({ children, color, style, title }: BadgeProps): React.ReactElement {
  return (
    <Box
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        padding: `4px ${tokens.spacing[3]}`,
        background: `color-mix(in srgb, ${color} 9%, transparent)`,
        borderRadius: tokens.radius.full,
        border: `1px solid color-mix(in srgb, ${color} 25%, transparent)`,
        ...style,
      }}
      title={title}
    >
      {children}
    </Box>
  )
}

interface ActionButtonProps {
  onClick: () => void
  variant: 'accent' | 'ghost'
  icon?: React.ReactNode
  children: React.ReactNode
  /** Explicit accessible name. Required when children is not plain text (e.g.
   *  an icon + styled <span>), otherwise Button falls back to the useless
   *  "Button" default and screen readers / getByRole can't find it. */
  ariaLabel?: string
}

export function ActionButton({
  onClick,
  variant,
  icon,
  children,
  ariaLabel,
}: ActionButtonProps): React.ReactElement {
  const isAccent = variant === 'accent'
  const baseBackground = isAccent
    ? alpha(tokens.colors.accent.primary, 8)
    : tokens.colors.bg.tertiary
  const baseBorder = isAccent
    ? alpha(tokens.colors.accent.primary, 25)
    : tokens.colors.border.primary
  const textColor = isAccent ? tokens.colors.text.primary : tokens.colors.text.tertiary

  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={onClick}
      aria-label={ariaLabel}
      style={{
        color: textColor,
        fontSize: tokens.typography.fontSize.sm,
        padding: `${tokens.spacing[2]} ${tokens.spacing[3]}`,
        borderRadius: tokens.radius.lg,
        background: baseBackground,
        border: `1px solid ${baseBorder}`,
        transition: 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
        display: 'flex',
        alignItems: 'center',
        gap: tokens.spacing[2],
      }}
      onMouseEnter={(e) => {
        if (isAccent) {
          e.currentTarget.style.background = alpha(tokens.colors.accent.primary, 15)
          e.currentTarget.style.borderColor = tokens.colors.accent.primary
        } else {
          e.currentTarget.style.background = tokens.colors.bg.secondary
          e.currentTarget.style.borderColor = alpha(tokens.colors.accent.primary, 25)
        }
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = baseBackground
        e.currentTarget.style.borderColor = baseBorder
      }}
    >
      {icon}
      {children}
    </Button>
  )
}
