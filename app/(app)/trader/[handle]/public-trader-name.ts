import { formatDisplayName } from '@/app/components/ranking/utils'

/**
 * #1509: the name the server-rendered parts of the page publish (title and
 * og/twitter text, JSON-LD, summary and its similar-trader links; the share
 * image itself is /api/og/trader, #1515). An exchange-masked e-mail or UID ("ama***@gmail.com",
 * "85*****1") reads "<Exchange> #<id tail>", as the page header shows it; any
 * other name — wallet addresses included — stays whole for search.
 */
export function publicTraderName(name: string, platform?: string, traderId?: string): string {
  return name.includes('*') || name.startsWith('中台未注册')
    ? formatDisplayName(name, platform, traderId)
    : name
}
