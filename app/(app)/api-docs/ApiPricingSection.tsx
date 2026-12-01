'use client'

// 2026-07-12 i18n:同 help/pricing 的 registerFullDict 模式(SSR 裸 key 防护),
// PLANS 移入组件用 t() 构造。付费档名用「API Starter / API Pro」，避免和 C 端 Pro 会员重名。
// API Pro 宣传的历史序列（History 端点暂不可用）与 Webhook 尚未开放，按钮标「即将推出」且不可结账。
import enFull from '@/lib/i18n/en'
import { registerFullDict } from '@/lib/i18n'
registerFullDict('en', enFull as unknown as Record<string, string>)

import { tokens } from '@/lib/design-tokens'
import { useApiCheckout } from '@/lib/hooks/useApiCheckout'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'

const card = {
  padding: tokens.spacing[5],
  borderRadius: tokens.radius.lg,
  background: 'var(--color-bg-secondary)',
  border: '1px solid var(--color-border-primary)',
} as const

/**
 * `starterCheckoutReady` is a server-computed boolean (Stripe runtime ready AND the
 * API Starter price configured). When false, Starter renders the same disabled
 * "coming soon" state as API Pro instead of a button that only returns 503 (#776).
 */
export function ApiPricingSection({ starterCheckoutReady }: { starterCheckoutReady: boolean }) {
  const { checkout, isLoading, error } = useApiCheckout()
  const { t } = useLanguage()

  const PLANS = [
    {
      name: 'Free',
      price: '$0',
      period: '',
      description: t('apiPlanFreeDesc'),
      limits: t('apiPlanFreeLimits'),
      features: [t('apiPlanFreeF1'), t('apiPlanFreeF2'), t('apiPlanFreeF3'), t('apiPlanFreeF4')],
      cta: t('apiPlanFreeCta'),
      plan: null as null | 'starter' | 'pro',
      highlighted: false,
      comingSoon: false,
      comingSoonNote: '',
    },
    {
      name: t('apiPlanStarterName'),
      price: '$49',
      period: '/mo',
      description: t('apiPlanStarterDesc'),
      limits: t('apiPlanStarterLimits'),
      features: [
        t('apiPlanStarterF1'),
        t('apiPlanStarterF2'),
        t('apiPlanStarterF3'),
        t('apiPlanStarterF4'),
        t('apiPlanStarterF5'),
      ],
      cta: t('apiPlanStarterCta'),
      plan: 'starter' as null | 'starter' | 'pro',
      highlighted: true,
      comingSoon: !starterCheckoutReady,
      comingSoonNote: t('paymentSystemComingSoon'),
    },
    {
      name: t('apiPlanProName'),
      price: '$199',
      period: '/mo',
      description: t('apiPlanProDesc'),
      limits: t('apiPlanProLimits'),
      features: [
        t('apiPlanProF1'),
        t('apiPlanProF2'),
        t('apiPlanProF3'),
        t('apiPlanProF4'),
        t('apiPlanProF5'),
      ],
      cta: t('apiPlanProCta'),
      plan: 'pro' as null | 'starter' | 'pro',
      highlighted: false,
      comingSoon: true,
      comingSoonNote: t('apiPlanProComingSoonNote'),
    },
  ]

  return (
    <section style={{ marginBottom: tokens.spacing[10] }}>
      <h2
        style={{
          fontSize: tokens.typography.fontSize.xl,
          fontWeight: 700,
          marginBottom: tokens.spacing[5],
          textAlign: 'center',
        }}
      >
        {t('apiPricingTitle')}
      </h2>
      <div
        style={{
          display: 'grid',
          // 手机端单列堆叠；三列需要每卡至少 220px，避免中文一字一行竖排
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: tokens.spacing[4],
        }}
      >
        {PLANS.map((plan) => (
          <div
            key={plan.name}
            style={{
              ...card,
              display: 'flex',
              flexDirection: 'column',
              border: plan.highlighted
                ? '2px solid var(--color-brand)'
                : '1px solid var(--color-border-primary)',
            }}
          >
            <div style={{ marginBottom: tokens.spacing[4] }}>
              <div
                style={{
                  fontSize: tokens.typography.fontSize.sm,
                  fontWeight: 600,
                  color: plan.highlighted
                    ? 'var(--color-brand-text)'
                    : 'var(--color-text-secondary)',
                  marginBottom: tokens.spacing[1],
                }}
              >
                {plan.name}
              </div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 2 }}>
                <span style={{ fontSize: tokens.typography.fontSize['2xl'], fontWeight: 800 }}>
                  {plan.price}
                </span>
                {plan.period && (
                  <span
                    style={{
                      fontSize: tokens.typography.fontSize.sm,
                      color: 'var(--color-text-tertiary)',
                    }}
                  >
                    {plan.period}
                  </span>
                )}
              </div>
              <p
                style={{
                  fontSize: tokens.typography.fontSize.xs,
                  color: 'var(--color-text-secondary)',
                  marginTop: tokens.spacing[1],
                }}
              >
                {plan.description}
              </p>
            </div>

            <div
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: 'var(--color-text-secondary)',
                marginBottom: tokens.spacing[2],
              }}
            >
              {plan.limits}
            </div>

            <ul
              style={{
                listStyle: 'none',
                padding: 0,
                margin: 0,
                flex: 1,
                marginBottom: tokens.spacing[4],
              }}
            >
              {plan.features.map((f) => (
                <li
                  key={f}
                  style={{
                    fontSize: 13,
                    color: 'var(--color-text-secondary)',
                    padding: '4px 0',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                  }}
                >
                  <span style={{ color: 'var(--color-accent-success)', fontSize: 14 }}>
                    &#10003;
                  </span>
                  {f}
                </li>
              ))}
            </ul>

            {plan.comingSoon ? (
              <div>
                <button
                  type="button"
                  disabled
                  aria-disabled="true"
                  style={{
                    display: 'block',
                    width: '100%',
                    textAlign: 'center',
                    padding: '10px 0',
                    borderRadius: tokens.radius.md,
                    background: 'var(--color-bg-tertiary)',
                    color: 'var(--color-text-tertiary)',
                    fontSize: tokens.typography.fontSize.base,
                    fontWeight: tokens.typography.fontWeight.semibold,
                    border: '1px dashed var(--color-border-primary)',
                    cursor: 'not-allowed',
                  }}
                >
                  {t('comingSoon')}
                </button>
                <p
                  style={{
                    fontSize: tokens.typography.fontSize.xs,
                    color: 'var(--color-text-tertiary)',
                    marginTop: tokens.spacing[2],
                    textAlign: 'center',
                  }}
                >
                  {plan.comingSoonNote}
                </p>
              </div>
            ) : plan.plan ? (
              <button
                onClick={() => checkout(plan.plan!)}
                disabled={isLoading}
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'center',
                  padding: '10px 0',
                  borderRadius: tokens.radius.md,
                  background: plan.highlighted
                    ? 'var(--color-brand-deep)'
                    : 'var(--color-bg-tertiary)',
                  color: plan.highlighted ? '#fff' : 'var(--color-text-primary)',
                  fontSize: 14,
                  fontWeight: 600,
                  border: plan.highlighted ? 'none' : '1px solid var(--color-border-primary)',
                  cursor: isLoading ? 'wait' : 'pointer',
                  opacity: isLoading ? 0.7 : 1,
                }}
              >
                {isLoading ? t('loading') : plan.cta}
              </button>
            ) : (
              <a
                href="#endpoints"
                style={{
                  display: 'block',
                  textAlign: 'center',
                  padding: '10px 0',
                  borderRadius: tokens.radius.md,
                  background: 'var(--color-bg-tertiary)',
                  color: 'var(--color-text-primary)',
                  fontSize: 14,
                  fontWeight: 600,
                  textDecoration: 'none',
                  border: '1px solid var(--color-border-primary)',
                }}
              >
                {plan.cta}
              </a>
            )}
          </div>
        ))}
      </div>
      {error && (
        <p
          style={{
            marginTop: tokens.spacing[3],
            fontSize: 13,
            color: 'var(--color-accent-danger)',
            textAlign: 'center',
          }}
        >
          {error}
        </p>
      )}
    </section>
  )
}
