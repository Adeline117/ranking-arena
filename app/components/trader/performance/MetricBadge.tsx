import { tokens, alpha } from '@/lib/design-tokens'
import { Box, Text } from '../../base'

export interface MetricBadgeProps {
  label: string
  value: string
  highlight?: boolean
  negative?: boolean
  tooltip?: string
}

/**
 * 二级指标徽章组件
 */
export function MetricBadge({
  label,
  value,
  highlight = false,
  negative = false,
  tooltip,
}: MetricBadgeProps) {
  // #847: a secondary badge without a value is not drawn at all — a row of
  // "Sortino —  Calmar —" told the reader nothing. Headline cards keep "—".
  if (value === '—') return null

  const color = highlight
    ? tokens.colors.accent.success
    : negative
      ? tokens.colors.accent.error
      : tokens.colors.text.primary

  // Sentiment-based background tint
  const bgColor = highlight
    ? `color-mix(in srgb, ${tokens.colors.accent.success} 6%, ${tokens.colors.bg.tertiary})`
    : negative
      ? `color-mix(in srgb, ${tokens.colors.accent.error} 6%, ${tokens.colors.bg.tertiary})`
      : tokens.colors.bg.tertiary

  return (
    <Box
      style={{
        display: 'inline-flex',
        alignItems: 'baseline',
        gap: tokens.spacing[2],
        padding: `${tokens.spacing[1]} ${tokens.spacing[3]}`,
        background: bgColor,
        borderRadius: tokens.radius.full,
        border: `1px solid ${highlight ? alpha(tokens.colors.accent.success, 19) : negative ? alpha(tokens.colors.accent.error, 13) : tokens.colors.border.primary}`,
        cursor: tooltip ? 'help' : undefined,
        transition: 'border-color 0.2s ease, background 0.2s ease',
      }}
      title={tooltip}
    >
      <Text
        style={{
          fontSize: tokens.typography.fontSize.xs,
          color: tokens.colors.text.tertiary,
          fontWeight: 500,
          whiteSpace: 'nowrap',
        }}
      >
        {label}
      </Text>
      <Text
        style={{
          fontSize: tokens.typography.fontSize.sm,
          color,
          fontWeight: 700,
          fontFamily: tokens.typography.fontFamily.mono.join(', '),
          letterSpacing: '-0.02em',
          whiteSpace: 'nowrap',
        }}
      >
        {value}
      </Text>
    </Box>
  )
}
