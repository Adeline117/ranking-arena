/**
 * 登录墙上下文：根据登录后要回跳的站内路径，返回一句说明"为什么要登录"的文案键。
 * 两种参数名都支持（returnUrl 为主，历史遗留的 redirect 兼容）。
 */

const CONTEXT_RULES: ReadonlyArray<{ prefix: string; key: string }> = [
  { prefix: '/compare', key: 'loginContextCompare' },
  { prefix: '/messages', key: 'loginContextMessages' },
  { prefix: '/inbox', key: 'loginContextMessages' },
  { prefix: '/channels', key: 'loginContextChannels' },
  { prefix: '/notifications', key: 'loginContextNotifications' },
  { prefix: '/api-docs', key: 'loginContextApi' },
]

export function readLoginReturnParam(params: { get(name: string): string | null }): string | null {
  return params.get('returnUrl') || params.get('redirect')
}

export function loginContextKey(returnPath: string | null | undefined): string | null {
  if (!returnPath || !returnPath.startsWith('/') || returnPath.startsWith('//')) return null
  const path = returnPath.split(/[?#]/)[0]
  for (const rule of CONTEXT_RULES) {
    if (path === rule.prefix || path.startsWith(`${rule.prefix}/`)) return rule.key
  }
  return null
}
