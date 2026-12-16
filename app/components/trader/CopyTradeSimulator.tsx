'use client'

import { useState, useMemo } from 'react'
import { tokens, alpha } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'

interface EquityPoint {
  date: string
  roi: number
}

interface CopyTradeSimulatorProps {
  equityCurve: EquityPoint[]
}

/**
 * Value of `investment` copied from `startIdx` to the end of the curve.
 * `roi` is the cumulative return (%) since the window start, so equity is
 * proportional to (1 + roi/100) and growth from day s is a ratio, not a
 * difference: (1+E)/(1+S) - 1. Returns null when the curve is too short or the
 * start equity is not positive (cumulative return at or below -100%).
 */
export function simulateCopyTrade(
  equityCurve: EquityPoint[] | null | undefined,
  startIdx: number,
  investment: number
) {
  if (!equityCurve || equityCurve.length < 2) return null
  const start = equityCurve[startIdx]
  const end = equityCurve[equityCurve.length - 1]
  if (!start || !end) return null
  const startGrowth = 1 + start.roi / 100
  if (!(startGrowth > 0)) return null
  const growthFromStart = (roi: number) => (1 + roi / 100) / startGrowth

  const finalValue = investment * growthFromStart(end.roi)
  return {
    finalValue,
    profit: finalValue - investment,
    returnPct: (growthFromStart(end.roi) - 1) * 100,
    startDate: start.date,
    endDate: end.date,
    portfolioCurve: equityCurve
      .slice(startIdx)
      .map((point) => ({ date: point.date, value: investment * growthFromStart(point.roi) })),
  }
}

