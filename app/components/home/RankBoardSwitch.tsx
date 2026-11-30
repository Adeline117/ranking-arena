'use client'

import { tokens, alpha } from '@/lib/design-tokens'
import { RANK_BOARDS, type RankBoard } from '@/lib/rankings/rank-board'
import { useLanguage } from '../Providers/LanguageProvider'

interface RankBoardSwitchProps {
  board: RankBoard
  onChange: (board: RankBoard) => void
  /** The USDx board returned no row (not published yet / below the minimum). */
  usdxEmpty: boolean
}

const LABEL_KEY: Record<RankBoard, 'rankBoardUsd' | 'rankBoardUsdx'> = {
  usd: 'rankBoardUsd',
  usdx: 'rankBoardUsdx',
}

/**
 * Dollar board / USDx board (#728). Rank and Arena Score are computed within
 * each board, so the two are never shown as one list; the USDx board states
 * that its scores are not comparable with the dollar board and that its money
 * values are in USDx. The switch stays visible when the USDx board is empty.
 */
export default function RankBoardSwitch({ board, onChange, usdxEmpty }: RankBoardSwitchProps) {
  const { t } = useLanguage()
  return (
    <div
      data-testid="rank-board-switch"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: tokens.spacing[2],
        flexWrap: 'wrap',
        marginBottom: tokens.spacing[2],
        fontSize: tokens.typography.fontSize.sm,
        color: tokens.colors.text.secondary,
      }}
    >
      <span id="rank-board-switch-label">{t('rankBoardLabel')}</span>
      <div role="group" aria-labelledby="rank-board-switch-label" style={{ display: 'flex' }}>
        {RANK_BOARDS.map((value) => {
          const active = value === board
          return (
            <button
              key={value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(value)}
              className="tap-target"
              style={{
                padding: `${tokens.spacing[1]} ${tokens.spacing[3]}`,
                border: `1px solid ${alpha(tokens.colors.accent.primary, active ? 50 : 19)}`,
                background: active ? alpha(tokens.colors.accent.primary, 12) : 'none',
                color: active ? tokens.colors.accent.primary : tokens.colors.text.secondary,
                fontSize: tokens.typography.fontSize.sm,
                fontWeight: active
                  ? tokens.typography.fontWeight.semibold
                  : tokens.typography.fontWeight.normal,
                borderRadius: tokens.radius.md,
                cursor: active ? 'default' : 'pointer',
              }}
            >
              {t(LABEL_KEY[value])}
            </button>
          )
        })}
      </div>
      {board === 'usdx' && (
        <span role="note" style={{ flexBasis: '100%' }}>
          {usdxEmpty ? t('rankBoardUsdxEmpty') : t('rankBoardUsdxNote')}
        </span>
      )}
    </div>
  )
}
