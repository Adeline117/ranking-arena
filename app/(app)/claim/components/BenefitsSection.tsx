'use client'

import { tokens } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { Box, Text } from '@/app/components/base'

export function BenefitsSection() {
  const { t } = useLanguage()
  // #874: one drawn check mark for every item instead of four unrelated emoji.
  const benefits = [
    t('claimPageBenefitVerified'),
    t('claimPageBenefitEdit'),
    t('claimPageBenefitStandout'),
    t('claimPageBenefitPriority'),
  ]

  return (
    <Box
      style={{
        display: 'grid',
        // Two columns on desktop (2 + 2, not 3 + 1), one on a phone.
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
        maxWidth: 760,
        marginInline: 'auto',
        gap: tokens.spacing[4],
        marginBottom: tokens.spacing[8],
      }}
    >
      {benefits.map((text, i) => (
        <Box
          key={i}
          style={{
            padding: tokens.spacing[5],
            backgroundColor: tokens.colors.bg.secondary,
            borderRadius: tokens.radius.lg,
            border: `1px solid ${tokens.colors.border.primary}`,
            display: 'flex',
            alignItems: 'center',
            gap: tokens.spacing[3],
          }}
        >
          <svg
            width={20}
            height={20}
            viewBox="0 0 24 24"
            fill="none"
            stroke={tokens.colors.accent.success}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            style={{ flexShrink: 0 }}
          >
            <path d="M20 6 9 17l-5-5" />
          </svg>
          <Text
            style={{
              fontSize: tokens.typography.fontSize.md,
              color: tokens.colors.text.primary,
              lineHeight: 1.5,
            }}
          >
            {text}
          </Text>
        </Box>
      ))}
    </Box>
  )
}
