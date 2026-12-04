'use client'

import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { tokens, alpha } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'

/**
 * Trust-facing anti-gaming ⚠️ badge — renders one warning chip per flag code
 * from lib/scoring/anti-gaming.ts. Reused across ranking cards, the desktop
 * table cell, and the profile header so the signal is consistent everywhere.
 * Honest, non-accusatory framing: "statistically implausible — interpret with
 * caution", never "cheater". Warning-themed (shifts with light/dark theme).
 */

const FLAG_LABEL_KEY: Record<string, string> = {
  implausible_win_rate: 'antiGamingWinRateLabel',
  implausible_roi_drawdown: 'antiGamingRoiDrawdownLabel',
}
const FLAG_TIP_KEY: Record<string, string> = {
  implausible_win_rate: 'antiGamingWinRateTip',
  implausible_roi_drawdown: 'antiGamingRoiDrawdownTip',
}

interface AntiGamingBadgeProps {
  flags?: string[] | null
  /** For interpolating the tooltip copy. */
  winRate?: number | null
  tradesCount?: number | null
  /** Icon-only (dense table cells) — hides the text label. */
  compact?: boolean
}

/**
 * One chip. Hover shows the reason through the native `title`; a keyboard
 * user gets the same text in a tooltip while the chip has focus (#907 — a
 * `title` never appears on focus). The tooltip is portalled with fixed
 * positioning so a clipping table cell cannot cut it off.
 */
function FlagChip({ tip, label, compact }: { tip: string; label: string; compact?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [tipPos, setTipPos] = useState<{ top: number; left: number } | null>(null)

  const showTip = () => {
    const rect = ref.current?.getBoundingClientRect()
    if (rect) setTipPos({ top: rect.bottom + 6, left: Math.max(8, rect.left) })
  }

  return (
    <span
      ref={ref}
      role="img"
      aria-label={tip}
      title={tip}
      tabIndex={0}
      onFocus={showTip}
      onBlur={() => setTipPos(null)}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 3,
        padding: compact ? '1px 4px' : '2px 7px',
        borderRadius: tokens.radius.sm,
        background: alpha(tokens.colors.accent.warning, 8),
        border: `1px solid ${alpha(tokens.colors.accent.warning, 21)}`,
        color: tokens.colors.accent.warning,
        fontSize: tokens.typography.fontSize.xs,
        fontWeight: Number(tokens.typography.fontWeight.bold),
        lineHeight: 1.2,
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}
    >
      <svg
        width="10"
        height="10"
        viewBox="0 0 24 24"
        fill="none"
        stroke={tokens.colors.accent.warning}
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
      {!compact && label}
      {tipPos &&
        createPortal(
          <span
            role="tooltip"
            style={{
              position: 'fixed',
              top: tipPos.top,
              left: tipPos.left,
              zIndex: tokens.zIndex.tooltip,
              maxWidth: 280,
              padding: '6px 10px',
              background: tokens.colors.bg.primary,
              border: `1px solid ${tokens.colors.border.primary}`,
              borderRadius: tokens.radius.md,
              boxShadow: tokens.shadow.lg,
              color: tokens.colors.text.secondary,
              fontSize: tokens.typography.fontSize.xs,
              lineHeight: 1.4,
              pointerEvents: 'none',
            }}
          >
            {tip}
          </span>,
          document.body
        )}
    </span>
  )
}

export default function AntiGamingBadge({
  flags,
  winRate,
  tradesCount,
  compact,
}: AntiGamingBadgeProps) {
  const { t } = useLanguage()
  if (!flags || flags.length === 0) return null

  const safeWinRate = winRate != null && Number.isFinite(winRate) ? Math.round(winRate) : null
  const safeTradesCount = tradesCount != null && Number.isFinite(tradesCount) ? tradesCount : null

  return (
    <>
      {flags.map((code) => {
        const labelKey = FLAG_LABEL_KEY[code]
        const tipKey = FLAG_TIP_KEY[code]
        if (!labelKey || !tipKey) return null
        const tip = t(tipKey)
          .replace('{winRate}', safeWinRate != null ? String(safeWinRate) : '?')
          .replace('{trades}', safeTradesCount != null ? String(safeTradesCount) : '?')
        return <FlagChip key={code} tip={tip} label={t(labelKey)} compact={compact} />
      })}
    </>
  )
}
