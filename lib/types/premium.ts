/**
 * 付费增值功能类型定义
 * 包含订阅计划、功能权限和 API 配额
 *
 * 核心付费价值：深度分析 + 数据透明
 *
 * 简化为双层会员体系：Free + Pro
 *
 * v2.0 精简版：核心功能包括
 * - trader_comparison: 交易员对比 (核心)
 * - score_breakdown: 评分详情 + 百分位 (核心)
 * - historical_data: 历史数据 90天→1年 (扩展)
 * - api_access: API 访问 (技术用户)
 *
 * 已移除/免费化的功能：
 * - category_ranking → 免费
 * - pro_badge → 免费彩蛋
 * - premium_groups → 暂时保留但弱化
 * - portfolio_suggestions → 下线（合规风险）
 * - custom_rankings → 合并到 advanced_filter
 * - export_data → 无限制
 * - trader_alerts / advanced_alerts / email/push_notifications → V1 未发布
 */

import { PRICING } from '@/lib/config/pricing'

// ============================================
// 订阅计划
// ============================================

// ============================================
// 限时促销开关（单一真相源 / single source of truth）
// ============================================

/**
 * PRO_FREE_PROMO — 限时促销：Pro 功能全员免费。
 *
 * This is the limited-time promotion flag. When `true`, every published Pro feature is
 * unlocked for everyone, on BOTH client and server:
 *   - server: `hasFeatureAccess()` / `getFeatureLimits()` below short-circuit to
 *     Pro access + Pro/unlimited limits, so all ~20 Pro API routes stop 403'ing.
 *   - client: `lib/premium/hooks.tsx` sets `BETA_PRO_FEATURES_FREE = PRO_FREE_PROMO`,
 *     so `useSubscription()` / `effectiveIsPremium` treat everyone as Pro and
 *     ProGate renders children ungated.
 *
 * ⚠️ ONE-LINE REVERT — set this to `false` to instantly restore the full paywall
 * everywhere (client UI gates + server 403s) and hide the promo banner. No other
 * edits needed. Checkout/subscribe keep working in both states — users CAN still
 * subscribe during the promo; they just don't need to.
 *
 * The value must be public because this module is imported by client components.
 * `NEXT_PUBLIC_PRO_FREE_PROMO` is replaced at build time in both client and
 * server bundles, so Preview can exercise the locked state without changing
 * Production. Missing means true, preserving the open-beta default.
 */
export const PRO_FREE_PROMO = process.env.NEXT_PUBLIC_PRO_FREE_PROMO !== 'false'

export type SubscriptionTier = 'free' | 'pro'

/** How the user obtained their subscription */
export type SubscriptionSource = 'stripe' | 'admin' | 'free'

/** 活跃订阅等级（不包含 free） */
export type ActiveSubscriptionTier = Exclude<SubscriptionTier, 'free'>

/**
 * 规范化订阅等级
 * 处理可能的无效值，返回有效的 SubscriptionTier
 */
export function normalizeSubscriptionTier(tier: string | null | undefined): SubscriptionTier {
  if (tier === 'pro') return 'pro'
  return 'free'
}

export interface SubscriptionPlan {
  id: SubscriptionTier
  name: string
  description: string
  price: {
    monthly: number
    yearly: number
    currency: string
  }
  features: PremiumFeature[]
  limits: FeatureLimits
  badge?: string
  recommended?: boolean
  highlights: string[] // 核心卖点
}

// ============================================
// 功能定义
// ============================================

export type PremiumFeatureId =
  | 'email_notifications' // 邮件通知
  | 'push_notifications' // 推送通知
  | 'portfolio_suggestions' // 跟单组合建议
  | 'trader_comparison' // 交易员对比报告
  | 'api_access' // API 接口访问
  | 'custom_rankings' // 自定义排行榜
  | 'export_data' // 数据导出
  | 'historical_data' // 历史数据访问
  | 'category_ranking' // 分类排行
  | 'trader_alerts' // legacy ID; unpublished during V1 verification
  | 'score_breakdown' // 评分详情
  | 'pro_badge' // Pro 徽章
  | 'advanced_filter' // 高级筛选
  | 'premium_groups' // Pro 专属群组
  | 'detailed_explanation' // 详细解释层（贡献拆解、变化归因、风险分解）
  | 'cross_exchange_compare' // 跨交易所对比
  | 'extended_snapshot_history' // 扩展快照历史
  | 'advanced_alerts' // legacy ID; unpublished during V1 verification

export interface PremiumFeature {
  id: PremiumFeatureId
  name: string
  description: string
  icon: string
  tier: SubscriptionTier[] // 哪些订阅等级包含此功能
  isCore?: boolean // 是否为核心卖点
}

