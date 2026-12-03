/**
 * Next.js 16 Proxy
 * 实现统一的认证、CORS、安全头、CSRF 保护、请求追踪
 */

import { NextResponse, type NextRequest } from 'next/server'
import { createServerClient as _createServerClient } from '@supabase/ssr'
import { Ratelimit } from '@upstash/ratelimit'
import { Redis } from '@upstash/redis'
import { generateRequestId } from '@/lib/utils/logger'
import {
  recordRedisFailure,
  recordRedisSuccess,
  redisCircuitAllowsRequest,
} from '@/lib/cache/redis-circuit'
import {
  PROXY_STRICT_RATE_LIMITS,
  classifyProxyStrictRateLimit,
  type ProxyStrictRateLimitTier,
} from '@/lib/security/proxy-rate-limit'
import { shouldFreezeTipCheckout } from '@/lib/security/tip-checkout-cutover'
import { gateHashtagPage } from '@/lib/hashtags/page-existence'

// Page routes requiring Supabase auth redirect
const _AUTH_PROTECTED_PAGES = ['/settings', '/favorites', '/inbox', '/my-posts']

// CSRF 配置
const CSRF_COOKIE_NAME = 'csrf-token'
const CSRF_HEADER_NAME = 'x-csrf-token'
const CSRF_TOKEN_EXPIRY = 24 * 60 * 60 * 1000 // 24 小时

// 需要 CSRF 保护的方法
const CSRF_PROTECTED_METHODS = ['POST', 'PUT', 'DELETE', 'PATCH']

// 豁免 CSRF 检查的路由（这些路由通过 Authentication 或 rate limiting 保护）
const CSRF_EXEMPT_ROUTES = [
  '/api/auth',
  '/api/cron',
  '/api/health',
  '/api/webhook',
  '/api/stripe', // Stripe API 通过 Authorization header 验证
  '/api/translate', // 翻译 API 使用 rate limiting 保护
  '/api/posts', // 帖子相关 API 需要认证
  '/api/comments', // 评论相关 API 需要认证
  '/api/bookmark', // 收藏相关 API 需要认证
  '/api/bookmark-folders', // 收藏夹 API 需要认证
  '/api/users/follow', // 关注 API 需要认证
  '/api/follow', // 交易员关注 API 需要认证
  '/api/messages', // 消息 API 需要认证
  '/api/chat', // 聊天设置 API 需要认证 (settings, search, upload)
  '/api/conversations', // 会话列表 API 需要认证
  '/api/channels', // 群聊频道 API 需要认证
  '/api/notifications', // 通知 API 需要认证
  '/api/upload-profile-image', // 头像/背景图上传 API，通过 userId 验证
  '/api/pipeline', // VPS pipeline ingest — authenticated via X-Proxy-Key
]

// 需要认证的路由前缀
const PROTECTED_ROUTES = [
  '/api/posts',
  '/api/comments',
  '/api/bookmark',
  '/api/messages',
  '/api/chat',
  '/api/conversations',
  '/api/channels',
  '/api/notifications',
  '/api/users/follow',
  '/api/exchange',
  '/api/settings',
  '/settings',
  '/my-posts',
  '/favorites',
]

// 公开路由（即使匹配 PROTECTED_ROUTES 也允许）
const PUBLIC_ROUTES = [
  '/api/posts', // GET 请求允许
  '/api/comments', // GET 请求允许
]

// 需要跳过的路由前缀
const SKIP_ROUTE_PREFIXES = ['/_next', '/favicon.ico', '/api/health']

// Next Proxy runs before the checked-in `/api/v1/*` rewrite. Keep both the
// canonical and versioned cron namespaces outside middleware so each cron
// route owns its authentication-first response contract.
const CRON_ROUTE_PREFIXES = ['/api/cron', '/api/v1/cron'] as const