export default function CopyTradeSimulator({ equityCurve }: CopyTradeSimulatorProps) {
  const { t } = useLanguage()
  const [investment, setInvestment] = useState(1000)
  const [startIdx, setStartIdx] = useState(0)

  const simulation = useMemo(
    () => simulateCopyTrade(equityCurve, startIdx, investment),
    [equityCurve, investment, startIdx]
  )

  if (!equityCurve || equityCurve.length < 2) return null

  // Mini chart rendering via SVG
  const chartWidth = 320
  const chartHeight = 80

  let svgPath = ''
  if (simulation && simulation.portfolioCurve.length > 1) {
    const values = simulation.portfolioCurve.map((p) => p.value).filter((v) => isFinite(v))
    const minVal = values.length >= 2 ? Math.min(...values) : 0
    const maxVal = values.length >= 2 ? Math.max(...values) : 1
    const range = maxVal - minVal || 1

    const points = values.map((v, i) => {
      const x = (i / (values.length - 1)) * chartWidth
      const y = chartHeight - ((v - minVal) / range) * (chartHeight - 8) - 4
      return `${x},${y}`
    })
    svgPath = `M${points.join(' L')}`
  }

  const isPositive = (simulation?.profit ?? 0) >= 0

  return (
    <div
      style={{
        padding: tokens.spacing[5],
        background: tokens.colors.bg.secondary,
        borderRadius: tokens.radius.xl,
        border: `1px solid ${alpha(tokens.colors.border.primary, 38)}`,
      }}
    >
      <div
        style={{
          fontSize: tokens.typography.fontSize.base,
          fontWeight: tokens.typography.fontWeight.bold,
          color: 'var(--color-text-secondary)',
          marginBottom: tokens.spacing[4],
        }}
      >
        {t('copyTradeSimulator')}
      </div>

      {/* Inputs */}
      <div
        style={{
          display: 'flex',
          gap: tokens.spacing[4],
          marginBottom: tokens.spacing[4],
          flexWrap: 'wrap',
        }}
      >
        {/* Investment amount */}
        <div style={{ flex: '1 1 140px' }}>
          <label
            style={{
              display: 'block',
              fontSize: tokens.typography.fontSize.xs,
              color: 'var(--color-text-tertiary)',
              marginBottom: 4,
            }}
          >
            {t('investmentAmount')}
          </label>
          <div style={{ position: 'relative' }}>
            <span
              style={{
                position: 'absolute',
                left: 10,
                top: '50%',
                transform: 'translateY(-50%)',
                fontSize: tokens.typography.fontSize.base,
                color: 'var(--color-text-tertiary)',
                pointerEvents: 'none',
              }}
            >
              $
            </span>
            <input
              type="number"
              value={investment}
              aria-label={t('investmentAmount')}
              onChange={(e) => {
                const val = parseFloat(e.target.value)
                if (!isNaN(val) && val >= 0) setInvestment(val)
              }}
              min={1}
              step={100}
              style={{
                width: '100%',
                padding: '8px 10px 8px 24px',
                borderRadius: tokens.radius.md,
                border: '1px solid var(--color-border-primary)',
                background: 'var(--color-bg-tertiary)',
                color: 'var(--color-text-primary)',
                fontSize: tokens.typography.fontSize.base,
                fontWeight: tokens.typography.fontWeight.semibold,
                outline: 'none',
              }}
            />
          </div>
        </div>

        {/* Start date slider */}
        <div style={{ flex: '2 1 200px' }}>
          <label
            style={{
              display: 'block',
              fontSize: tokens.typography.fontSize.xs,
              color: 'var(--color-text-tertiary)',
              marginBottom: 4,
            }}
          >
            {t('startDate')}: {equityCurve[startIdx]?.date ?? ''}
          </label>
          <input
            type="range"
            min={0}
            max={Math.max(0, equityCurve.length - 2)}
            value={startIdx}
            aria-label={t('startDate')}
            onChange={(e) => setStartIdx(parseInt(e.target.value, 10))}
            style={{
              width: '100%',
              accentColor: 'var(--color-brand)',
              cursor: 'pointer',
            }}
          />
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              // eslint-disable-next-line no-restricted-syntax -- off-scale by design (micro label)
              fontSize: 11,
              color: 'var(--color-text-tertiary)',
            }}
          >
            <span>{equityCurve[0]?.date}</span>
            <span>{equityCurve[equityCurve.length - 1]?.date}</span>
          </div>
        </div>
      </div>

      {/* Result */}
      {simulation && (
        <div
          style={{
            padding: tokens.spacing[4],
            borderRadius: tokens.radius.lg,
            background: isPositive ? 'rgba(47, 229, 125, 0.06)' : 'rgba(255, 124, 124, 0.06)',
            border: `1px solid ${isPositive ? 'rgba(47, 229, 125, 0.2)' : 'rgba(255, 124, 124, 0.2)'}`,
            marginBottom: tokens.spacing[4],
          }}
        >
          <div
            style={{
              fontSize: tokens.typography.fontSize.sm,
              color: 'var(--color-text-secondary)',
              marginBottom: tokens.spacing[2],
              lineHeight: 1.5,
            }}
          >
            {t('copyTradeResult')
              .replace('${amount}', `$${investment.toLocaleString('en-US')}`)
              .replace('{date}', simulation.startDate)}
          </div>
          <div
            style={{
              display: 'flex',
              alignItems: 'baseline',
              gap: tokens.spacing[3],
              flexWrap: 'wrap',
            }}
          >
            <span
              style={{
                fontSize: tokens.typography.fontSize.hero,
                // eslint-disable-next-line no-restricted-syntax -- off-scale by design (micro label)
                fontWeight: 800,
                color: isPositive ? 'var(--color-accent-success)' : 'var(--color-accent-error)',
              }}
            >
              $
              {simulation.finalValue.toLocaleString('en-US', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </span>
            <span
              style={{
                fontSize: tokens.typography.fontSize.base,
                fontWeight: tokens.typography.fontWeight.semibold,
                color: isPositive ? 'var(--color-accent-success)' : 'var(--color-accent-error)',
              }}
            >
              {isPositive ? '+' : ''}
              {simulation.profit.toLocaleString('en-US', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}{' '}
              ({isPositive ? '+' : ''}
              {simulation.returnPct.toFixed(1)}%)
            </span>
          </div>
        </div>
      )}

      {/* Mini SVG Chart */}
      {svgPath && (
        <svg
          viewBox={`0 0 ${chartWidth} ${chartHeight}`}
          width="100%"
          height={chartHeight}
          style={{ display: 'block' }}
          preserveAspectRatio="none"
        >
          {/* Gradient fill */}
          <defs>
            <linearGradient id="simGradient" x1="0" y1="0" x2="0" y2="1">
              <stop
                offset="0%"
                stopColor={isPositive ? 'rgba(47, 229, 125, 0.3)' : 'rgba(255, 124, 124, 0.3)'}
              />
              <stop offset="100%" stopColor="transparent" />
            </linearGradient>
          </defs>
          {/* Area */}
          <path
            d={`${svgPath} L${chartWidth},${chartHeight} L0,${chartHeight} Z`}
            fill="url(#simGradient)"
          />
          {/* Line */}
          <path
            d={svgPath}
            fill="none"
            stroke={isPositive ? 'var(--color-accent-success)' : 'var(--color-accent-error)'}
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      )}

      {/* Disclaimer */}
      <div
        style={{
          // eslint-disable-next-line no-restricted-syntax -- off-scale by design (micro label)
          fontSize: 11,
          color: 'var(--color-text-tertiary)',
          marginTop: tokens.spacing[2],
          lineHeight: 1.4,
        }}
      >
        {t('copyTradeDisclaimer')}
      </div>
    </div>
  )
}