export interface FeatureLimits {
  /** 每日 API 调用次数 */
  apiCallsPerDay: number
  /** 可关注的交易员数量 */
  followLimit: number
  /** 可创建的对比报告数量（每月） */
  comparisonReportsPerMonth: number
  /** 数据导出次数（每月） */
  exportsPerMonth: number
  /** 历史数据天数 */
  historicalDataDays: number
  /** 自定义排行榜数量 */
  customRankingsLimit: number
  /** 邮件通知额度（每月） */
  emailNotificationsPerMonth: number
  /** 跟单组合数量 */
  portfolioSuggestionsLimit: number
}

// ============================================
// 预定义计划
// ============================================

export const SUBSCRIPTION_PLANS: SubscriptionPlan[] = [
  {
    id: 'free',
    name: '免费版',
    description: '体验基础功能，了解平台价值',
    price: { monthly: 0, yearly: 0, currency: 'USD' },
    features: [],
    limits: {
      apiCallsPerDay: 0,
      followLimit: 10,
      comparisonReportsPerMonth: 0,
      exportsPerMonth: 0,
      historicalDataDays: 7,
      customRankingsLimit: 0,
      emailNotificationsPerMonth: 0,
      portfolioSuggestionsLimit: 0,
    },
    highlights: [
      '排行榜完整浏览',
      '分类排行（合约/现货/链上）', // v2.0: 免费化
      'Arena Score 子分数可见', // v2.0: 免费化
      '基础交易员详情',
      '社区参与',
      '关注 10 个交易员',
      '7 天历史数据',
    ],
  },
  {
    id: 'pro',
    name: 'Pro',
    description: '获取更深入的分析和交易员对比工具',
    price: { monthly: PRICING.monthly.price, yearly: PRICING.yearly.price, currency: 'USD' },
    features: [],
    limits: {
      apiCallsPerDay: 1000,
      followLimit: 100, // v2.0: 从 50 提升到 100
      comparisonReportsPerMonth: -1, // v2.0: 无限制（-1 表示无限）
      exportsPerMonth: -1, // v2.0: 无限制
      historicalDataDays: 365, // v2.0: 从 90 天扩展到 1 年
      customRankingsLimit: 10, // v2.0: 提升到 10
      emailNotificationsPerMonth: -1, // v2.0: 无限制
      portfolioSuggestionsLimit: 0, // v2.0: 已下线
    },
    badge: '推荐',
    recommended: true,
    highlights: [
      '交易员对比（无限制）',
      '评分详情 + 同类百分位',
      '1 年历史数据', // v2.0: 从 90 天扩展
      'API 访问',
      '关注 100 个交易员', // v2.0: 从 50 提升
    ],
  },
]

// ============================================
// 功能列表（v2.0 精简版 - 按核心价值排序）
// ============================================

export const PREMIUM_FEATURES: PremiumFeature[] = [
  // ========== 核心 Pro 功能 ==========

  // V1 未发布；保留 ID 以兼容现有调用方，但不授予任何 tier 访问权限。
  {
    id: 'trader_alerts',
    name: '交易员变动提醒',
    description: '暂不可用',
    icon: '',
    tier: [],
  },

  // 交易员对比
  {
    id: 'trader_comparison',
    name: '交易员对比',
    description: '最多 10 个交易员全维度对比分析',
    icon: '',
    tier: ['pro'],
    isCore: true,
  },

  // 评分详情 + 百分位（Pro 可见百分位，免费可见子分数）
  {
    id: 'score_breakdown',
    name: '评分详情',
    description: '查看 Arena Score 各项子分数和同类百分位排名',
    icon: '',
    tier: ['pro'],
    isCore: true,
  },

  // 历史数据（扩展到 1 年）
  {
    id: 'historical_data',
    name: '历史数据',
    description: '访问长达 1 年的历史绩效数据（免费版仅 7 天）',
    icon: '',
    tier: ['pro'],
  },

  // API 接口
  {
    id: 'api_access',
    name: 'API 接口',
    description: '程序化获取交易员数据，支持自定义监控',
    icon: '',
    tier: ['pro'],
  },

  // ========== 免费化/弱化的功能 ==========

  // 分类排行 - 改为免费
  {
    id: 'category_ranking',
    name: '分类排行',
    description: '按现货/合约/链上分类查看排行榜',
    icon: '',
    tier: ['free', 'pro'], // 改为免费可用
  },

  // 高级筛选（合并了 custom_rankings）
  {
    id: 'advanced_filter',
    name: '高级筛选',
    description: '多条件叠加筛选，保存筛选配置一键复用',
    icon: '',
    tier: ['pro'],
  },

  // 数据导出 - 改为无限制
  {
    id: 'export_data',
    name: '数据导出',
    description: '导出交易员数据为 CSV/Excel（无次数限制）',
    icon: '',
    tier: ['pro'],
  },

  // Pro 徽章 - 免费彩蛋
  {
    id: 'pro_badge',
    name: 'Pro 徽章',
    description: '主页头像显示 Pro 会员徽章（可在设置中关闭）',
    icon: '',
    tier: ['pro'],
  },

  // Pro 专属群组 - 保留但弱化
  {
    id: 'premium_groups',
    name: 'Pro 专属群组',
    description: '创建或加入会员专属群组',
    icon: '',
    tier: ['pro'],
  },

  // 新增 Pro 功能：数据追溯与快照
  {
    id: 'detailed_explanation',
    name: '详细解释层',
    description: '查看贡献拆解、变化归因、风险分解等深度分析',
    icon: '',
    tier: ['pro'],
    isCore: true,
  },
  {
    id: 'cross_exchange_compare',
    name: '跨交易所对比',
    description: '同一交易员在不同交易所的表现并排对比',
    icon: '',
    tier: ['pro'],
  },
  {
    id: 'extended_snapshot_history',
    name: '扩展快照历史',
    description: '保留90天完整快照历史（免费版仅7天）',
    icon: '',
    tier: ['pro'],
  },
  // V1 未发布；与 trader_alerts 使用同一类提醒概念。
  {
    id: 'advanced_alerts',
    name: '高级告警条件',
    description: '暂不可用',
    icon: '',
    tier: [],
  },

  // ========== 已下线/合并的功能 ==========

  // 交易员提醒邮件通知 - V1 未发布
  {
    id: 'email_notifications',
    name: '邮件通知',
    description: '暂不可用',
    icon: '',
    tier: [],
    isCore: false,
  },

  // 交易员提醒推送 - V1 未发布
  {
    id: 'push_notifications',
    name: '即时推送',
    description: '暂不可用',
    icon: '',
    tier: [],
    isCore: false,
  },

  // 自定义排行榜 - 合并到 advanced_filter
  {
    id: 'custom_rankings',
    name: '自定义排行榜',
    description: '已合并到高级筛选功能',
    icon: '',
    tier: ['pro'],
  },

  // 跟单组合建议 - 已下线（合规风险）
  {
    id: 'portfolio_suggestions',
    name: '跟单组合建议',
    description: '[OFFLINE] Feature discontinued - 因合规风险暂停服务',
    icon: '',
    tier: [], // 空数组 = 所有人都不可用
  },
]