// Exact route handoffs that own their response contract. In particular, the
// retired Phemex acquisition route, referral-attribution hold, direct admin
// subscription-sync hold, public avatar compatibility route, public egress
// holds, and code-quality evaluator hold must reply before any global Redis
// rate limit or bot guard can intervene.
const SKIP_EXACT_ROUTES = new Set(['/api/proxy/phemex'])
const AVATAR_PROXY_BYPASS_PATHS = new Set(['/api/avatar', '/api/v1/avatar'])
const ADMIN_SUBSCRIPTION_SYNC_BYPASS_PATHS = new Set([
  '/api/admin/sync-subscription',
  '/api/v1/admin/sync-subscription',
])
const PUBLIC_EGRESS_BYPASS_PATHS = new Set([
  '/api/cdn-proxy',
  '/api/v1/cdn-proxy',
  '/api/market/alpha',
  '/api/v1/market/alpha',
  '/api/market/arbitrage',
  '/api/v1/market/arbitrage',
  '/api/market/candles',
  '/api/v1/market/candles',
  '/api/market/defi',
  '/api/v1/market/defi',
  '/api/market/exchanges',
  '/api/v1/market/exchanges',
  '/api/market/overview',
  '/api/v1/market/overview',
  '/api/market/futures',
  '/api/v1/market/futures',
  '/api/market/fear-greed',
  '/api/v1/market/fear-greed',
  '/api/market/sparklines',
  '/api/v1/market/sparklines',
  '/api/market/sectors',
  '/api/v1/market/sectors',
  '/api/posts/link-preview',
  '/api/v1/posts/link-preview',
])
// Parameterized holds cannot be enumerated in the exact-path Set. Market holds
// deliberately accept only one non-empty route segment. Attestation verification
// and EVM portfolio acquisition are narrower still: they hand off only a literal
// bytes32 UID or lowercase-0x 40-hex address, so neighboring namespaces and
// descendants still receive normal proxy handling.
const PUBLIC_EGRESS_DYNAMIC_PATH_PATTERNS = [
  /^\/api\/market\/coin\/[^/]+$/,
  /^\/api\/v1\/market\/coin\/[^/]+$/,
  /^\/api\/market\/ohlc\/[^/]+$/,
  /^\/api\/v1\/market\/ohlc\/[^/]+$/,
  /^\/api\/attestation\/0x[a-fA-F0-9]{64}$/,
  /^\/api\/v1\/attestation\/0x[a-fA-F0-9]{64}$/,
  /^\/api\/portfolio\/0x[a-fA-F0-9]{40}$/,
  /^\/api\/v1\/portfolio\/0x[a-fA-F0-9]{40}$/,
] as const
const REFERRAL_PROGRAM_BYPASS_PATHS = new Set([
  '/api/referral',
  '/api/referral/apply',
  '/api/v1/referral',
  '/api/v1/referral/apply',
])
const INTERNAL_NOTIFICATION_DELIVERY_BYPASS_PATHS = new Set([
  '/api/notifications/send',
  '/api/v1/notifications/send',
])
const RANKINGS_EXPORT_BYPASS_PATHS = new Set(['/api/export/rankings', '/api/v1/export/rankings'])
const HEALTH_EVALUATE_REPORT_BYPASS_PATHS = new Set([
  '/api/health/evaluate-report',
  '/api/v1/health/evaluate-report',
])
// The canonical health namespace already skips the proxy, but the versioned
// alias reaches it before Next.js rewrites. Hand both methods directly to the
// route-owned authentication-first V1 availability holds: historical GET and
// write POST each retain a narrow, independent source boundary.
const HEALTH_HEARTBEAT_BYPASS_PATHS = new Set(['/api/health/heartbeat', '/api/v1/health/heartbeat'])

// ============================================
// Rate Limiting
// ============================================

const tierLimiters = new Map<ProxyStrictRateLimitTier, Ratelimit>()

/**
 * One limiter round trip, reported to the Redis circuit breaker. Both proxy
 * limiters fail open; while the circuit is open they are skipped outright
 * instead of waiting about a second per request for Redis to fail.
 */
async function limitThroughCircuit(limiter: Ratelimit, identifier: string) {
  try {
    const result = await limiter.limit(identifier)
    recordRedisSuccess()
    return result
  } catch (error) {
    recordRedisFailure()
    throw error
  }
}

