'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { tokens } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { useAuthSession } from '@/lib/hooks/useAuthSession'
import ErrorState from '@/app/components/ui/ErrorState'
import { logger } from '@/lib/logger'
import { SectionCard } from './shared'
import SubscriptionManagement, { type SubscriptionInfo } from './SubscriptionManagement'

type LoadState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; tier: 'free' | 'pro'; subscription: SubscriptionInfo | null }

/**
 * Membership status + Stripe portal entry, moved here from the deleted
 * /user-center membership tab (#819).
 *
 * Only a persisted subscription row counts as a manageable subscription. The
 * /api/subscription route answers every signed-in viewer with a synthetic
 * default (no `cancelAtPeriodEnd` field) when no row exists — e.g. promo,
 * collectible-badge or admin grants — and portal buttons there would dead-end at /pricing.
 */
export function SubscriptionSection() {
  const { t } = useLanguage()
  const auth = useAuthSession()
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!auth.authChecked) return
    const controller = new AbortController()
    setState({ status: 'loading' })
    ;(async () => {
      try {
        const headers = await auth.getAuthHeadersAsync()
        const res = await fetch('/api/subscription', { headers, signal: controller.signal })
        if (!res.ok) throw new Error(`subscription request failed (${res.status})`)
        const body = (await res.json()) as { subscription?: Record<string, unknown> | null }
        if (controller.signal.aborted) return
        const raw = body?.subscription ?? null
        const tier = raw?.tier === 'pro' ? 'pro' : 'free'
        const hasRow = typeof raw?.cancelAtPeriodEnd === 'boolean'
        setState({
          status: 'ready',
          tier,
          subscription:
            raw && hasRow
              ? {
                  plan: typeof raw.plan === 'string' ? raw.plan : undefined,
                  currentPeriodEnd:
                    typeof raw.currentPeriodEnd === 'string' ? raw.currentPeriodEnd : undefined,
                  cancelAtPeriodEnd: raw.cancelAtPeriodEnd === true,
                }
              : null,
        })
      } catch (err) {
        if (controller.signal.aborted) return
        logger.error('Failed to load subscription for settings:', err)
        setState({ status: 'error' })
      }
    })()
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- viewer scope primitives own this request
  }, [auth.authChecked, auth.viewerKey, auth.sessionGeneration, auth.userId, attempt])

  const retry = useCallback(() => setAttempt((n) => n + 1), [])

  return (
    <SectionCard id="subscription" title={t('manageSubscription')}>
      {state.status === 'loading' && (
        <p style={{ margin: 0, color: tokens.colors.text.secondary }}>{t('loading')}</p>
      )}
      {state.status === 'error' && (
        <ErrorState description={t('loadFailedRetryShort')} retry={retry} variant="compact" />
      )}
      {state.status === 'ready' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.spacing[4] }}>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: tokens.spacing[3],
            }}
          >
            <span style={{ color: tokens.colors.text.primary }}>
              {t('currentPlan')}: {state.tier === 'pro' ? 'Pro' : t('pricingPlanFree')}
            </span>
            {!state.subscription && (
              <Link href="/pricing" style={{ color: tokens.colors.accent.brand }}>
                {t('proViewPlans')} →
              </Link>
            )}
          </div>
          {state.subscription && (
            <SubscriptionManagement
              subscription={state.subscription}
              getAuthHeadersAsync={auth.getAuthHeadersAsync}
              t={t}
            />
          )}
        </div>
      )}
    </SectionCard>
  )
}
