/**
 * 工具函数统一导出
 */

export * from './date'
export * from './format'
// Export from logger except withRetry (to avoid conflict with circuit-breaker)
export {
  logger,
  apiLogger,
  dataLogger,
  authLogger,
  perfLogger,
  exchangeLogger,
  realtimeLogger,
  uiLogger,
  Logger,
  createLogger,
  generateRequestId,
  setCurrentRequestId,
  getCurrentRequestId,
  clearCurrentRequestId,
  logRequest,
  createTimer,
  silent,
  logIf,
  devOnly,
  captureError,
  captureMessage,
  addBreadcrumb,
  safeExecute,
} from './logger'
export type { LogLevel, LoggerConfig, LogEntry } from './logger'

export * from './rate-limit'
// Export from circuit-breaker (includes withRetry)
export * from './circuit-breaker'
export * from './validation'
export * from './content'
export * from './server-cache'
// sanitize: import directly from '@/lib/utils/sanitize' — sanitize-html parser is heavy-ish; keep it out of the barrel
// export * from './sanitize'
export * from './csrf'

/**
 * 延迟函数
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 防抖函数
 */
export function debounce<TArgs extends unknown[], TReturn>(
  fn: (...args: TArgs) => TReturn,
  delay: number
): (...args: TArgs) => void {
  let timeoutId: NodeJS.Timeout | null = null

  return (...args: TArgs) => {
    if (timeoutId) clearTimeout(timeoutId)
    timeoutId = setTimeout(() => fn(...args), delay)
  }
}

/**
 * 节流函数
 */
export function throttle<TArgs extends unknown[], TReturn>(
  fn: (...args: TArgs) => TReturn,
  limit: number
): (...args: TArgs) => void {
  let inThrottle = false

  return (...args: TArgs) => {
    if (!inThrottle) {
      fn(...args)
      inThrottle = true
      setTimeout(() => {
        inThrottle = false
      }, limit)
    }
  }
}

/**
 * 生成随机 ID
 */
export function generateId(length = 8): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  let result = ''
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length))
  }
  return result
}

// ============================================
// Type Guards
// ============================================

/**
 * Type guard to check if value is an Error
 */
export function isError(value: unknown): value is Error {
  return value instanceof Error
}

/**
 * Type guard to check if value is a non-empty string
 */
export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}
