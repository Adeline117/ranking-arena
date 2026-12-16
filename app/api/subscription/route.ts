/**
 * 订阅状态���询 API
 * 获取当前用户的订阅信息
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api/middleware'
import type { UserSubscription } from '@/lib/premium'
import { createLogger } from '@/lib/utils/logger'
import { isExpiredLocalGrant, profileGrantsPro } from '@/lib/premium/local-grant-expiry'
import { tierFromSubscriptionRow } from '@/lib/premium/resolve-server-tier'

export const dynamic = 'force-dynamic'

const logger = createLogger('subscription-api')

export const GET = withAuth(
  async ({ user, supabase }) => {
    // 查询订阅信息 + 关注数并行
    const [subResult, followsResult] = await Promise.all([
      supabase
        .from('subscriptions')
        .select(
          'user_id, tier, status, plan, created_at, current_period_start, current_period_end, cancel_at_period_end, stripe_subscription_id, stripe_customer_id, api_calls_today, comparison_reports_this_month, exports_this_month'
        )
        .eq('user_id', user.id)
        .in('status', ['active', 'trialing'])
        .maybeSingle(),
      // KEEP 'exact' — this count is compared against the user's Pro
      // tier follow limit (billing enforcement). Scoped to one user
      // via (user_id) index -> cheap. Must be accurate to block the
      // (limit+1)th follow attempt.
      supabase
        .from('trader_follows')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user.id),
    ])

    if (subResult.error) {
      // Do not answer "free" on a read failure: that silently downgrades a
      // paying user. Every client caller falls back to its own direct read on
      // a non-OK response, and no tier cookie is written.
      logger.error('Subscription query failed', { error: subResult.error, userId: user.id })
      return NextResponse.json(
        { error: 'Subscription status temporarily unavailable' },
        { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
      )
    }

    // A local (non-Stripe) grant whose period has ended no longer counts; it
    // is handled exactly like "no subscription row" below.
    const afterExpiredLocalGrant = isExpiredLocalGrant(subResult.data)
    const subscription = afterExpiredLocalGrant ? null : subResult.data

    const currentFollows = followsResult.count || 0
    const currentCustomRankings = 0

    // 确定 tier
    let tier: 'free' | 'pro' = 'free'
    if (!subscription) {
      const { data: profile } = await supabase
        .from('user_profiles')
        .select('subscription_tier, pro_plan')
        .eq('id', user.id)
        .maybeSingle()

      if (profileGrantsPro(profile, { afterExpiredLocalGrant })) {
        tier = 'pro'
        logger.warn('User has pro tier in profile but no active subscription record', {
          userId: user.id,
        })
      }
    } else {
      tier = tierFromSubscriptionRow(subscription.tier)
    }

    // Set tier hint cookie so PremiumProvider can skip the idle-callback delay.
    // HttpOnly=false so client JS can read it. SameSite=Lax for CSRF safety.
    // Max-Age=30 days. This is a HINT — the full subscription loads in background.
    const tierCookie = `arena_tier=${tier}; Path=/; SameSite=Lax; Max-Age=${30 * 86400}`

    // 免费用户默认值。2026-07-11:早退条件从 (!sub && tier==='free') 收紧为
    // !sub —— profile 回退判出 pro 但无订阅行的用户(NFT/admin 授予/清理残留)
    // 此前穿透到 `const sub = subscription!` null 解引用 500。
    if (!subscription) {
      const defaultSubscription: UserSubscription = {
        userId: user.id,
        // Same tier as the cookie: a profile-only Pro grant (NFT/admin) used to
        // come back as tier 'free' here while the cookie said 'pro'.
        tier,
        status: 'active',
        startDate: new Date().toISOString(),
        endDate: null,
        trialEndDate: null,
        autoRenew: false,
        usage: {
          apiCallsToday: 0,
          comparisonReportsThisMonth: 0,
          exportsThisMonth: 0,
          currentFollows,
          currentCustomRankings,
        },
      }
      const res = NextResponse.json({ subscription: defaultSubscription })
      res.headers.set('Set-Cookie', tierCookie)
      res.headers.set('Cache-Control', 'private, no-store')
      return res
    }

    const sub = subscription!
    const userSubscription: UserSubscription = {
      userId: sub.user_id,
      // Same normalized tier as the cookie (a legacy 'elite' row is Pro).
      tier,
      // The query only admits active/trialing rows.
      status: sub.status === 'trialing' ? 'trialing' : 'active',
      startDate: sub.created_at || sub.current_period_start || new Date().toISOString(),
      endDate: sub.current_period_end,
      trialEndDate: null,
      autoRenew: sub.status === 'active' && !sub.cancel_at_period_end,
      paymentMethod: sub.stripe_subscription_id ? 'stripe' : undefined,
      usage: {
        apiCallsToday: sub.api_calls_today || 0,
        comparisonReportsThisMonth: sub.comparison_reports_this_month || 0,
        exportsThisMonth: sub.exports_this_month || 0,
        currentFollows,
        currentCustomRankings,
      },
    }

    // Include additional fields needed by the membership UI
    const res = NextResponse.json({
      subscription: {
        ...userSubscription,
        plan: sub.plan || undefined,
        currentPeriodEnd: sub.current_period_end || undefined,
        cancelAtPeriodEnd: sub.cancel_at_period_end || false,
      },
    })
    res.headers.set('Set-Cookie', tierCookie)
    res.headers.set('Cache-Control', 'private, no-store')
    return res
  },
  { name: 'subscription', rateLimit: 'authenticated' }
)
