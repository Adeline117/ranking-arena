'use client'

/**
 * RecentActivityCard (P2线 2026-07-09) — Overview 的「最近成交」预览卡。
 *
 * arena.order_records 的数据此前只埋在 Stats 深处的 records 子 tab
 * (ServingRecordsSection),Overview 看不到任何交易活动。这里取前 5 行
 * 轻量预览(同一 useTraderRecords 查询键,与 Stats 页共享 React Query 缓存,
 * 零重复网络)。数据缺失/能力关闭时整卡 NULL-collapse。
 */

import { memo } from 'react'
import { tokens } from '@/lib/design-tokens'
import { Box, Text } from '@/app/components/base'
import { t as i18nT, getLanguage } from '@/lib/i18n'
import { formatDateLocalized, NULL_DISPLAY } from '@/lib/utils/format'
import { useTraderRecords } from '@/lib/hooks/useTraderRecords'
import VerifiedPnlMetric from '@/app/components/ranking/VerifiedPnlMetric'
import HistoryCompletenessNotice from './HistoryCompletenessNotice'

interface RecentActivityCardProps {
  source: string
  exchangeTraderId: string
  enabled: boolean
  /** Opens the Stats tab, where the full records list lives (#825). */
  onViewAll?: () => void
}

interface OrderRow {
  ts?: string
  symbol?: string
  side?: string
  realized_pnl?: number | string | null
  /** Settlement currency recorded with the row; null/absent = unknown. */
  currency?: string | null
}

const ROWS_SHOWN = 5
/** Text key of a recorded side (#1155); an unrecognised value is shown as recorded. */
const SIDE_LABEL_KEYS: Readonly<Record<string, string>> = {
  long: 'long',
  short: 'short',
  buy: 'tradeBuy',
  sell: 'tradeSell',
}
const UNBOUND_HISTORY = {
  state: 'unknown' as const,
  reason: 'history_evidence_not_bound' as const,
}

export const RecentActivityCard = memo(function RecentActivityCard({
  source,
  exchangeTraderId,
  enabled,
  onViewAll,
}: RecentActivityCardProps) {
  const { rows, completeness } = useTraderRecords({
    source,
    exchangeTraderId,
    kind: 'orders',
    tf: 90,
    enabled,
  })
  const recent = ((rows ?? []) as OrderRow[]).slice(0, ROWS_SHOWN)
  if (recent.length === 0) return null
  const realizedPnl = (r: OrderRow): number | null => {
    const pnl = r.realized_pnl != null ? Number(r.realized_pnl) : null
    return pnl !== null && Number.isFinite(pnl) && pnl !== 0 ? pnl : null
  }
  // #907: next to rows that do show a PnL, a row without one reads "—" rather
  // than a blank. A list with no PnL at all (opening orders) has no PnL column.
  const anyPnl = recent.some((r) => realizedPnl(r) !== null)

  return (
    <Box
      style={{
        padding: tokens.spacing[3],
        borderRadius: tokens.radius.md,
        border: `1px solid var(--color-border-subtle)`,
        background: 'var(--color-bg-secondary)',
      }}
    >
      <Text
        size="sm"
        weight="semibold"
        style={{ marginBottom: tokens.spacing[2], display: 'block' }}
      >
        {i18nT('recentActivityTitle')}
      </Text>
      <HistoryCompletenessNotice completeness={completeness ?? UNBOUND_HISTORY} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.spacing[1] }}>
        {recent.map((r, i) => {
          const pnl = realizedPnl(r)
          const side = (r.side ?? '').toLowerCase()
          return (
            <div
              key={`${r.ts ?? i}-${r.symbol ?? ''}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: tokens.spacing[2],
                fontSize: tokens.typography.fontSize.sm,
              }}
            >
              <span
                style={{
                  color:
                    side === 'long' || side === 'buy'
                      ? tokens.colors.accent.success
                      : side === 'short' || side === 'sell'
                        ? tokens.colors.accent.error
                        : tokens.colors.text.tertiary,
                  fontWeight: tokens.typography.fontWeight.semibold,
                  minWidth: 42,
                  textTransform: 'uppercase',
                }}
              >
                {SIDE_LABEL_KEYS[side] ? i18nT(SIDE_LABEL_KEYS[side]) : (r.side ?? '—')}
              </span>
              <span style={{ flex: 1, color: 'var(--color-text-primary)' }}>{r.symbol ?? '—'}</span>
              {/* 开仓单 realized_pnl=0,整列 0 是纯噪音(走查 2026-07-10)——
                  只在真有已实现盈亏时显示。金额只带这一行自己记录的结算币种
                  (#802/#870);没有就显示「—」,不从交易对或「$」猜单位。 */}
              {pnl !== null ? (
                <VerifiedPnlMetric
                  pnl={pnl}
                  currency={r.currency}
                  unverifiedLabel={i18nT('pnlCurrencyUnverified')}
                  size="sm"
                  align="right"
                  showArrow
                />
              ) : anyPnl ? (
                <span
                  data-testid="recent-activity-no-pnl"
                  style={{ color: tokens.colors.text.tertiary }}
                >
                  {NULL_DISPLAY}
                </span>
              ) : null}
              <span
                style={{
                  color: tokens.colors.text.tertiary,
                  fontVariantNumeric: 'tabular-nums',
                  fontSize: tokens.typography.fontSize.xs,
                  minWidth: 74,
                  textAlign: 'right',
                }}
              >
                {r.ts ? formatDateLocalized(new Date(r.ts), getLanguage()) : ''}
              </span>
            </div>
          )
        })}
      </div>
      {/* #825: a real control, not a plain-text "see Stats → Records" hint. */}
      {onViewAll && (
        <button
          type="button"
          onClick={onViewAll}
          style={{
            marginTop: tokens.spacing[2],
            padding: 0,
            border: 'none',
            background: 'none',
            cursor: 'pointer',
            color: tokens.colors.accent.primary,
            fontSize: tokens.typography.fontSize.xs,
          }}
        >
          {i18nT('recentActivityViewAll')}
        </button>
      )}
    </Box>
  )
})

export default RecentActivityCard