function getTieredLimiter(tier: ProxyStrictRateLimitTier): Ratelimit | null {
  const cached = tierLimiters.get(tier)
  if (cached) return cached
  const url = process.env.UPSTASH_REDIS_REST_URL
  const token = process.env.UPSTASH_REDIS_REST_TOKEN
  if (!url || !token) return null
  try {
    const cfg = PROXY_STRICT_RATE_LIMITS[tier]
    const limiter = new Ratelimit({
      redis: new Redis({ url, token }),
      limiter: Ratelimit.slidingWindow(cfg.requests, cfg.window),
      prefix: cfg.prefix,
      analytics: false,
    })
    tierLimiters.set(tier, limiter)
    return limiter
  } catch {
    return null
  }
}

// 允许的 CORS 源
const ALLOWED_ORIGINS = [
  process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000',
  'https://ranking-arena.vercel.app',
]

/**
 * 生成 Content Security Policy
 */
function generateCsp(): string {
  const isProduction = process.env.NODE_ENV === 'production'

  // CSP 指令
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': [
      "'self'",
      "'unsafe-inline'", // 用于 Next.js 内联脚本
      "'unsafe-eval'", // 开发环境需要
      'https://vercel.live',
      'https://*.vercel-scripts.com',
      'https://static.cloudflareinsights.com',
      'https://js.stripe.com',
      'https://challenges.cloudflare.com',
    ],
    'style-src': [
      "'self'",
      "'unsafe-inline'", // Tailwind CSS 需要
    ],
    'img-src': ["'self'", 'data:', 'blob:', 'https:', 'http:'],
    'font-src': ["'self'", 'data:'],
    'connect-src': [
      "'self'",
      'https://*.supabase.co',
      'wss://*.supabase.co',
      'https://*.upstash.io',
      'https://vercel.live',
      'wss://ws-us3.pusher.com',
      // Sentry (wildcard only matches one subdomain level)
      'https://*.ingest.sentry.io',
      'https://*.ingest.us.sentry.io',
      'https://*.sentry.io',
      // Web3Modal / WalletConnect
      'https://api.web3modal.org',
      'https://*.walletconnect.com',
      'wss://*.walletconnect.com',
      'https://*.walletconnect.org',
      'wss://*.walletconnect.org',
      // Privy auth
      'https://auth.privy.io',
      'https://*.privy.io',
      // WalletConnect pulse
      'https://pulse.walletconnect.org',
    ],
    'frame-src': ["'self'", 'https://vercel.live', 'https://auth.privy.io'],
    'worker-src': ["'self'", 'blob:'],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
    // Do not add upgrade-insecure-requests to this global static policy.
    // WebKit applies it to HTTP preview/local origins and upgrades same-origin
    // bundles to HTTPS, leaving the page permanently stuck on its SSR shell.
  }

  // 生产环境移除 unsafe-eval
  if (isProduction) {
    directives['script-src'] = directives['script-src'].filter((d) => d !== "'unsafe-eval'")
  }

  // 构建 CSP 字符串
  return Object.entries(directives)
    .map(([key, values]) => {
      if (values.length === 0) return key
      return `${key} ${values.join(' ')}`
    })
    .join('; ')
}

/**
 * 添加安全响应头
 */
function addSecurityHeaders(response: NextResponse, isHtmlPage = false): NextResponse {
  // 防止 MIME 类型嗅探
  response.headers.set('X-Content-Type-Options', 'nosniff')

  // 防止点击劫持
  response.headers.set('X-Frame-Options', 'DENY')

  // XSS 过滤器
  response.headers.set('X-XSS-Protection', '1; mode=block')

  // 引用来源策略
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')

  // 权限策略
  response.headers.set(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), interest-cohort=()'
  )

  // Content Security Policy (仅 HTML 页面)
  if (isHtmlPage) {
    response.headers.set('Content-Security-Policy', generateCsp())
  }

  // HSTS (仅生产环境)
  if (process.env.NODE_ENV === 'production') {
    response.headers.set(
      'Strict-Transport-Security',
      'max-age=31536000; includeSubDomains; preload'
    )
  }

  return response
}

/**
 * 添加 CORS 响应头
 */
function addCorsHeaders(request: NextRequest, response: NextResponse): NextResponse {
  const origin = request.headers.get('origin')

  // 检查是否允许的源
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    response.headers.set('Access-Control-Allow-Origin', origin)
  }

  response.headers.set('Access-Control-Allow-Credentials', 'true')
  response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, PATCH, OPTIONS')
  response.headers.set(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-CSRF-Token, X-Requested-With'
  )
  response.headers.set('Access-Control-Max-Age', '86400')

  return response
}

