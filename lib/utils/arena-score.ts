import { round2 } from '@/lib/utils/currency'

/**
 * Arena Score V3 计算模块
 *
 * 评分结构：收益分（0-60）+ PnL 分（0-40）= 总分（0-100）
 *
 * V3 变更：移除回撤分和稳定分，只保留 ROI 和 PnL 两个维度。
 * PnL 参数重新标定，基于真实数据分布（中位数对应约13分）。
 *
 * 目标分布：
 * - 中位数交易员：~30 分（7D）/ ~25 分（30D/90D）
 * - p75：~60 分
 * - p90：~80 分
 * - 顶尖 p99：~95-100 分
 */

// ============================================
// 类型定义
// ============================================

export type Period = '7D' | '30D' | '90D'

/**
 * 分数置信度：标记计算时数据的完整程度
 * - 'full': win_rate 和 max_drawdown 都有真实数据
 * - 'partial': 其中一项缺失，使用了默认中位值
 * - 'minimal': 两项都缺失，使用了默认中位值
 */
export type ScoreConfidence = 'full' | 'partial' | 'minimal'

/** @deprecated Use UnifiedTrader from '@/lib/types/unified-trader' for application code */
export interface TraderScoreInput {
  roi: number // ROI（百分比，如 25% = 25）
  pnl: number | null // 已实现盈亏（USD），null = 未知（得分按 0 处理）
  maxDrawdown: number | null // 最大回撤（百分比，如 20% = 20）
  winRate: number | null // 胜率（百分比，如 60% = 60）
  source?: string // 数据来源（用于 trust weight）
}

export interface ArenaScoreResult {
  totalScore: number // 总分 (0-100)
  returnScore: number // 收益分 (0-60)
  pnlScore: number // PnL 分 (0-40)
  drawdownScore: number // 回撤分 (V3已移除, 恒为0)
  stabilityScore: number // 稳定分 (V3已移除, 恒为0)
  scoreConfidence: ScoreConfidence // 数据完整性标记
}

export interface OverallScoreInput {
  score7d: number | null
  score30d: number | null
  score90d: number | null
}

// ============================================
// 配置参数
// ============================================

export const ARENA_CONFIG = {
  // 评分参数
  // 注：tanh 系数越小，曲线越平缓，高收益者分数压缩更明显
  PARAMS: {
    '7D': {
      tanhCoeff: 0.08, // tanh 系数（从 0.12 降低，减少满分）
      roiExponent: 1.8, // ROI 指数
      mddThreshold: 15, // 回撤阈值（百分比）
      winRateCap: 62, // 胜率满分线（百分比）
    },
    '30D': {
      tanhCoeff: 0.15, // tanh 系数（从 0.22 降低，减少满分）
      roiExponent: 1.6,
      mddThreshold: 30,
      winRateCap: 68,
    },
    '90D': {
      tanhCoeff: 0.18, // 保持不变
      roiExponent: 1.6,
      mddThreshold: 40,
      winRateCap: 70,
    },
  },

  // 稳定性计算的基线胜率
  WIN_RATE_BASELINE: 45,

  // PnL 评分参数（V3: 基于真实数据分布标定，中位数≈13分，p90≈35分）
  PNL_PARAMS: {
    '7D': { base: 300, coeff: 0.42 },
    '30D': { base: 600, coeff: 0.3 },
    '90D': { base: 650, coeff: 0.27 },
  },

  // 分数权重（V3：只保留 ROI + PnL，总分 100）
  MAX_RETURN_SCORE: 60,
  MAX_PNL_SCORE: 40,
  MAX_DRAWDOWN_SCORE: 0, // V3 已移除
  MAX_STABILITY_SCORE: 0, // V3 已移除

  // 总体分数权重
  OVERALL_WEIGHTS: {
    '90D': 0.7,
    '30D': 0.25,
    '7D': 0.05,
  },

  // 缺失数据默认中位值
  DEFAULTS: {
    WIN_RATE: 50, // 中位胜率（%）
    MAX_DRAWDOWN: -20, // 中位最大回撤（%）
  },

  // ROI 合理性上限（超过此值的 ROI 会被 cap）
  // 防止异常高 ROI（如 Hyperliquid 百万级%）垄断排行榜
  ROI_CAP: 10000, // 10000% = 100x，超过此值 ROI 按 10000% 计算 score

  // 数据完整性惩罚乘数（应用于总分）
  // 'full': 所有字段完整 → 1.0（无惩罚）
  // 'partial': 缺少 win_rate 或 max_drawdown → 0.92
  // 'minimal': 两者都缺 → 0.80
  CONFIDENCE_MULTIPLIER: {
    full: 1.0,
    partial: 0.92,
    minimal: 0.8,
  },

  // 缺失数据惩罚
  MISSING_90D_PENALTY: 0.85,
  ONLY_7D_PENALTY: 0.7,

  // 动量因子参数
  MOMENTUM_MAX_BONUS: 2.5, // 最大加分（7D远超30D时）
  MOMENTUM_MAX_PENALTY: 1, // 最大扣分（7D远低于30D时）

  // === 排行榜稳定性参数 ===

  // 置信度防抖：数据完整度变化后缓冲 2 小时
  CONFIDENCE_DEBOUNCE_HOURS: 2,
} as const

// ============================================
// 工具函数
// ============================================

/**
 * Wilson Score Lower Bound — penalizes small sample sizes.
 * Used instead of raw confidence multiplier tiers for more granular
 * confidence scoring based on data completeness.
 * Reference: https://www.evanmiller.org/how-not-to-sort-by-average-rating.html
 *
 * @param positiveSignals Number of available (non-null) metrics
 * @param totalSignals Total possible metrics
 * @param z Z-score for confidence interval (default 1.96 = 95%)
 */
export function wilsonLowerBound(
  positiveSignals: number,
  totalSignals: number,
  z: number = 1.96
): number {
  if (totalSignals === 0) return 0
  const phat = positiveSignals / totalSignals
  const denominator = 1 + (z * z) / totalSignals
  const centre = phat + (z * z) / (2 * totalSignals)
  const spread = z * Math.sqrt((phat * (1 - phat) + (z * z) / (4 * totalSignals)) / totalSignals)
  return (centre - spread) / denominator
}

