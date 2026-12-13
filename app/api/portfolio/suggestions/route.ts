/**
 * 跟单组合建议 API
 * GET /api/portfolio/suggestions - 获取组合建议
 */

import { NextRequest, NextResponse } from 'next/server'
import {
  getSupabaseAdmin,
  getAuthUser,
  success,
  handleError,
  validateEnum,
  checkRateLimit,
  RateLimitPresets,
} from '@/lib/api'
import { getLeaderboard } from '@/lib/data/unified'
import {
  countTradersMissingRiskData,
  generatePortfolioSuggestion,
  generateAllPortfolioSuggestions,
  type RiskPreference,
  type TraderForPortfolio,
} from '@/lib/utils/portfolio-builder'
import { getFeatureLimits, type SubscriptionTier } from '@/lib/types/premium'
import { resolveServerTier } from '@/lib/premium/resolve-server-tier'
import _logger from '@/lib/logger'

export const dynamic = 'force-dynamic'

/**
 * GET /api/portfolio/suggestions
 * 获取跟单组合建议
 */
export async function GET(request: NextRequest) {
  const rateLimitResponse = await checkRateLimit(request, RateLimitPresets.read)
  if (rateLimitResponse) return rateLimitResponse

  try {
    const supabase = getSupabaseAdmin()
    const { searchParams } = new URL(request.url)

    // 获取风险偏好参数
    const preferenceParam = searchParams.get('preference')
    const preference = validateEnum(preferenceParam, [
      'conservative',
      'balanced',
      'aggressive',
    ] as const)

    // 获取当前用户（检查权限）
    const user = await getAuthUser(request)

    // 获取用户订阅信息
    let userTier: SubscriptionTier = 'free'
    if (user) {
      const tierResult = await resolveServerTier(supabase, user.id)
      if (!tierResult.ok) {
        return NextResponse.json(
          { ok: false, message: 'Subscription status temporarily unavailable' },
          { status: 503 }
        )
      }
      userTier = tierResult.tier
    }

    // 检查权限
    const limits = getFeatureLimits(userTier)
    if (limits.portfolioSuggestionsLimit === 0) {
      return NextResponse.json(
        {
          ok: false,
          message: 'Portfolio suggestions require Pro or higher',
          upgrade_required: true,
        },
        { status: 403 }
      )
    }

    // 获取交易员数据 via unified getLeaderboard
    const { traders: leaderboardTraders } = await getLeaderboard(supabase, {
      period: '90D',
      limit: 200,
      sortBy: 'roi',
      excludeOutliers: true,
      // Explicit (#728): suggestions weigh arena_score and money across traders,
      // so they come from one rank board, the dollar board (also the default).
      board: 'usd',
    })

    // Filter to positive ROI traders only
    const filteredTraders = leaderboardTraders.filter((t) => (t.roi ?? 0) >= 10)

    if (filteredTraders.length < 10) {
      return success({
        suggestions: [],
        message: 'Insufficient trader data to generate portfolio suggestions',
      })
    }

    // Map unified traders to TraderForPortfolio format
    const traders: TraderForPortfolio[] = filteredTraders.map((t) => {
      return {
        trader_id: t.traderKey,
        source: t.platform,
        handle: t.handle || t.traderKey,
        roi: t.roi ?? 0,
        max_drawdown: t.maxDrawdown,
        win_rate: t.winRate,
        arena_score: t.arenaScore != null ? Math.round(t.arenaScore) : 0,
        followers: t.followers || 0,
        source_type: t.platform.includes('spot')
          ? ('spot' as const)
          : t.platform.includes('web3')
            ? ('web3' as const)
            : ('futures' as const),
      }
    })

    // 生成建议
    let suggestions
    if (preference) {
      const suggestion = generatePortfolioSuggestion(traders, preference as RiskPreference)
      suggestions = suggestion ? [suggestion] : []
    } else {
      suggestions = generateAllPortfolioSuggestions(traders)
    }

    // Traders without usable risk data are excluded from every portfolio. Say
    // how many, so the exclusion is visible instead of silent.
    const missingRiskData = countTradersMissingRiskData(traders)

    return success({
      suggestions,
      trader_pool_size: traders.length,
      excluded_missing_risk_data: missingRiskData,
      ...(missingRiskData > 0
        ? {
            excluded_note: `${missingRiskData} trader(s) lack risk data (drawdown or win rate) and were not considered.`,
          }
        : {}),
      generated_at: new Date().toISOString(),
    })
  } catch (error: unknown) {
    return handleError(error, 'portfolio suggestions')
  }
}