/**
 * 检查路由是否需要认证
 */
function isProtectedRoute(pathname: string, method: string): boolean {
  // GET 请求到公开 API 不需要认证
  if (method === 'GET' && PUBLIC_ROUTES.some((route) => pathname.startsWith(route))) {
    return false
  }

  return PROTECTED_ROUTES.some((route) => pathname.startsWith(route))
}

/**
 * 检查是否应跳过代理
 */
export function isCronProxyBypassPath(pathname: string): boolean {
  return CRON_ROUTE_PREFIXES.some((route) => pathname === route || pathname.startsWith(`${route}/`))
}

export function isAvatarProxyBypassPath(pathname: string): boolean {
  return AVATAR_PROXY_BYPASS_PATHS.has(pathname)
}

export function isAdminSubscriptionSyncProxyBypassPath(pathname: string): boolean {
  return ADMIN_SUBSCRIPTION_SYNC_BYPASS_PATHS.has(pathname)
}

export function isPublicEgressProxyBypassPath(pathname: string): boolean {
  return (
    PUBLIC_EGRESS_BYPASS_PATHS.has(pathname) ||
    PUBLIC_EGRESS_DYNAMIC_PATH_PATTERNS.some((pattern) => pattern.test(pathname))
  )
}

export function isReferralProgramProxyBypassPath(pathname: string): boolean {
  return REFERRAL_PROGRAM_BYPASS_PATHS.has(pathname)
}

export function isInternalNotificationDeliveryProxyBypassPath(pathname: string): boolean {
  return INTERNAL_NOTIFICATION_DELIVERY_BYPASS_PATHS.has(pathname)
}

export function isRankingsExportProxyBypassPath(pathname: string): boolean {
  return RANKINGS_EXPORT_BYPASS_PATHS.has(pathname)
}

export function isHealthEvaluateReportProxyBypassPath(pathname: string): boolean {
  return HEALTH_EVALUATE_REPORT_BYPASS_PATHS.has(pathname)
}

export function isHealthHeartbeatProxyBypassPath(pathname: string): boolean {
  return HEALTH_HEARTBEAT_BYPASS_PATHS.has(pathname)
}

export function shouldSkip(pathname: string): boolean {
  return (
    SKIP_EXACT_ROUTES.has(pathname) ||
    isAvatarProxyBypassPath(pathname) ||
    isAdminSubscriptionSyncProxyBypassPath(pathname) ||
    isPublicEgressProxyBypassPath(pathname) ||
    isReferralProgramProxyBypassPath(pathname) ||
    isInternalNotificationDeliveryProxyBypassPath(pathname) ||
    isRankingsExportProxyBypassPath(pathname) ||
    isHealthEvaluateReportProxyBypassPath(pathname) ||
    isHealthHeartbeatProxyBypassPath(pathname) ||
    SKIP_ROUTE_PREFIXES.some((route) => pathname.startsWith(route)) ||
    isCronProxyBypassPath(pathname)
  )
}

/**
 * 检查是否需要 CSRF 保护
 */
function requiresCsrfProtection(pathname: string, method: string): boolean {
  // 只有状态改变的请求需要 CSRF 保护
  if (!CSRF_PROTECTED_METHODS.includes(method)) {
    return false
  }

  // 只有 API 路由需要 CSRF 保护
  if (!pathname.startsWith('/api/')) {
    return false
  }

  // 豁免路由不需要 CSRF 保护
  if (CSRF_EXEMPT_ROUTES.some((route) => pathname.startsWith(route))) {
    return false
  }

  return true
}

/**
 * 验证带时间戳的 CSRF Token
 */
function validateTimedCsrfToken(token: string): boolean {
  if (!token) return false

  const parts = token.split('.')
  if (parts.length !== 2) return false

  const [timestampStr, tokenPart] = parts

  // 验证 token 部分长度（64 hex chars = 32 bytes）
  if (tokenPart.length !== 64) return false

  try {
    const timestamp = parseInt(timestampStr, 36)
    const now = Date.now()

    // Token 已过期
    if (now - timestamp > CSRF_TOKEN_EXPIRY) {
      return false
    }

    return true
  } catch {
    return false
  }
}

