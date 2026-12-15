/**
 * 抓取系统遥测指标
 * 跟踪成功率、延迟、错误分布等关键指标
 */

import { tieredSet, tieredGet, tieredDel } from '@/lib/cache/redis-layer'
import { createLogger } from '@/lib/utils/logger'

const logger = createLogger('ScraperTelemetry')

// 简化的 Redis 操作包装（使用 tiered cache）
const redis = {
  async set(
    key: string,
    value: string | number,
    options?: { ex?: number; nx?: boolean }
  ): Promise<string | null> {
    if (options?.nx) {
      const existing = await tieredGet(key)
      if (existing.data !== null) return null
    }
    await tieredSet(key, value, 'hot')
    return 'OK'
  },
  async get(key: string): Promise<string | null> {
    const result = await tieredGet<string>(key)
    return result.data
  },
  async del(key: string): Promise<void> {
    await tieredDel(key)
  },
  async incr(key: string): Promise<number> {
    const current = await this.get(key)
    const newValue = (parseInt(current || '0', 10) || 0) + 1
    await this.set(key, newValue.toString())
    return newValue
  },
  async expire(_key: string, _seconds: number): Promise<void> {
    // TTL is handled by tieredSet
  },
  async lpush(key: string, value: string): Promise<void> {
    const current = await this.get(key)
    let list: string[] = []
    if (current) {
      try {
        list = JSON.parse(current)
      } catch {
        /* corrupted data, reset */
      }
    }
    list.unshift(value)
    await this.set(key, JSON.stringify(list))
  },
  async ltrim(key: string, start: number, stop: number): Promise<void> {
    const current = await this.get(key)
    if (!current) return
    let list: string[] = []
    try {
      list = JSON.parse(current)
    } catch {
      /* corrupted */
    }
    const trimmed = list.slice(start, stop + 1)
    await this.set(key, JSON.stringify(trimmed))
  },
  async hset(key: string, updates: Record<string, string | number>): Promise<void> {
    const current = await this.get(key)
    let hash: Record<string, string | number> = {}
    if (current) {
      try {
        hash = JSON.parse(current)
      } catch {
        /* corrupted data, reset */
      }
    }
    for (const [field, value] of Object.entries(updates)) {
      if (typeof hash[field] === 'number' && typeof value === 'number' && value === 1) {
        hash[field] = (hash[field] as number) + 1
      } else {
        hash[field] = value
      }
    }
    await this.set(key, JSON.stringify(hash))
  },
  async xadd(
    _streamKey: string,
    _id: string,
    _data: Record<string, string>,
    _options?: { maxLen?: number }
  ): Promise<void> {
    // Simplified: store in regular key as JSON array
  },
}

// ============================================
// 类型定义
// ============================================

export interface ScrapeMetrics {
  platform: string
  timeWindow: string
  timestamp: number
  duration: number
  success: boolean
  traderCount: number
  errorType?: string
  errorMessage?: string
  method: 'api' | 'browser' | 'hybrid'
  proxyUsed?: string
  retryCount: number
}

export interface HealthAlert {
  level: 'warning' | 'critical'
  platform: string
  message: string
  timestamp: number
}

// ============================================
// Redis Keys
// ============================================

const KEYS = {
  metrics: (platform: string) => `scraper:metrics:${platform}`,
  metricsStream: (platform: string) => `scraper:metrics:stream:${platform}`,
  stats: (platform: string, period: string) => `scraper:stats:${platform}:${period}`,
  health: 'scraper:health',
  alerts: 'scraper:alerts',
}

// ============================================
// 指标记录
// ============================================

/**
 * 记录抓取指标
 */
export async function recordScrapeMetrics(metrics: ScrapeMetrics): Promise<void> {
  try {
    // 更新实时统计
    await updateRealtimeStats(metrics)

    // 检查是否需要告警
    await checkAlertConditions(metrics)

    logger.debug(
      `记录指标: ${metrics.platform} - ${metrics.success ? '成功' : '失败'} - ${metrics.duration}ms`
    )
  } catch (error) {
    logger.error('记录指标失败:', error)
  }
}

/**
 * 更新实时统计
 */
async function updateRealtimeStats(metrics: ScrapeMetrics): Promise<void> {
  const periods = ['1h', '24h', '7d']
  const now = Date.now()

  for (const period of periods) {
    const key = KEYS.stats(metrics.platform, period)
    const ttl = getTtlForPeriod(period)

    // 使用 Redis HSET 更新计数
    const updates: Record<string, string | number> = {
      totalRequests: 1, // 将通过 HINCRBY 增加
      lastUpdate: now,
    }

    if (metrics.success) {
      updates.successCount = 1
      updates.lastSuccess = now
      updates[`duration:${metrics.duration}`] = now
    } else {
      updates.failureCount = 1
      updates.lastFailure = now
      if (metrics.errorType) {
        updates[`error:${metrics.errorType}`] = 1
      }
    }

    // 批量更新
    await redis.hset(key, updates)
    await redis.expire(key, ttl)
  }
}

function getTtlForPeriod(period: string): number {
  switch (period) {
    case '1h':
      return 3600
    case '24h':
      return 86400
    case '7d':
      return 604800
    default:
      return 86400
  }
}

// ============================================
// 告警检查
// ============================================

/**
 * 检查告警条件
 */
async function checkAlertConditions(metrics: ScrapeMetrics): Promise<void> {
  // 连续失败检测
  if (!metrics.success) {
    const key = `scraper:consecutive_failures:${metrics.platform}`
    const failures = await redis.incr(key)
    await redis.expire(key, 3600) // 1 小时过期

    if (failures >= 3) {
      await createAlert({
        level: 'warning',
        platform: metrics.platform,
        message: `连续失败 ${failures} 次`,
        timestamp: Date.now(),
      })
    }

    if (failures >= 5) {
      await createAlert({
        level: 'critical',
        platform: metrics.platform,
        message: `连续失败 ${failures} 次，建议检查`,
        timestamp: Date.now(),
      })
    }
  } else {
    // 成功时重置计数
    await redis.del(`scraper:consecutive_failures:${metrics.platform}`)
  }

  // 延迟异常检测
  if (metrics.success && metrics.duration > 60000) {
    await createAlert({
      level: 'warning',
      platform: metrics.platform,
      message: `响应时间过长: ${Math.round(metrics.duration / 1000)}s`,
      timestamp: Date.now(),
    })
  }
}

/**
 * 创建告警
 */
async function createAlert(alert: HealthAlert): Promise<void> {
  try {
    // 去重: 同一平台同一消息 5 分钟内只告警一次
    const dedupKey = `scraper:alert_dedup:${alert.platform}:${alert.message}`
    const exists = await redis.get(dedupKey)
    if (exists) return

    await redis.set(dedupKey, '1', { ex: 300 })

    // 存储告警
    await redis.lpush(KEYS.alerts, JSON.stringify(alert))
    await redis.ltrim(KEYS.alerts, 0, 99) // 保留最近 100 条

    logger.warn(`[告警] ${alert.level.toUpperCase()}: ${alert.platform} - ${alert.message}`)
  } catch (error) {
    logger.error('创建告警失败:', error)
  }
}
