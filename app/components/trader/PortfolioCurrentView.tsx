'use client'

import { tokens, alpha } from '@/lib/design-tokens'
import { useLanguage } from '../Providers/LanguageProvider'
import { Box, Text } from '../base'
import CryptoIcon from '@/app/components/common/CryptoIcon'
import EmptyState from '@/app/components/ui/EmptyState'
import { thStyle } from './portfolio-table-utils'
import type { PortfolioItem } from '@/lib/data/trader'

interface PortfolioCurrentViewProps {
  items: PortfolioItem[]
  /** The source declined current positions as not public (#843). */
  positionsNotPublic?: boolean
  hoveredRow: number | null
  selectedMarket: string | null
  onHoverRow: (idx: number | null) => void
  onSelectMarket: (market: string | null) => void
}

export default function PortfolioCurrentView({
  items,
  positionsNotPublic = false,
  hoveredRow,
  selectedMarket,
  onHoverRow,
  onSelectMarket,
}: PortfolioCurrentViewProps) {
  const { t } = useLanguage()

  if (items.length === 0 && positionsNotPublic) {
    return <EmptyState title={t('positionsNotPublic')} variant="compact" />
  }

  if (items.length === 0) {
    return (
      <EmptyState
        title={t('noCurrentPositions')}
        description={t('noCurrentPositionsDesc')}
        variant="compact"
      />
    )
  }

  return (
    <Box className="portfolio-table-scroll" style={{ overflowX: 'auto' }}>
      <table
        className="pf-current"
        style={{ width: '100%', borderCollapse: 'collapse', minWidth: 320 }}
      >
        <thead>
          <tr>
            <th style={{ ...thStyle, textAlign: 'left' }}>{t('market')}</th>
            <th className="pf-col-direction" style={{ ...thStyle, textAlign: 'left' }}>
              {t('direction')}
            </th>
            <th style={{ ...thStyle, textAlign: 'right' }}>{t('weight')}</th>
            <th style={{ ...thStyle, textAlign: 'right' }}>{t('pnl')}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, idx) => (
            <tr
              key={idx}
              className="portfolio-row"
              style={{
                cursor: 'pointer',
                background:
                  hoveredRow === idx
                    ? `${alpha(tokens.colors.accent.primary, 3)}`
                    : selectedMarket === item.market
                      ? tokens.colors.bg.tertiary
                      : 'transparent',
                transition: 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
                borderLeft:
                  hoveredRow === idx
                    ? `3px solid ${tokens.colors.accent.primary}`
                    : '3px solid transparent',
              }}
              onClick={() => onSelectMarket(selectedMarket === item.market ? null : item.market)}
              onMouseEnter={() => onHoverRow(idx)}
              onMouseLeave={() => onHoverRow(null)}
            >
              <td style={{ padding: tokens.spacing[4] }}>
                <Box style={{ display: 'flex', alignItems: 'center', gap: tokens.spacing[2] }}>
                  <CryptoIcon symbol={item.market} size={28} />
                  <div className="pf-market">
                    <Text size="sm" weight="bold" style={{ color: tokens.colors.text.primary }}>
                      {item.market}
                    </Text>
                    {/* #1141: on a phone the direction column is folded under the
                        market name so weight and PnL fit without sideways scroll. */}
                    <span
                      className="pf-direction-inline"
                      data-direction={item.direction}
                      style={{
                        color:
                          item.direction === 'long'
                            ? tokens.colors.accent.success
                            : tokens.colors.accent.error,
                      }}
                    >
                      {item.direction === 'long' ? t('long') : t('short')}
                    </span>
                  </div>
                </Box>
              </td>
              <td className="pf-col-direction" style={{ padding: tokens.spacing[4] }}>
                <Box
                  style={{
                    display: 'inline-flex',
                    padding: `${tokens.spacing[1]} ${tokens.spacing[3]}`,
                    borderRadius: tokens.radius.full,
                    background:
                      item.direction === 'long'
                        ? `linear-gradient(135deg, ${alpha(tokens.colors.accent.success, 13)}, ${alpha(tokens.colors.accent.success, 6)})`
                        : `linear-gradient(135deg, ${alpha(tokens.colors.accent.error, 13)}, ${alpha(tokens.colors.accent.error, 6)})`,
                    border: `1px solid ${alpha(item.direction === 'long' ? tokens.colors.accent.success : tokens.colors.accent.error, 19)}`,
                  }}
                >
                  <Text
                    size="xs"
                    style={{
                      color:
                        item.direction === 'long'
                          ? tokens.colors.accent.success
                          : tokens.colors.accent.error,
                      fontWeight: tokens.typography.fontWeight.bold,
                    }}
                  >
                    {item.direction === 'long' ? t('long') : t('short')}
                  </Text>
                </Box>
              </td>
              <td style={{ padding: tokens.spacing[4], textAlign: 'right' }}>
                <Box
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'flex-end',
                    gap: tokens.spacing[2],
                  }}
                >
                  <Box
                    className="pf-weight-bar"
                    style={{
                      width: 60,
                      height: 6,
                      background: tokens.colors.bg.tertiary,
                      borderRadius: tokens.radius.full,
                      overflow: 'hidden',
                    }}
                  >
                    <Box
                      style={{
                        height: '100%',
                        width: `${Number.isFinite(item.invested) ? Math.min(item.invested, 100) : 0}%`,
                        background: `linear-gradient(90deg, ${tokens.colors.accent.primary}, ${tokens.colors.accent.brand})`,
                        borderRadius: tokens.radius.full,
                        transition: 'width 0.5s ease',
                      }}
                    />
                  </Box>
                  <Text
                    size="sm"
                    weight="bold"
                    style={{
                      color: tokens.colors.text.secondary,
                      minWidth: 40,
                      textAlign: 'right',
                    }}
                  >
                    {Number.isFinite(item.invested)
                      ? `${Math.min(item.invested, 100).toFixed(1)}%`
                      : '—'}
                  </Text>
                </Box>
              </td>
              <td style={{ padding: tokens.spacing[4], textAlign: 'right' }}>
                <Text
                  size="sm"
                  weight="black"
                  style={{
                    color: Number.isFinite(item.pnl)
                      ? item.pnl >= 0
                        ? tokens.colors.accent.success
                        : tokens.colors.accent.error
                      : tokens.colors.text.tertiary,
                    fontFamily: tokens.typography.fontFamily.mono.join(', '),
                  }}
                >
                  {Number.isFinite(item.pnl)
                    ? `${item.pnl >= 0 ? '+' : ''}${item.pnl.toFixed(2)}%`
                    : '—'}
                </Text>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Box>
  )
}