/**
 * 验证 CSRF Token
 */
function validateCsrf(request: NextRequest): boolean {
  const cookieToken = request.cookies.get(CSRF_COOKIE_NAME)?.value
  const headerToken = request.headers.get(CSRF_HEADER_NAME)

  if (!cookieToken || !headerToken) {
    return false
  }

  // 验证 token 格式和时间
  if (!validateTimedCsrfToken(cookieToken) || !validateTimedCsrfToken(headerToken)) {
    return false
  }

  // 比较两个 token（简单比较，因为都来自客户端）
  return cookieToken === headerToken
}

/**
 * 验证 Authorization header 中的 token
 */
function hasValidAuthHeader(request: NextRequest): boolean {
  const authHeader = request.headers.get('authorization')
  if (!authHeader) return false

  // 检查 Bearer token 格式
  if (!authHeader.startsWith('Bearer ')) return false

  const token = authHeader.slice(7)
  // 基本验证：token 不为空且长度合理
  return token.length > 20
}

/**
 * 检查 cookie 中是否有 session
 */
function hasSessionCookie(request: NextRequest): boolean {
  const cookies = request.cookies
  // Supabase v2 使用 sb-<project-ref>-auth-token 格式的 cookie
  // 检查所有可能的 cookie 名称
  const allCookies = cookies.getAll()
  return (
    allCookies.some(
      (cookie) =>
        cookie.name.startsWith('sb-') &&
        (cookie.name.includes('-auth-token') ||
          cookie.name.includes('access-token') ||
          cookie.name.includes('refresh-token'))
    ) ||
    !!(
      cookies.get('sb-access-token') ||
      cookies.get('sb-refresh-token') ||
      cookies.get('supabase-auth-token')
    )
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// Coarse global per-IP rate-limit BACKSTOP for /api/* (merged from the former
// middleware.ts, 2026-07-09 — Next.js 16 允许 middleware/proxy 二选一,两文件
// 并存会 build 硬报错,曾把部署管道整个打断)。
//
// WHY: per-route limits (lib/utils/rate-limit.ts) are opt-in and only ~139/311
// API routes set one. This is a global anti-hammer FLOOR, deliberately
// generous (600 req/min/IP) so it never trips a legitimate user.
// Guarantees: FAIL-OPEN on any Redis absence/error; /api/cron/* excluded
// (Bearer CRON_SECRET, high volume from Vercel scheduler).
// ─────────────────────────────────────────────────────────────────────────────
const IP_FLOOR_LIMIT = 600 // requests
const IP_FLOOR_WINDOW = '60 s'

let ipFloorRatelimit: Ratelimit | null = null
let ipFloorInitialized = false

function getIpFloorRatelimit(): Ratelimit | null {
  if (ipFloorInitialized) return ipFloorRatelimit
  ipFloorInitialized = true
  const url = process.env.UPSTASH_REDIS_REST_URL
  const token = process.env.UPSTASH_REDIS_REST_TOKEN
  if (!url || !token) return null // fail-open: no Redis configured (dev/preview)
  try {
    ipFloorRatelimit = new Ratelimit({
      redis: new Redis({ url, token }),
      limiter: Ratelimit.slidingWindow(IP_FLOOR_LIMIT, IP_FLOOR_WINDOW),
      prefix: 'mw:ipfloor',
      analytics: false,
    })
  } catch {
    ipFloorRatelimit = null // fail-open
  }
  return ipFloorRatelimit
}

function ipFloorClientIp(req: NextRequest): string {
  // Trust only Vercel-set edge headers first (client-supplied XFF is stripped
  // by the edge). Generic XFF as fallback — same trust model as getIdentifier().
  const forwarded = req.headers.get('x-vercel-forwarded-for') || req.headers.get('x-forwarded-for')
  return forwarded?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown'
}

async function ipFloorCheck(req: NextRequest, pathname: string): Promise<NextResponse | null> {
  if (
    !pathname.startsWith('/api/') ||
    isCronProxyBypassPath(pathname) ||
    isAvatarProxyBypassPath(pathname) ||
    isAdminSubscriptionSyncProxyBypassPath(pathname) ||
    isPublicEgressProxyBypassPath(pathname) ||
    isReferralProgramProxyBypassPath(pathname) ||
    isInternalNotificationDeliveryProxyBypassPath(pathname) ||
    isRankingsExportProxyBypassPath(pathname) ||
    isHealthEvaluateReportProxyBypassPath(pathname) ||
    isHealthHeartbeatProxyBypassPath(pathname)
  ) {
    return null
  }
  const rl = getIpFloorRatelimit()
  if (!rl) return null // fail-open
  const ip = ipFloorClientIp(req)
  if (ip === 'unknown') return null // can't attribute → don't block
  if (!redisCircuitAllowsRequest()) return null // fail-open without waiting on a dead Redis
  try {
    const { success, limit, remaining, reset } = await limitThroughCircuit(rl, `ip:${ip}`)
    if (!success) {
      return new NextResponse(
        JSON.stringify({ success: false, error: 'Too many requests', code: 'RATE_LIMIT_EXCEEDED' }),
        {
          status: 429,
          headers: {
            'Content-Type': 'application/json',
            'X-RateLimit-Limit': String(limit),
            'X-RateLimit-Remaining': String(remaining),
            'X-RateLimit-Reset': String(reset),
            'Retry-After': String(Math.max(1, Math.ceil((reset - Date.now()) / 1000))),
          },
        }
      )
    }
  } catch {
    return null // fail-open: Redis error must never take down the API
  }
  return null
}

/**
 * Next.js 16 Proxy 函数
 */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  const method = request.method

  // 跳过不需要处理的路由
  if (shouldSkip(pathname)) {
    return NextResponse.next()
  }

  // The Next.js proxy runs before route handlers. Freeze Tip checkout here so
  // CSRF/auth/rate-limit responses cannot mask the cutover gate and make an
  // operator believe payments are stopped when the route never ran.
  if (shouldFreezeTipCheckout(pathname, method)) {
    return NextResponse.json(
      {
        error: 'Tip checkout is temporarily unavailable.',
        code: 'TIP_CHECKOUT_UNAVAILABLE',
      },
      {
        status: 503,
        headers: {
          'Cache-Control': 'no-store',
          'Retry-After': '300',
        },
      }
    )
  }

  // 全局 per-IP 限流兜底(见上;fail-open)
  const ipFloorBlocked = await ipFloorCheck(request, pathname)
  if (ipFloorBlocked) return ipFloorBlocked

  // Bot protection: block empty User-Agent on API routes
  if (pathname.startsWith('/api/')) {
    const ua = request.headers.get('user-agent') || ''
    if (!ua) {
      return new NextResponse(JSON.stringify({ error: 'Forbidden' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      })
    }
  }

  // 生成请求 ID 用于追踪
  const requestId = generateRequestId()

  // Redirect deleted scope-audit routes → /
  // 2026-04-09: /frame and /kol deleted (per docs/reviews/scope-audit-2026-04-09.md).
  // /channels was NOT deleted — /channels/[id] is linked from inbox + create-group flow.
  // /tip/success was deleted in #819 (its redirect lives in next.config.ts).
  if (
    pathname === '/frame' ||
    pathname.startsWith('/frame/') ||
    pathname === '/kol' ||
    pathname.startsWith('/kol/')
  ) {
    const url = request.nextUrl.clone()
    url.pathname = '/'
    url.search = ''
    return NextResponse.redirect(url, 308)
  }

  // NOTE: no server-side "logged-in → away from /login" redirect. The client
  // session lives in localStorage ('arena-auth'); a lingering sb-*-auth-token
  // cookie is not proof of a live session, and the redirect dropped
  // ?returnUrl= and broke ?addAccount=true. LoginPageClient handles an
  // existing session (INITIAL_SESSION) and honours a safe returnUrl.

  // 处理 CORS 预检请求
  if (method === 'OPTIONS') {
    const response = new NextResponse(null, { status: 204 })
    addCorsHeaders(request, response)
    addSecurityHeaders(response)
    response.headers.set('X-Request-ID', requestId)
    return response
  }

  // API 路由分层限流检查
  if (pathname.startsWith('/api/')) {
    const tier = classifyProxyStrictRateLimit(pathname, method)
    if (tier) {
      const limiter = getTieredLimiter(tier)
      if (limiter && redisCircuitAllowsRequest()) {
        try {
          const forwarded = request.headers.get('x-forwarded-for')
          const ip =
            forwarded?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || 'anonymous'
          const { success, limit, remaining, reset } = await limitThroughCircuit(limiter, ip)

          if (!success) {
            const retryAfter = Math.ceil((reset - Date.now()) / 1000)
            const rateLimitResponse = NextResponse.json(
              { success: false, error: '请求过于频繁，请稍后再试', code: 'RATE_LIMIT_EXCEEDED' },
              { status: 429 }
            )
            rateLimitResponse.headers.set('Retry-After', String(Math.max(1, retryAfter)))
            rateLimitResponse.headers.set('X-RateLimit-Limit', limit.toString())
            rateLimitResponse.headers.set('X-RateLimit-Remaining', remaining.toString())
            rateLimitResponse.headers.set('X-RateLimit-Reset', reset.toString())
            rateLimitResponse.headers.set('X-Request-ID', requestId)
            addCorsHeaders(request, rateLimitResponse)
            return rateLimitResponse
          }
        } catch {
          // Intentionally swallowed: rate limit check failure uses fail-open policy to avoid blocking legitimate requests
        }
      }
    }
  }

  // 检查受保护路由的认证（仅 API 路由）
  // 页面路由让客户端自己处理认证，避免 cookie 检查不准确导致的错误重定向
  if (isProtectedRoute(pathname, method) && pathname.startsWith('/api/')) {
    const hasAuth = hasValidAuthHeader(request) || hasSessionCookie(request)

    if (!hasAuth) {
      // API 路由返回 401
      const response = NextResponse.json(
        {
          success: false,
          error: {
            code: 'UNAUTHORIZED',
            message: '未授权，请先登录',
          },
        },
        { status: 401 }
      )
      addCorsHeaders(request, response)
      addSecurityHeaders(response)
      response.headers.set('X-Request-ID', requestId)
      return response
    }
  }

  // CSRF 保护检查
  if (requiresCsrfProtection(pathname, method)) {
    if (!validateCsrf(request)) {
      const response = NextResponse.json(
        {
          success: false,
          error: {
            code: 'CSRF_VALIDATION_FAILED',
            message: 'CSRF 验证失败，请刷新页面重试',
          },
        },
        { status: 403 }
      )
      addCorsHeaders(request, response)
      addSecurityHeaders(response)
      response.headers.set('X-Request-ID', requestId)
      return response
    }
  }

  // Auth-protected page routes: handled client-side via useAuthSession hook.
  // Server-side redirect disabled because auth uses localStorage (not cookies),
  // so proxy cannot validate session. Each protected page does its own client redirect.

  // /hashtag/[tag]: pages render under loading.tsx, so the status is committed
  // as 200 before the page can call notFound(). Decide existence here, where a
  // real 404 is still possible (bounded, fail-open; null for every other path).
  const hashtagGate = await gateHashtagPage(request)
  let response: NextResponse
  if (hashtagGate?.notFound) {
    // Rewriting to /404 renders the app not-found page with HTTP 404.
    const notFoundUrl = request.nextUrl.clone()
    notFoundUrl.pathname = '/404'
    notFoundUrl.search = ''
    response = NextResponse.rewrite(notFoundUrl)
  } else if (hashtagGate) {
    response = NextResponse.next({ request: { headers: hashtagGate.requestHeaders } })
  } else {
    // 继续处理请求
    response = NextResponse.next()
  }

  // 添加请求 ID
  response.headers.set('X-Request-ID', requestId)

  // 检测是否是 HTML 页面请求
  const acceptHeader = request.headers.get('accept') || ''
  const isHtmlPage = !pathname.startsWith('/api/') && acceptHeader.includes('text/html')

  // 添加安全头
  addSecurityHeaders(response, isHtmlPage)

  // API 路由添加 CORS 头
  if (pathname.startsWith('/api/')) {
    addCorsHeaders(request, response)
  }

  return response
}

// 配置代理匹配的路由
export const config = {
  matcher: [
    /*
     * 匹配所有路由，除了：
     * - _next/static (静态文件)
     * - _next/image (图片优化)
     * - favicon.ico, sitemap.xml, robots.txt
     */
    '/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt).*)',
  ],
}