/**
 * Compute Wilson-based confidence multiplier from metric availability.
 * Replaces the hard-coded CONFIDENCE_MULTIPLIER tiers with a smooth curve.
 *
 * Checks 5 signals: roi, pnl, maxDrawdown, winRate, sharpeRatio.
 * Output range: [0.3, 1.0] — never fully zeros out a score.
 */
export function wilsonConfidenceMultiplier(
  roi: number | null | undefined,
  pnl: number | null | undefined,
  maxDrawdown: number | null | undefined,
  winRate: number | null | undefined,
  sharpeRatio: number | null | undefined
): number {
  const signals = [roi, pnl, maxDrawdown, winRate, sharpeRatio]
  const available = signals.filter((v) => v != null).length
  const wilson = wilsonLowerBound(available, 5, 1.96)
  // Blend: minimum 0.3 (never fully zero out), max 1.0
  return 0.3 + 0.7 * wilson
}

/**
 * 将值限制在 [min, max] 范围内
 */
export function clip(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/**
 * 安全的自然对数，处理负数和零
 * ln(1 + x)，当 x <= -1 时返回 0
 */
export function safeLog1p(x: number): number {
  if (x <= -1) return 0
  return Math.log(1 + x)
}

/**
 * 获取时间段天数
 */
function getPeriodDays(period: Period): number {
  switch (period) {
    case '7D':
      return 7
    case '30D':
      return 30
    case '90D':
      return 90
  }
}

// ============================================
// 核心计算函数
// ============================================

/**
 * 计算 ROI 强度
 * I_d = (365 / d) * ln(1 + ROI_d)
 *
 * @param roi ROI 百分比（如 25 表示 25%）
 * @param period 时间段
 */
export function calculateRoiIntensity(roi: number, period: Period): number {
  const days = getPeriodDays(period)
  const roiDecimal = roi / 100 // 转换为小数
  return (365 / days) * safeLog1p(roiDecimal)
}

/**
 * 计算收益分 (0-60)
 * ReturnScore = 60 * tanh(coeff * I)^exponent
 *
 * ROI 会被 cap 到 ARENA_CONFIG.ROI_CAP 以防止异常值
 * （如 Hyperliquid 百万级 ROI）垄断排行榜。
 *
 * @param roi ROI 百分比
 * @param period 时间段
 */
export function calculateReturnScore(roi: number | bigint, period: Period): number {
  const r = Number(roi) // Guard BigInt from Supabase
  if (!Number.isFinite(r)) return 0
  const params = ARENA_CONFIG.PARAMS[period]

  // Cap ROI to prevent extreme values from dominating
  const cappedRoi = Math.min(r, ARENA_CONFIG.ROI_CAP)

  const intensity = calculateRoiIntensity(cappedRoi, period)

  // R0 = tanh(coeff * I)
  const r0 = Math.tanh(params.tanhCoeff * intensity)

  // ReturnScore = 70 * R0^exponent
  // 只有正收益才有正分数
  if (r0 <= 0) return 0

  const score = ARENA_CONFIG.MAX_RETURN_SCORE * Math.pow(r0, params.roiExponent)
  return clip(score, 0, ARENA_CONFIG.MAX_RETURN_SCORE)
}

/**
 * 计算回撤分 (0-8)
 * DrawdownScore = 8 * clip(1 - MDD/阈值, 0, 1)
 *
 * @param maxDrawdown 最大回撤百分比（如 20 表示 20%）
 * @param period 时间段
 */
export function calculateDrawdownScore(maxDrawdown: number | null, period: Period): number {
  // 缺失或 0 时使用默认中位值（-20%）
  // DD=0 不代表零回撤，通常是数据缺失被存为 0，不应获得满分
  const effectiveMdd =
    maxDrawdown === null || maxDrawdown === undefined || maxDrawdown === 0
      ? ARENA_CONFIG.DEFAULTS.MAX_DRAWDOWN
      : maxDrawdown

  // 归一化：如果 |maxDrawdown| <= 1，认为是小数格式（0.20），需要转换为百分比（20）
  const mddAbs = Math.abs(effectiveMdd)
  const normalizedMdd = mddAbs <= 1 ? mddAbs * 100 : mddAbs

  const threshold = ARENA_CONFIG.PARAMS[period].mddThreshold
  const score = ARENA_CONFIG.MAX_DRAWDOWN_SCORE * clip(1 - normalizedMdd / threshold, 0, 1)
  return clip(score, 0, ARENA_CONFIG.MAX_DRAWDOWN_SCORE)
}

/**
 * 计算稳定分 (0-7)
 * StabilityScore = 7 * clip((WinRate - 0.45) / (上限 - 0.45), 0, 1)
 *
 * @param winRate 胜率百分比（如 60 表示 60%）
 * @param period 时间段
 */
export function calculateStabilityScore(winRate: number | null, period: Period): number {
  // 缺失时使用默认中位值（50%）而非给予固定中等分数
  const effectiveWinRate =
    winRate === null || winRate === undefined ? ARENA_CONFIG.DEFAULTS.WIN_RATE : winRate

  // 归一化：如果 winRate <= 1，认为是小数格式（0.60），需要转换为百分比（60）
  const normalizedWinRate =
    effectiveWinRate <= 1 && effectiveWinRate >= 0 ? effectiveWinRate * 100 : effectiveWinRate

  const cap = ARENA_CONFIG.PARAMS[period].winRateCap
  const baseline = ARENA_CONFIG.WIN_RATE_BASELINE

  const score =
    ARENA_CONFIG.MAX_STABILITY_SCORE * clip((normalizedWinRate - baseline) / (cap - baseline), 0, 1)
  return clip(score, 0, ARENA_CONFIG.MAX_STABILITY_SCORE)
}

/**
 * 计算 PnL 分 (0-40)
 * PnlScore = 40 * clip(tanh(coeff * ln(1 + pnl / base)), 0, 1)
 *
 * 使用 log-tanh 压缩：
 * - 小额 PnL（$1K）获得少量分数
 * - 大额 PnL（$100K+）获得高分但有递减效应
 * - 负 PnL 或缺失 PnL → 0 分
 *
 * @param pnl 已实现盈亏（USD）
 * @param period 时间段
 */
export function calculatePnlScore(pnl: number | bigint | null, period: Period): number {
  const p = Number(pnl) // Guard BigInt from Supabase
  if (pnl === null || pnl === undefined || !Number.isFinite(p) || p <= 0) return 0

  const params = ARENA_CONFIG.PNL_PARAMS[period]
  const logArg = 1 + p / params.base
  if (logArg <= 0) return 0

  const score = ARENA_CONFIG.MAX_PNL_SCORE * Math.tanh(params.coeff * Math.log(logArg))
  return clip(score, 0, ARENA_CONFIG.MAX_PNL_SCORE)
}

/**
 * 置信度防抖：数据完整度变化后缓冲一段时间
 *
 * 当 MDD/WR 间歇性从有变无时，不立即降低置信度乘数，
 * 给 CONFIDENCE_DEBOUNCE_HOURS 小时缓冲。
 *
 * @param currentConfidence 当前置信度
 * @param fullConfidenceAt 上次 full 置信度时间（ISO string）
 * @param debounceHours 缓冲小时数（默认 8）
 */
export function debouncedConfidence(
  currentConfidence: ScoreConfidence,
  fullConfidenceAt: string | null | undefined,
  debounceHours: number = ARENA_CONFIG.CONFIDENCE_DEBOUNCE_HOURS
): ScoreConfidence {
  if (currentConfidence === 'full') return 'full'
  if (!fullConfidenceAt) return currentConfidence

  const elapsed = Date.now() - new Date(fullConfidenceAt).getTime()
  if (elapsed < debounceHours * 3600 * 1000) return 'full'
  return currentConfidence
}

// ============================================
// 主要导出函数
// ============================================

/**
 * 计算 Arena Score（单个时间段）
 *
 * @param input 交易员数据
 * @param period 时间段 ('7D' | '30D' | '90D')
 * @returns Arena Score 结果
 */
/**
 * 判断分数置信度
 * @param maxDrawdown 原始 MDD 输入（null 表示缺失）
 * @param winRate 原始胜率输入（null 表示缺失）
 */
export function getScoreConfidence(
  maxDrawdown: number | null | undefined,
  winRate: number | null | undefined
): ScoreConfidence {
  // DD=0 也视为缺失数据（通常是未提供而非真正零回撤）
  const hasMdd = maxDrawdown !== null && maxDrawdown !== undefined && maxDrawdown !== 0
  // WR=0 也视为缺失数据（大多数交易所在没有数据时报 0%，而非真正 0% 胜率）
  const hasWr = winRate !== null && winRate !== undefined && winRate !== 0

  if (hasMdd && hasWr) return 'full'
  if (hasMdd || hasWr) return 'partial'
  return 'minimal'
}

export function calculateArenaScore(input: TraderScoreInput, period: Period): ArenaScoreResult {
  // Guard against BigInt from Supabase — Number() converts safely
  const roi = Number(input.roi)
  const pnl = Number(input.pnl)

  // V3: 只计算 ROI 和 PnL 两个维度
  const returnScore = calculateReturnScore(roi, period)
  const pnlScore = calculatePnlScore(pnl, period)

  const totalScore = clip(returnScore + pnlScore, 0, 100)

  return {
    totalScore: round2(totalScore),
    returnScore: round2(returnScore),
    pnlScore: round2(pnlScore),
    drawdownScore: 0, // V3 已移除
    stabilityScore: 0, // V3 已移除
    scoreConfidence: 'full', // V3 不再区分置信度
  }
}

/**
 * 计算动量加分
 * 当交易员近期（7D）表现优于长期（30D），获得正向加分；反之扣分。
 *
 * 公式: clip(score7D / score30D - 1, -0.2, 0.5) * 5
 * 范围: -MOMENTUM_MAX_PENALTY 到 +MOMENTUM_MAX_BONUS（即 -1 到 +2.5）
 *
 * @param score7d 7天分数
 * @param score30d 30天分数
 * @returns 动量加分（可为负数）
 */
export function calculateMomentumBonus(score7d: number | null, score30d: number | null): number {
  if (score7d === null || score7d === undefined) return 0
  if (score30d === null || score30d === undefined) return 0
  if (score30d === 0) return 0

  const ratio = score7d / score30d - 1
  const clipped = clip(ratio, -0.2, 0.5)
  const bonus = clipped * 5
  return clip(bonus, -ARENA_CONFIG.MOMENTUM_MAX_PENALTY, ARENA_CONFIG.MOMENTUM_MAX_BONUS)
}

/**
 * 计算总体分数（个人主页用）
 * OverallScore = 0.70 * Score_90 + 0.25 * Score_30 + 0.05 * Score_7
 *
 * 缺失数据处理：
 * - 缺 90D：(0.80 * S30 + 0.20 * S7) * 0.85
 * - 只有 7D：S7 * 0.70
 *
 * @param input 各时间段分数
 * @returns 总体分数 (0-100)
 */
export function calculateOverallScore(input: OverallScoreInput): number {
  const { score7d, score30d, score90d } = input

  const has7d = score7d !== null && score7d !== undefined
  const has30d = score30d !== null && score30d !== undefined
  const has90d = score90d !== null && score90d !== undefined

  let overall: number

  if (has90d && has30d && has7d) {
    // 完整数据：标准加权
    overall =
      ARENA_CONFIG.OVERALL_WEIGHTS['90D'] * score90d! +
      ARENA_CONFIG.OVERALL_WEIGHTS['30D'] * score30d! +
      ARENA_CONFIG.OVERALL_WEIGHTS['7D'] * score7d!
  } else if (has30d && has7d && !has90d) {
    // 缺 90D：降权惩罚
    overall = (0.8 * score30d! + 0.2 * score7d!) * ARENA_CONFIG.MISSING_90D_PENALTY
  } else if (has7d && !has30d && !has90d) {
    // 只有 7D：强惩罚
    overall = score7d! * ARENA_CONFIG.ONLY_7D_PENALTY
  } else if (has90d && !has30d && !has7d) {
    // 只有 90D
    overall = score90d! * 0.9
  } else if (has90d && has30d && !has7d) {
    // 有 90D 和 30D，缺 7D
    overall =
      ARENA_CONFIG.OVERALL_WEIGHTS['90D'] * score90d! +
      (ARENA_CONFIG.OVERALL_WEIGHTS['30D'] + ARENA_CONFIG.OVERALL_WEIGHTS['7D']) * score30d!
  } else if (has90d && has7d && !has30d) {
    // 有 90D 和 7D，缺 30D
    overall =
      ARENA_CONFIG.OVERALL_WEIGHTS['90D'] * score90d! +
      (ARENA_CONFIG.OVERALL_WEIGHTS['30D'] + ARENA_CONFIG.OVERALL_WEIGHTS['7D']) * score7d!
  } else if (has30d && !has7d && !has90d) {
    // 只有 30D
    overall = score30d! * 0.8
  } else {
    // 无数据
    overall = 0
  }

  // 动量加分：近期表现优于长期时加分，反之扣分
  const momentum = calculateMomentumBonus(score7d ?? null, score30d ?? null)
  overall += momentum

  return round2(clip(overall, 0, 100))
}

/**
 * 批量计算 Arena Score（用于排行榜）
 *
 * @param traders 交易员列表
 * @param period 时间段
 * @returns 带有 arena_score 的交易员列表，已按分数排序
 */
export function rankByArenaScore<T extends TraderScoreInput & { id: string }>(
  traders: T[],
  period: Period
): (T & { arena_score: number; score_details: ArenaScoreResult })[] {
  // 计算分数
  const scored = traders.map((trader) => {
    const result = calculateArenaScore(trader, period)
    return {
      ...trader,
      arena_score: result.totalScore,
      score_details: result,
    }
  })

  // 按分数降序排序
  scored.sort((a, b) => {
    // 主排序：Arena Score 降序
    if (b.arena_score !== a.arena_score) {
      return b.arena_score - a.arena_score
    }
    // 次排序：回撤小的优先
    const mddA = Math.abs(a.maxDrawdown ?? Infinity)
    const mddB = Math.abs(b.maxDrawdown ?? Infinity)
    return mddA - mddB
  })

  return scored
}

// ============================================
// Arena Score V3 — Three-Dimension Percentile-Based Scoring
// ============================================

/**
 * Arena Score V3 权重配置（三维度体系）
 *
 * 收益能力 (Profitability)  35%: ROI(20%) + Alpha(15%)
 * 风险控制 (Risk Control)   40%: MaxDrawdown(20%) + Sortino(10%) + Calmar(10%)
 * 执行质量 (Execution)      25%: WinRate(15%) + ProfitLossRatio(10%)
 *
 * 归一化方式：分位数排名（0-100 within peer group）
 * 多时间窗口加权：7D×0.20 + 30D×0.45 + 90D×0.35
 *
 * 数据缺失处理：
 *   full:         ROI+回撤+胜率齐全 → 正常评分
 *   partial:      缺Sortino/Calmar → 扣5分，权重重分配
 *   minimal:      只有ROI → 扣15分，上限60
 *   insufficient: 无ROI → 不评分
 */

export {
  calculateArenaScoreV3,
  calculateMultiWindowScore,
  buildPeerContext,
  percentileRank,
  detectCompleteness,
} from '@/lib/scoring/arena-score-v3'

export type {
  ArenaScoreV3Input,
  ArenaScoreV3Result,
  PercentileContext,
  MultiWindowInput,
  DataCompleteness,
} from '@/lib/scoring/arena-score-v3'

/** @deprecated Use UnifiedTrader from '@/lib/types/unified-trader' for application code */
export interface TraderScoreInputV3 extends TraderScoreInput {
  alpha: number | null
  sortinoRatio: number | null
  calmarRatio: number | null
  maxConsecutiveWins: number | null
  maxConsecutiveLosses: number | null
}

// Legacy V3 result for backward compatibility
export interface ArenaScoreV3LegacyResult {
  totalScore: number
  returnScore: number
  pnlScore: number
  drawdownScore: number
  stabilityScore: number
  alphaScore: number
  riskAdjustedScore: number
  consistencyScore: number
  scoreConfidence: ScoreConfidence
}

/**
 * Legacy calculateArenaScoreV3 for backward compatibility with cron job.
 * Wraps new percentile-based V3 with synthetic percentile context.
 * @deprecated Use calculateArenaScoreV3 from lib/scoring/arena-score-v3 with real peer data.
 */
export function calculateArenaScoreV3Legacy(
  input: TraderScoreInputV3,
  _period: Period
): ArenaScoreV3LegacyResult {
  // For backward compat: use fixed-threshold scoring (not percentile)
  // to avoid breaking existing cron until peer data is available
  // Guard BigInt from Supabase
  const roi = Number(input.roi)
  const pnl = Number(input.pnl)
  const maxDrawdown = input.maxDrawdown != null ? Number(input.maxDrawdown) : null
  const winRate = input.winRate != null ? Number(input.winRate) : null
  const alpha = input.alpha != null ? Number(input.alpha) : null
  const sortinoRatio = input.sortinoRatio != null ? Number(input.sortinoRatio) : null
  const calmarRatio = input.calmarRatio != null ? Number(input.calmarRatio) : null
  const scoreConfidence = getScoreConfidence(maxDrawdown, winRate)

  // Simple threshold-based scoring (legacy behavior)
  // Scale sub-scores to V3 Legacy weight budget: return=55, pnl=12, dd=8, stability=5
  const returnScore =
    ARENA_CONFIG.MAX_RETURN_SCORE > 0
      ? calculateReturnScore(Math.min(roi, ARENA_CONFIG.ROI_CAP), _period) *
        (55 / ARENA_CONFIG.MAX_RETURN_SCORE)
      : 0
  const pnlScore =
    ARENA_CONFIG.MAX_PNL_SCORE > 0
      ? calculatePnlScore(pnl, _period) * (12 / ARENA_CONFIG.MAX_PNL_SCORE)
      : 0
  const drawdownScore =
    ARENA_CONFIG.MAX_DRAWDOWN_SCORE > 0 ? calculateDrawdownScore(maxDrawdown, _period) : 0
  const stabilityScore =
    ARENA_CONFIG.MAX_STABILITY_SCORE > 0
      ? calculateStabilityScore(winRate, _period) * (5 / ARENA_CONFIG.MAX_STABILITY_SCORE)
      : 0

  let alphaScore = 0
  if (alpha != null && alpha > 0) alphaScore = clip(5 * Math.min(1, alpha / 10), 0, 5)

  let riskAdjustedScore = 0
  if (sortinoRatio != null && sortinoRatio > 0)
    riskAdjustedScore += 7 * Math.min(1, sortinoRatio / 2)
  if (calmarRatio != null && calmarRatio > 0) riskAdjustedScore += 3 * Math.min(1, calmarRatio / 2)

  const consistencyScore = 2.5 // neutral default

  const rawTotal =
    returnScore +
    pnlScore +
    drawdownScore +
    stabilityScore +
    alphaScore +
    riskAdjustedScore +
    consistencyScore
  // Wilson Score confidence: smooth curve based on metric availability (replaces hard-coded tiers)
  const confidenceMultiplier = wilsonConfidenceMultiplier(
    roi,
    pnl,
    maxDrawdown,
    winRate,
    sortinoRatio ?? calmarRatio
  )
  const totalScore = clip(rawTotal * confidenceMultiplier, 0, 100)

  return {
    totalScore: round2(totalScore),
    returnScore: round2(returnScore),
    pnlScore: round2(pnlScore),
    drawdownScore: round2(drawdownScore),
    stabilityScore: round2(stabilityScore),
    alphaScore: round2(alphaScore),
    riskAdjustedScore: round2(riskAdjustedScore),
    consistencyScore: round2(consistencyScore),
    scoreConfidence,
  }
}

// ============================================================================
// Arena Score v4 — 单一分数,盈利优先 + 风险调整 + 统计诚实
// ============================================================================
// 设计依据(2026-07-07):
//  - owner 决策:一个分数衡量交易员;"奖励盈利",ROI+PnL 权重 ≥ 60%。
//  - 行业接地(Bybit Top Balanced / Binance / eToro):风险调整(Sharpe)+ 回撤 +
//    准入门槛思想(此处软化为 Confidence 层,不硬删交易员)。
//  - 量化标准:Sharpe/Sortino/Calmar/MaxDD/胜率+盈利因子。
//  - 标定:所有曲线拟合 9,761 个交易员 90D 真实分布(p50/p90/p99),非拍脑袋常数。
//
// Score = 100 × Quality × Confidence
//  Quality  = 5 维归一化加权(只在可得维度间归一):ROI .30 + PnL .30 + 回撤 .18
//             + Sharpe .12 + 一致性 .10  (ROI+PnL = 0.60,满足 owner 指令)
//  Confidence ∈ [0.35,1] = 样本量 × 数据完整度 → 巨亏/小样本/玩具号结构性封顶。
//
// 抗操纵(不靠风险权重,靠这三样):
//  1. ROI 用 tanh 压缩 → 300% 与 10000% 几乎并列,低本金刷不上去。
//  2. PnL 用对数量级 + 归一 → 真金白银才算数($200 号 f_pnl≈0)。
//  3. Confidence → 3 笔交易 / 缺风险数据的号封顶,进不了顶部。

export interface TraderScoreInputV4 {
  roi: number // ROI %（如 25 = 25%）
  pnl: number | null // 已实现 PnL（USD）
  // 最大回撤 %（如 22 = 22%）。null = 缺失。0 是否算缺失由 ArenaScoreV4Options 决定:
  // 历史 computeArenaScoresV4 把 0 当缺失;榜单发布路径只把 null 当缺失。
  maxDrawdown: number | null
  winRate: number | null // 胜率 %;null/0 的语义同上
  sharpeRatio: number | null
  profitFactor: number | null
  tradesCount: number | null // 样本量(置信度)
  source?: string
  /**
   * The reported drawdown is kept and shown, but takes no part in the drawdown
   * dimension: neither its factor nor its weight enters this row's quality,
   * and it is not in the drawdown percentile cohort. Read only when
   * ArenaScoreV4Options.neutralDrawdownInputs is true (the publication scorer
   * decides which rows; see hasUnverifiedZeroDrawdown in
   * lib/rankings/publication/score-traders.ts).
   */
  maxDrawdownNeutral?: boolean
}

export interface ArenaScoreV4Result {
  totalScore: number // 0-100
  quality: number // 0-1
  confidence: number // 0.35-1
  // 各维度归一化贡献(详情页"分数构成"拆解用;null = 该维度缺失,未参与)
  factors: {
    roi: number
    pnl: number
    drawdown: number | null
    sharpe: number | null
    consistency: number | null
  }
}

export const ARENA_V4_CONFIG = {
  // 权重(owner 2026-07-08 定稿,回测校准 + 取 0.05 整数倍):赚钱 0.50 + 实力 0.50。
  // 回测(trader_series 30d 前瞻)证明过去 ROI/PnL 不预测未来收益(均值回归),
  // 故赚钱封顶 0.50:PnL 0.30(防刷锚+Arena 身份,领头)+ ROI 0.20(跟单者回报)。
  // 实力 0.50:回撤 0.20 + Sharpe 0.20(两个稳健风险维度)+ 一致性 0.10(目前仅胜率/盈利
  // 因子代理,尚无真时间一致性,故最低)。
  W: { pnl: 0.3, roi: 0.2, dd: 0.2, sharpe: 0.2, con: 0.1 },
  // PnL 用对数量级(唯一保留"赚钱多"量级差的维度):$1K→0,$10M→1。
  // 其余维度(ROI/回撤/Sharpe/一致性)用【队内百分位】——自校准,不拍常数。
  PNL_LO: 1_000,
  PNL_HI: 10_000_000,
  SAMPLE_K: 50, // 样本量置信:trades/(trades+50) → 50 笔=0.5,250=0.83
  // 成交数未知时按 1 笔真实成交计样本置信:1/(1+50)(V4 与 V5 同)。未知不是证据,
  // 未知的号永远不高于任何 ≥1 笔的真实交易员(审计 2026-11-12 P1-2:原先按 0.3≈21.4 笔,
  // 后改 5 笔,仍高于 1–4 笔真实成交)。
  // "未知"= null,或非 TRUE_ZERO_TRADES_SOURCES 源的 0(多数 CEX 用 0 表示没提供)。
  // PG17 双实现:迁移 20261114101514 同步改写 compute_arena_scores_v4/v5_json,
  // golden vectors 已按新口径重签——三者必须一起上线。
  UNKNOWN_TRADES_EQUIV: 1,
  CONF_FLOOR: 0.35, // 置信度下限——真实交易员永不归零
  // 显示分 = composite 队内百分位 × DISPLAY_PCT + composite 相对值 × (1−);
  // 混一点相对值,让顶端精英不至于全挤 100(纯百分位在极顶端会饱和)。
  DISPLAY_PCT: 0.7,
} as const

/**
 * #785 display mapping weight of the composite percentile on the 'roi_pnl'
 * publication path (the live path; ARENA_V4_CONFIG.DISPLAY_PCT 0.7 is the
 * 'four_metrics' rollback value). Chosen from the read-only replay of the live
 * 7D/30D/90D boards (2026-11-30): at 0.7 the top 31 of 90D sat in 92–100; 0.4
 * roughly doubles that span in every window while the percentile still carries
 * 40% of the display score. Order is unchanged: the display stays monotone in
 * the composite. Lives here, next to the V4 config, so the methodology page
 * states the number the publisher uses.
 */
export const PUBLICATION_DISPLAY_PCT = 0.4

/**
 * 成交数由我们从链上成交自算的源:adapter 对"算不出"给 null、对"窗口内确实没有平仓"给 0
 * (gmx wins+losses、gtrade closes、hyperliquid fills 回合数)。这些源的 0 是真 0,
 * 样本置信 = 0 → 低于任何真实小样本。其它源的 0 一律当未知。
 * PG17 评分器里有同一份列表,改这里必须同步迁移并重签 golden vectors。
 */
export const TRUE_ZERO_TRADES_SOURCES: ReadonlySet<string> = new Set([
  'gmx',
  'gtrade',
  'hyperliquid',
])

/**
 * 队内百分位(percent_rank):每个非空值 → (严格小于它的个数)/(非空总数−1) ∈ [0,1]。
 * min→0,max→1。空值返回 null(不参与)。O(n log n)。
 */
export function percentRanks(values: Array<number | null>): Array<number | null> {
  const present = values.filter((v): v is number => v != null)
  const n = present.length
  if (n === 0) return values.map(() => null)
  if (n === 1) return values.map((v) => (v == null ? null : 1))
  const sorted = present.slice().sort((a, b) => a - b)
  const countLess = (x: number): number => {
    let lo = 0
    let hi = sorted.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (sorted[mid] < x) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  return values.map((v) => (v == null ? null : countLess(v) / (n - 1)))
}

/**
 * How the v4 batch formula reads the two optional risk inputs (max drawdown,
 * win rate).
 *
 * `zeroRiskMetricsAreKnown`
 *   false = the historical v4 sentinel: a drawdown or win rate of exactly 0 is
 *           read as "the exchange sent nothing" and treated like null.
 *   true  = only null is missing. 0 is an observation and takes its natural
 *           place in the formula: a 0% drawdown ranks on the best side of the
 *           drawdown dimension, a 0% win rate on the worst side of consistency.
 *
 * `missingRiskPolicy` — what a missing drawdown or consistency dimension does
 * to quality = Σ(weight × factor) / Σ(weight):
 *   'renormalize' = the historical v4 rule: the dimension leaves the
 *           denominator together with its weight. A trader whose risk factors
 *           would be below their own earnings factors scores HIGHER by not
 *           reporting them.
 *   'zero' = the dimension scores 0 and its weight stays in the denominator.
 *           For the same ROI, PnL and Sharpe state, a missing drawdown or win
 *           rate can then never score above a present one: the numerator is
 *           monotone in the factor and missing takes its minimum, and
 *           confidence is monotone in the number of present risk inputs.
 *   Sharpe keeps the renormalizing rule under both policies (unchanged scope).
 *   `factors` still report a missing dimension as null ("did not take part").
 *
 * `neutralDrawdownInputs`
 *   true  = an input with `maxDrawdownNeutral: true` is scored without the
 *           drawdown dimension: the factor and its weight both leave that
 *           row's quality ("no credit, no penalty"), whatever
 *           missingRiskPolicy says, and its drawdown is left out of the
 *           drawdown percentile cohort, so it does not shift anyone else's
 *           drawdown percentile. It does not count as a present metric for
 *           confidence either: the dimension takes no part in the score at
 *           all, which is the legacy renormalizing treatment of a missing
 *           drawdown. Its factor is reported as null. (The value itself is
 *           kept and shown by the caller; only the score ignores it.)
 *   false / absent = the flag is ignored (historical v4 / v5 behavior).
 */
export interface ArenaScoreV4Options {
  zeroRiskMetricsAreKnown: boolean
  missingRiskPolicy: 'renormalize' | 'zero'
  neutralDrawdownInputs?: boolean
  /**
   * #785 small-capital confidence cap. true = a row whose implied capital
   * (PnL / (ROI/100), only when ROI > 0 and PnL > 0; see impliedCapitalUsd)
   * is below ARENA_ANTI_GAMING_CONFIG.SMALL_CAPITAL_USD has its confidence
   * capped at SMALL_CAPITAL_MAX_CONFIDENCE. The row stays ranked. Absent /
   * false = historical behavior.
   */
  smallCapitalConfidenceCap?: boolean
  /**
   * #785 implausible ROI/drawdown pair. true = a row with ROI above
   * IMPLAUSIBLE_ROI_PCT and a present |max drawdown| below
   * IMPLAUSIBLE_MAX_DRAWDOWN_PCT is scored with a neutral drawdown, exactly
   * as `maxDrawdownNeutral` (out of the drawdown cohort, out of quality, not
   * counted for confidence), whatever neutralDrawdownInputs says. Absent /
   * false = historical behavior.
   */
  implausibleRoiDrawdownNeutral?: boolean
  /**
   * #785 display mapping weight of the composite percentile, in (0, 1]
   * (anything else throws). Absent =
   * ARENA_V4_CONFIG.DISPLAY_PCT (the historical 0.7). A lower value gives
   * more weight to composite / max composite and spreads the top of the
   * board apart.
   */
  displayPct?: number
}

/**
 * #785 anti-gaming thresholds (publication options only; the signed v4/v5
 * contracts never read them).
 */
export const ARENA_ANTI_GAMING_CONFIG = {
  // 推算本金 < $1,000 的行置信度上限 0.6(仍上榜)
  SMALL_CAPITAL_USD: 1_000,
  SMALL_CAPITAL_MAX_CONFIDENCE: 0.6,
  // ROI > 1000% 且 |回撤| < 2%:回撤维度中性
  IMPLAUSIBLE_ROI_PCT: 1_000,
  IMPLAUSIBLE_MAX_DRAWDOWN_PCT: 2,
} as const

/**
 * Implied capital in USD = PnL / (ROI / 100). Only defined when ROI > 0 and
 * PnL > 0 (both finite); otherwise null (no cap applies).
 */
export function impliedCapitalUsd(roi: number | null, pnl: number | null): number | null {
  if (roi == null || pnl == null) return null
  const r = Number(roi)
  const p = Number(pnl)
  if (!Number.isFinite(r) || !Number.isFinite(p) || r <= 0 || p <= 0) return null
  return p / (r / 100)
}

/** True when the implied capital is known and below the small-capital line. */
export function hasSmallImpliedCapital(roi: number | null, pnl: number | null): boolean {
  const capital = impliedCapitalUsd(roi, pnl)
  return capital != null && capital < ARENA_ANTI_GAMING_CONFIG.SMALL_CAPITAL_USD
}

/**
 * ROI above 1000% with a present |max drawdown| below 2%: an implausible pair
 * (such returns do not come without a drawdown). null drawdown never matches.
 */
export function hasImplausibleRoiDrawdown(roi: number | null, maxDrawdown: number | null): boolean {
  if (roi == null || maxDrawdown == null) return false
  const r = Number(roi)
  const m = Math.abs(Number(maxDrawdown))
  return (
    Number.isFinite(r) &&
    Number.isFinite(m) &&
    r > ARENA_ANTI_GAMING_CONFIG.IMPLAUSIBLE_ROI_PCT &&
    m < ARENA_ANTI_GAMING_CONFIG.IMPLAUSIBLE_MAX_DRAWDOWN_PCT
  )
}

/** The signed historical v4 contract (PG17 parity + golden vectors). */
const ARENA_V4_LEGACY_OPTIONS: ArenaScoreV4Options = {
  zeroRiskMetricsAreKnown: false,
  missingRiskPolicy: 'renormalize',
  neutralDrawdownInputs: false,
}

function computeArenaScoresV4OrV5(
  inputs: TraderScoreInputV4[],
  _period: Period | undefined,
  options: ArenaScoreV4Options
): ArenaScoreV4Result[] {
  const V = ARENA_V4_CONFIG
  const { zeroRiskMetricsAreKnown } = options
  const missingRiskScoresZero = options.missingRiskPolicy === 'zero'
  const n = inputs.length
  if (n === 0) return []

  // V4 kept the historical exchange-sentinel behavior. V5 is evidence-aware:
  // once upstream trust marks a value known, only null means missing.
  const roiArr = inputs.map((t) => (t.roi != null ? Number(t.roi) : null))
  const mddArr = inputs.map((t) =>
    t.maxDrawdown != null && (zeroRiskMetricsAreKnown || t.maxDrawdown !== 0)
      ? Math.abs(t.maxDrawdown)
      : null
  )
  // Present but neutral: out of the drawdown percentile cohort, out of this
  // row's quality and out of its confidence presence count.
  const ddNeutral = inputs.map(
    (t, i) =>
      mddArr[i] != null &&
      ((options.neutralDrawdownInputs === true && t.maxDrawdownNeutral === true) ||
        (options.implausibleRoiDrawdownNeutral === true &&
          hasImplausibleRoiDrawdown(roiArr[i], mddArr[i])))
  )
  const shArr = inputs.map((t) => t.sharpeRatio ?? null)
  const winArr = inputs.map((t) =>
    t.winRate != null && (zeroRiskMetricsAreKnown || t.winRate !== 0) ? t.winRate : null
  )
  const pfArr = inputs.map((t) => t.profitFactor ?? null)

  // 队内百分位(回撤:越小越好 → 对 −|MDD| 排名)
  const pRoi = percentRanks(roiArr)
  const pDd = percentRanks(mddArr.map((m, i) => (m == null || ddNeutral[i] ? null : -m)))
  const pSh = percentRanks(shArr)
  const pWin = percentRanks(winArr)
  const pPf = percentRanks(pfArr)

  // composite = quality × confidence(先算,再对 composite 求队内百分位作显示分)
  const composite = new Array<number>(n)
  const meta = inputs.map((t, i) => {
    const pnl = t.pnl == null ? null : Number(t.pnl)
    const fPnl =
      pnl == null || pnl <= 0
        ? 0
        : clip(
            (Math.log(pnl) - Math.log(V.PNL_LO)) / (Math.log(V.PNL_HI) - Math.log(V.PNL_LO)),
            0,
            1
          )
    // 一致性 = 胜率百分位(0.6) + 盈利因子百分位(0.4),按可得项归一
    let fCon: number | null = null
    if (pWin[i] != null || pPf[i] != null) {
      let cn = 0
      let cd = 0
      if (pWin[i] != null) {
        cn += 0.6 * pWin[i]!
        cd += 0.6
      }
      if (pPf[i] != null) {
        cn += 0.4 * pPf[i]!
        cd += 0.4
      }
      fCon = cd > 0 ? cn / cd : null
    }

    // Quality:PnL(量级) + 其余百分位,按可得维度加权归一。
    // missingRiskPolicy='zero' 时缺失的回撤/一致性按 0 计、权重留在分母(空值不抬分)。
    let num = V.W.pnl * fPnl
    let den = V.W.pnl
    if (pRoi[i] != null) {
      num += V.W.roi * pRoi[i]!
      den += V.W.roi
    }
    if (pDd[i] != null) {
      num += V.W.dd * pDd[i]!
      den += V.W.dd
    } else if (missingRiskScoresZero && !ddNeutral[i]) {
      den += V.W.dd
    }
    if (pSh[i] != null) {
      num += V.W.sharpe * pSh[i]!
      den += V.W.sharpe
    }
    if (fCon != null) {
      num += V.W.con * fCon
      den += V.W.con
    } else if (missingRiskScoresZero) {
      den += V.W.con
    }
    const quality = den > 0 ? clip(num / den, 0, 1) : 0

    // Confidence:样本量 × 数据完整度(软准入门槛)
    // 已知成交数(含自算源的真 0)直接用;未知按 UNKNOWN_TRADES_EQUIV 笔计(见配置注释)。
    const tc = t.tradesCount
    const known =
      tc != null &&
      (tc > 0 || (tc === 0 && t.source != null && TRUE_ZERO_TRADES_SOURCES.has(t.source)))
    const sampleTrades = known ? tc : V.UNKNOWN_TRADES_EQUIV
    const cN = sampleTrades / (sampleTrades + V.SAMPLE_K)
    const presentCnt = [shArr[i], ddNeutral[i] ? null : mddArr[i], winArr[i], pfArr[i]].filter(
      (v) => v != null
    ).length
    const cC = Math.max(presentCnt / 4, 0.25)
    let confidence = V.CONF_FLOOR + (1 - V.CONF_FLOOR) * Math.cbrt(Math.max(0.01, cN * cC))
    if (options.smallCapitalConfidenceCap === true && hasSmallImpliedCapital(roiArr[i], pnl)) {
      confidence = Math.min(confidence, ARENA_ANTI_GAMING_CONFIG.SMALL_CAPITAL_MAX_CONFIDENCE)
    }

    composite[i] = quality * confidence
    return { fPnl, fCon, quality, confidence }
  })

  // 显示分 = 队内百分位("超过 X% 的人") + 少量 composite 相对值展开顶端
  const pComp = percentRanks(composite.map((c) => c))
  // 循环求最大值:Math.max(...arr) 展开参数在约 12 万+元素时抛 RangeError(调用栈上限)
  let maxComp = 1e-9
  for (const c of composite) if (c > maxComp) maxComp = c

  const displayPct = options.displayPct ?? V.DISPLAY_PCT
  if (!Number.isFinite(displayPct) || displayPct <= 0 || displayPct > 1) {
    throw new RangeError(`Arena Score displayPct must be in (0, 1], got ${displayPct}`)
  }
  return inputs.map((_, i) => {
    const pct = pComp[i] ?? 0
    const display = 100 * (displayPct * pct + (1 - displayPct) * (composite[i] / maxComp))
    return {
      totalScore: round2(clip(display, 0, 100)),
      quality: round2(meta[i].quality),
      confidence: round2(meta[i].confidence),
      factors: {
        roi: pRoi[i] == null ? 0 : round2(pRoi[i]!),
        pnl: round2(meta[i].fPnl),
        drawdown: pDd[i] == null ? null : round2(pDd[i]!),
        sharpe: pSh[i] == null ? null : round2(pSh[i]!),
        consistency: meta[i].fCon == null ? null : round2(meta[i].fCon!),
      },
    }
  })
}

/**
 * Historical Arena Score v4 contract. Zero win rate and zero maximum drawdown
 * retain their legacy missing-value semantics so old score manifests remain
 * reproducible.
 */
export function computeArenaScoresV4(
  inputs: TraderScoreInputV4[],
  period?: Period
): ArenaScoreV4Result[] {
  return computeArenaScoresV4OrV5(inputs, period, ARENA_V4_LEGACY_OPTIONS)
}

/**
 * Shadow Arena Score v5 contract. Trusted zero win rate and zero maximum
 * drawdown are real observations; only null is missing. Do not use this for
 * publication until the v2 manifest/projection pipeline has passed its canary.
 */
export function computeArenaScoresV5(
  inputs: TraderScoreInputV4[],
  period?: Period
): ArenaScoreV4Result[] {
  return computeArenaScoresV4OrV5(inputs, period, {
    ...ARENA_V4_LEGACY_OPTIONS,
    zeroRiskMetricsAreKnown: true,
  })
}

/**
 * Arena Score v4 with explicit input semantics, for the rank publication
 * scorer (lib/rankings/publication/score-traders.ts). The weights, percentile
 * construction, confidence and display mapping are the v4 ones; only the
 * reading of the optional risk inputs follows `options`.
 *
 * This is NOT the signed `computeArenaScoresV4` contract: the PG17 twin
 * (compute_arena_scores_v4_json) and its golden vectors keep the legacy
 * options and are not on the publication path.
 */
export function computeArenaScoresV4WithOptions(
  inputs: TraderScoreInputV4[],
  period: Period | undefined,
  options: ArenaScoreV4Options
): ArenaScoreV4Result[] {
  return computeArenaScoresV4OrV5(inputs, period, options)
}
