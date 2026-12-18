'use client'

import React, { useCallback } from 'react'
import Link from 'next/link'
import { tokens } from '@/lib/design-tokens'
import { Text } from '@/app/components/base'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { ARENA_CONFIG, ARENA_V4_CONFIG } from '@/lib/utils/arena-score'
import {
  ACCURACY_SPOT_CHECK,
  spotCheckMeetsGate,
  spotCheckPercent,
  spotCheckPercentOneDecimal,
  spotCheckUnitErrorKey,
} from '@/lib/rankings/accuracy-spot-check-summary'
import { exchangeDisplayName } from '@/app/components/trader/exchange-display-name'

/* ---------- shared section model (stable, language-independent ids) ---------- */

const SECTIONS: { id: string; titleKey: string }[] = [
  { id: 'data-sources', titleKey: 'methodologySec1Title' },
  { id: 'update-frequency', titleKey: 'methodologySec2Title' },
  { id: 'accuracy-check', titleKey: 'methodologyAccuracyTitle' },
  { id: 'arena-score', titleKey: 'methodologySec3Title' },
  { id: 'time-windows', titleKey: 'methodologySec4Title' },
  { id: 'normalization', titleKey: 'methodologySec5Title' },
  { id: 'anti-gaming', titleKey: 'methodologySec6Title' },
  { id: 'limitations', titleKey: 'methodologySec7Title' },
  { id: 'faq', titleKey: 'methodologySec8Title' },
]

const KEY_POINT_KEYS = [
  'methodologyKeyPoint1',
  'methodologyKeyPoint2',
  'methodologyKeyPoint3',
  'methodologyKeyPoint4',
]

const FAQ_KEYS = [
  { q: 'methodologyFaqQ1', a: 'methodologyFaqA1' },
  { q: 'methodologyFaqQ2', a: 'methodologyFaqA2' },
  { q: 'methodologyFaqQ3', a: 'methodologyFaqA3' },
  { q: 'methodologyFaqQ4', a: 'methodologyFaqA4' },
  { q: 'methodologyFaqQ5', a: 'methodologyFaqA5' },
]

/* ---------- styles ---------- */

const containerStyle: React.CSSProperties = {
  maxWidth: 800,
  margin: '0 auto',
  padding: '64px 24px 96px',
  color: 'var(--color-text-primary)',
  lineHeight: tokens.typography.lineHeight.relaxed,
}

const subtitleStyle: React.CSSProperties = {
  fontSize: tokens.typography.fontSize.md,
  color: 'var(--color-text-secondary)',
  marginTop: tokens.spacing[2],
  marginBottom: tokens.spacing[8],
}

const sectionStyle: React.CSSProperties = { marginBottom: tokens.spacing[12] }

const headingStyle: React.CSSProperties = {
  marginBottom: tokens.spacing[4],
  scrollMarginTop: tokens.spacing[20],
}

const bodyStyle: React.CSSProperties = {
  fontSize: tokens.typography.fontSize.base,
  color: 'var(--color-text-secondary)',
}

// Tailwind preflight resets list-style to none — restore visible markers.
const listStyle: React.CSSProperties = {
  paddingLeft: 20,
  marginTop: tokens.spacing[3],
  listStyleType: 'disc',
}
// Mobile tap target: TOC / nav links get at least 28px of hit area.
const tocLinkStyle: React.CSSProperties = {
  display: 'inline-block',
  minHeight: 28,
  paddingBlock: 4,
  color: 'var(--color-accent-primary)',
  textDecoration: 'none',
}
const liStyle: React.CSSProperties = { marginBottom: tokens.spacing[2] }

const calloutStyle: React.CSSProperties = {
  padding: '16px 20px',
  background: 'var(--color-bg-secondary)',
  borderRadius: tokens.radius.md,
  border: '1px solid var(--color-border-primary)',
  marginTop: tokens.spacing[4],
}