// ============================================
// v2.0 核心功能快捷访问
// ============================================

/** 获取 v2.0 核心 Pro 功能 */
export function getCorePremiumFeatures(): PremiumFeature[] {
  const coreIds: PremiumFeatureId[] = [
    'trader_comparison',
    'score_breakdown',
    'historical_data',
    'api_access',
  ]
  return PREMIUM_FEATURES.filter((f) => coreIds.includes(f.id))
}

/** 检查功能是否已下线 */
export function isFeatureDeprecated(featureId: PremiumFeatureId): boolean {
  const feature = PREMIUM_FEATURES.find((f) => f.id === featureId)
  return feature ? feature.tier.length === 0 : true
}

// ============================================
// 工具函数
// ============================================

/**
 * 检查用户是否有某个功能的权限
 */
export function hasFeatureAccess(userTier: SubscriptionTier, featureId: PremiumFeatureId): boolean {
  // Trader alert delivery is intentionally unpublished in V1, even while the
  // broader Pro promotion is enabled.
  if (
    featureId === 'trader_alerts' ||
    featureId === 'advanced_alerts' ||
    featureId === 'email_notifications' ||
    featureId === 'push_notifications'
  ) {
    return false
  }
  // 限时促销：全员解锁所有 Pro 功能。这是所有 Pro 服务端路由的统一闸门 ——
  // 设 PRO_FREE_PROMO=false 立即在每条路由上恢复付费墙（无需逐路由改动）。
  if (PRO_FREE_PROMO) return true
  const feature = PREMIUM_FEATURES.find((f) => f.id === featureId)
  if (!feature) return false
  return feature.tier.includes(userTier)
}

/**
 * 获取用户的功能限制
 */
export function getFeatureLimits(tier: SubscriptionTier): FeatureLimits {
  // 限时促销：返回 Pro 等级额度，确保 per-feature 限额检查（API 配额、关注上限、
  // 历史数据天数等）不会卡住促销用户。PRO_FREE_PROMO=false 时回到真实 tier 额度。
  const effectiveTier: SubscriptionTier = PRO_FREE_PROMO ? 'pro' : tier
  const plan = SUBSCRIPTION_PLANS.find((p) => p.id === effectiveTier)
  return plan?.limits || SUBSCRIPTION_PLANS[0].limits
}

/**
 * 获取核心功能列表
 */
export function getCoreFeatures(): PremiumFeature[] {
  return PREMIUM_FEATURES.filter((f) => f.isCore)
}

/**
 * 获取某等级的新功能（相比上一等级）
 */
export function getNewFeaturesForTier(tier: SubscriptionTier): PremiumFeature[] {
  const tierOrder: SubscriptionTier[] = ['free', 'pro']
  const currentIndex = tierOrder.indexOf(tier)

  if (currentIndex <= 0) {
    return PREMIUM_FEATURES.filter((f) => f.tier.includes(tier))
  }

  const previousTier = tierOrder[currentIndex - 1]
  return PREMIUM_FEATURES.filter((f) => f.tier.includes(tier) && !f.tier.includes(previousTier))
}