const formulaBoxStyle: React.CSSProperties = {
  padding: '20px 24px',
  background: 'var(--color-bg-secondary)',
  borderRadius: tokens.radius.md,
  border: '1px solid var(--color-border-primary)',
  fontFamily: tokens.typography.fontFamily.mono.join(', '),
  fontSize: tokens.typography.fontSize.sm,
  lineHeight: 2,
  marginTop: tokens.spacing[4],
  overflow: 'auto',
}

const badgeRowStyle: React.CSSProperties = {
  display: 'flex',
  gap: tokens.spacing[4],
  marginTop: tokens.spacing[4],
  flexWrap: 'wrap',
}

const faqStyle: React.CSSProperties = {
  padding: '16px 20px',
  background: 'var(--color-bg-secondary)',
  borderRadius: tokens.radius.md,
  marginBottom: tokens.spacing[4],
}

const keyPointsBoxStyle: React.CSSProperties = {
  padding: '20px 24px',
  background: 'var(--color-bg-secondary)',
  border: '1px solid var(--color-border-primary)',
  borderRadius: tokens.radius.lg,
  marginBottom: tokens.spacing[10],
}

const tocBoxStyle: React.CSSProperties = {
  padding: '16px 20px',
  background: 'var(--color-bg-secondary)',
  border: '1px solid var(--color-border-primary)',
  borderRadius: tokens.radius.lg,
  marginBottom: tokens.spacing[12],
}

const anchorClass =
  'rounded-md outline-none transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent-primary)]'

/* ---------- helpers ---------- */

function renderParagraphs(block: string): React.ReactNode {
  return block.split('\n\n').map((p, i) => (
    <p key={i} style={i > 0 ? { marginTop: tokens.spacing[3] } : undefined}>
      {p}
    </p>
  ))
}

/** Fill `{name}` placeholders of a dictionary template. */
function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in values ? String(values[name]) : match
  )
}

/**
 * "Binance (Futures)" for `binance_futures`: a futures board is named after
 * the exchange alone, so the type is added to tell it from the same
 * exchange's spot board. Every other board's name already says what it is
 * ("Binance Spot", "Bitget CFD", "Binance Web3") and is used as it stands
 * (#1038: "Binance Spot (Spot)").
 */
function spotCheckSourceLabel(platform: string, t: (key: string) => string): string {
  const name = exchangeDisplayName(platform) ?? platform
  return platform.endsWith('_futures') ? `${name} (${t('exchangePageTypeFutures')})` : name
}

function renderList(block: string, style?: React.CSSProperties): React.ReactNode {
  return (
    <ul style={{ ...listStyle, ...style }}>
      {block
        .split('\n')
        .map((item) => item.trim())
        .filter(Boolean)
        .map((item, i) => (
          <li key={i} style={liStyle}>
            {item}
          </li>
        ))}
    </ul>
  )
}

function WeightBadge({ period, weight }: { period: string; weight: string }) {
  return (
    <div
      style={{
        padding: '8px 16px',
        borderRadius: tokens.radius.sm,
        background: 'var(--color-bg-tertiary)',
        border: '1px solid var(--color-border-primary)',
        fontSize: tokens.typography.fontSize.base,
        fontWeight: tokens.typography.fontWeight.medium,
        color: 'var(--color-text-primary)',
      }}
    >
      {period} <span style={{ color: 'var(--color-accent-primary)' }}>{weight}</span>
    </div>
  )
}

/* ---------- page ---------- */

export default function MethodologyPageClient() {
  const { t } = useLanguage()

  const jumpTo = useCallback((e: React.MouseEvent<HTMLAnchorElement>, id: string) => {
    e.preventDefault()
    const el = document.getElementById(id)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      if (typeof history !== 'undefined') history.replaceState(null, '', `#${id}`)
    }
  }, [])

  return (
    <div style={containerStyle}>
      <Text
        as="h1"
        size="4xl"
        weight="black"
        style={{ letterSpacing: '-0.02em', lineHeight: 1.15 }}
      >
        {t('methodologyTitle')}
      </Text>
      <p style={subtitleStyle}>{t('methodologySubtitle')}</p>

      {/* Key Points summary */}
      <div style={keyPointsBoxStyle}>
        <Text as="h2" size="md" weight="bold" style={{ marginBottom: tokens.spacing[3] }}>
          {t('legalKeyPoints')}
        </Text>
        <ul style={{ ...listStyle, marginTop: 0, ...bodyStyle }}>
          {KEY_POINT_KEYS.map((k) => (
            <li key={k} style={liStyle}>
              {t(k)}
            </li>
          ))}
        </ul>
      </div>

      {/* Table of contents */}
      <nav aria-label={t('legalOnThisPage')} style={tocBoxStyle}>
        <Text
          as="h2"
          size="base"
          weight="semibold"
          color="tertiary"
          style={{ marginBottom: tokens.spacing[3] }}
        >
          {t('legalOnThisPage')}
        </Text>
        <ol style={{ ...listStyle, marginTop: 0, ...bodyStyle, listStyleType: 'decimal' }}>
          {SECTIONS.map((s) => (
            <li key={s.id} style={liStyle}>
              <a
                href={`#${s.id}`}
                onClick={(e) => jumpTo(e, s.id)}
                className={anchorClass}
                style={tocLinkStyle}
              >
                {t(s.titleKey)}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      {/* Data Sources */}
      <section style={sectionStyle}>
        <Text as="h2" id="data-sources" size="2xl" weight="semibold" style={headingStyle}>
          {t('methodologySec1Title')}
        </Text>
        <div style={bodyStyle}>
          <p>{t('methodologySec1Intro')}</p>
          {renderList(t('methodologySec1List'))}
          <p style={{ marginTop: tokens.spacing[3] }}>{t('methodologySec1Outro')}</p>
        </div>
      </section>

      {/* Update Frequency */}
      <section style={sectionStyle}>
        <Text as="h2" id="update-frequency" size="2xl" weight="semibold" style={headingStyle}>
          {t('methodologySec2Title')}
        </Text>
        <div style={bodyStyle}>
          <div style={calloutStyle}>{renderList(t('methodologySec2List'), { marginTop: 0 })}</div>
        </div>
      </section>

      {/* Accuracy spot check (#954) — figures from docs/ACCURACY_SPOT_CHECK.md */}
      <section style={sectionStyle}>
        <Text as="h2" id="accuracy-check" size="2xl" weight="semibold" style={headingStyle}>
          {t('methodologyAccuracyTitle')}
        </Text>
        <div style={bodyStyle} data-testid="methodology-accuracy">
          <p>{t('methodologyAccuracyIntro')}</p>
          <p style={{ marginTop: tokens.spacing[3] }}>
            {fill(t('methodologyAccuracyDate'), {
              date: ACCURACY_SPOT_CHECK.date,
              sampled: ACCURACY_SPOT_CHECK.sampled,
              compared: ACCURACY_SPOT_CHECK.compared,
            })}
          </p>
          {renderList(
            // The unit-error line follows the recorded count, so a later check
            // that finds some cannot leave the page saying "none".
            `${fill(t(spotCheckUnitErrorKey(ACCURACY_SPOT_CHECK.unitErrors)), {
              unitErrors: ACCURACY_SPOT_CHECK.unitErrors,
            })}\n${fill(t('methodologyAccuracyList'), {
              signTraders: ACCURACY_SPOT_CHECK.oppositeSignTraders,
              roiMatch: spotCheckPercent(
                ACCURACY_SPOT_CHECK.roiMatched,
                ACCURACY_SPOT_CHECK.compared
              ),
              pnlMatch: spotCheckPercent(
                ACCURACY_SPOT_CHECK.pnlMatched,
                ACCURACY_SPOT_CHECK.compared
              ),
              roiMismatch: spotCheckPercentOneDecimal(
                ACCURACY_SPOT_CHECK.roiMismatched,
                ACCURACY_SPOT_CHECK.compared
              ),
              pnlMismatch: spotCheckPercentOneDecimal(
                ACCURACY_SPOT_CHECK.pnlMismatched,
                ACCURACY_SPOT_CHECK.compared
              ),
              maxMismatch: ACCURACY_SPOT_CHECK.maxMismatchPercent,
              gate: t(
                spotCheckMeetsGate(ACCURACY_SPOT_CHECK)
                  ? 'methodologyAccuracyGateMet'
                  : 'methodologyAccuracyGateNotMet'
              ),
              ageMin: ACCURACY_SPOT_CHECK.ageHours.min,
              ageMax: ACCURACY_SPOT_CHECK.ageHours.max,
              ageMedian: ACCURACY_SPOT_CHECK.ageHours.median,
              roiNotMismatch: spotCheckPercent(
                ACCURACY_SPOT_CHECK.roiNotMismatched,
                ACCURACY_SPOT_CHECK.compared
              ),
              pnlNotMismatch: spotCheckPercent(
                ACCURACY_SPOT_CHECK.pnlNotMismatched,
                ACCURACY_SPOT_CHECK.compared
              ),
            })}`
          )}
          {/* Separate lists: never one merged "sources checked" total. An empty
              list gets no line, so "could not be checked (0)" never shows. */}
          {(
            [
              ['methodologyAccuracyVerified', ACCURACY_SPOT_CHECK.verified],
              ['methodologyAccuracyPartial', ACCURACY_SPOT_CHECK.partial],
              ['methodologyAccuracyBoardVerified', ACCURACY_SPOT_CHECK.boardVerified],
              ['methodologyAccuracyUnverified', ACCURACY_SPOT_CHECK.unverified],
            ] as const
          )
            .filter(([, platforms]) => platforms.length > 0)
            .map(([key, platforms]) => (
              <p key={key} data-accuracy-group={key} style={{ marginTop: tokens.spacing[3] }}>
                {fill(t(key), {
                  count: platforms.length,
                  list: platforms
                    .map((platform) => spotCheckSourceLabel(platform, t))
                    .join(t('methodologyAccuracyListSeparator')),
                })}
              </p>
            ))}
          <p style={{ marginTop: tokens.spacing[3] }}>{t('methodologyAccuracyScope')}</p>
        </div>
      </section>

      {/* Arena Score Algorithm */}
      <section style={sectionStyle}>
        <Text as="h2" id="arena-score" size="2xl" weight="semibold" style={headingStyle}>
          {t('methodologySec3Title')}
        </Text>
        <div style={bodyStyle}>
          <p>{t('scoreV4Intro')}</p>

          <div style={formulaBoxStyle}>
            <div>
              <strong>{t('scoreV4Formula')}</strong>
            </div>
          </div>

          <p style={{ marginTop: tokens.spacing[4] }}>
            <strong>{t('scoreV4QualityTitle')}</strong>
          </p>
          <p style={{ marginTop: tokens.spacing[2] }}>{t('scoreV4QualityDesc')}</p>
          {renderList(
            [
              `${t('scoreV4DimPnl')} — ${ARENA_V4_CONFIG.W.pnl.toFixed(2)}`,
              `${t('scoreV4DimRoi')} — ${ARENA_V4_CONFIG.W.roi.toFixed(2)}`,
              `${t('scoreV4DimDrawdown')} — ${ARENA_V4_CONFIG.W.dd.toFixed(2)}`,
              `${t('scoreV4DimSharpe')} — ${ARENA_V4_CONFIG.W.sharpe.toFixed(2)}`,
              `${t('scoreV4DimConsistency')} — ${ARENA_V4_CONFIG.W.con.toFixed(2)}`,
            ].join('\n')
          )}

          <p style={{ marginTop: tokens.spacing[4] }}>
            <strong>{t('scoreV4ConfidenceTitle')}</strong>
          </p>
          <p style={{ marginTop: tokens.spacing[2] }}>{t('scoreV4ConfidenceDesc')}</p>

          <p style={{ marginTop: tokens.spacing[4] }}>
            <strong>{t('scoreV4DisplayTitle')}</strong>
          </p>
          <p style={{ marginTop: tokens.spacing[2] }}>{t('scoreV4DisplayDesc')}</p>
        </div>
      </section>

      {/* Time Windows */}
      <section style={sectionStyle}>
        <Text as="h2" id="time-windows" size="2xl" weight="semibold" style={headingStyle}>
          {t('methodologySec4Title')}
        </Text>
        <div style={bodyStyle}>
          <p>{t('methodologySec4Intro')}</p>
          <div style={badgeRowStyle}>
            <WeightBadge period="90D" weight={`${ARENA_CONFIG.OVERALL_WEIGHTS['90D'] * 100}%`} />
            <WeightBadge period="30D" weight={`${ARENA_CONFIG.OVERALL_WEIGHTS['30D'] * 100}%`} />
            <WeightBadge period="7D" weight={`${ARENA_CONFIG.OVERALL_WEIGHTS['7D'] * 100}%`} />
          </div>
          <p style={{ marginTop: tokens.spacing[4] }}>{t('methodologySec4Outro')}</p>
        </div>
      </section>

      {/* Cross-Exchange Normalization */}
      <section style={sectionStyle}>
        <Text as="h2" id="normalization" size="2xl" weight="semibold" style={headingStyle}>
          {t('methodologySec5Title')}
        </Text>
        <div style={bodyStyle}>
          <p>{t('methodologySec5Intro')}</p>
          {renderList(t('methodologySec5List'))}
          <p style={{ marginTop: tokens.spacing[3] }}>{t('methodologySec5Outro')}</p>
        </div>
      </section>

      {/* Anti-Gaming */}
      <section style={sectionStyle}>
        <Text as="h2" id="anti-gaming" size="2xl" weight="semibold" style={headingStyle}>
          {t('methodologySec6Title')}
        </Text>
        <div style={bodyStyle}>{renderList(t('methodologySec6List'))}</div>
      </section>

      {/* Data Limitations */}
      <section style={sectionStyle}>
        <Text as="h2" id="limitations" size="2xl" weight="semibold" style={headingStyle}>
          {t('methodologySec7Title')}
        </Text>
        <div style={bodyStyle}>
          <p>{t('methodologySec7Intro')}</p>
          {renderList(t('methodologySec7List'))}
        </div>
      </section>

      {/* FAQ */}
      <section style={sectionStyle}>
        <Text as="h2" id="faq" size="2xl" weight="semibold" style={headingStyle}>
          {t('methodologySec8Title')}
        </Text>
        <div style={bodyStyle}>
          {FAQ_KEYS.map((f) => (
            <div key={f.q} style={faqStyle}>
              <p
                style={{
                  fontWeight: tokens.typography.fontWeight.semibold,
                  color: 'var(--color-text-primary)',
                  marginBottom: tokens.spacing[2],
                }}
              >
                {t(f.q)}
              </p>
              <p style={{ margin: 0 }}>{t(f.a)}</p>
            </div>
          ))}
        </div>
      </section>

      <div
        style={{
          marginTop: tokens.spacing[16],
          paddingTop: tokens.spacing[6],
          borderTop: '1px solid var(--color-border-primary)',
        }}
      >
        <Link
          href="/"
          className={anchorClass}
          style={{
            ...tocLinkStyle,
            fontSize: tokens.typography.fontSize.base,
            fontWeight: tokens.typography.fontWeight.medium,
          }}
        >
          &larr; {t('methodologyBackRankings')}
        </Link>
      </div>
    </div>
  )
}
