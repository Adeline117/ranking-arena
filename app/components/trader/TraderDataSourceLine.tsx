'use client'

import { tokens } from '@/lib/design-tokens'
import InfoTooltip from '@/app/components/ui/InfoTooltip'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { SOURCE_TYPE_MAP } from '@/lib/constants/exchanges'
import { exchangeDisplayName, knownExchangeKey } from './exchange-display-name'
import { getCopyTradeUrl, getDexUrl } from '@/lib/utils/copy-trade'
import { describeDataTime, earlierValuesAsOf } from '@/lib/utils/data-time'
import { formatTimeAgo } from '@/lib/utils/date'

const TYPE_KEY = {
  futures: 'exchangePageTypeFutures',
  spot: 'exchangePageTypeSpot',
  web3: 'exchangePageTypeDefi',
} as const

const UNLIKELY_TRADER_KEY = '\u0000arena-no-such-trader\u0000'

/**
 * The trader's own page on the exchange, or null. Some sources only have a
 * listing or home page in the URL map; that is not "the original page" for
 * this trader. A URL qualifies only when it changes with the trader: the same
 * lookup for a different trader must give a different address.
 */
export function traderOriginalPageUrl(
  source: string,
  traderKey: string,
  handle?: string | null
): string | null {
  if (!traderKey) return null
  const build = (key: string, name?: string) =>
    getCopyTradeUrl(source, key, name) ?? getDexUrl(source, key)
  const url = build(traderKey, handle ?? undefined)
  if (!url) return null
  return url === build(UNLIKELY_TRADER_KEY, UNLIKELY_TRADER_KEY) ? null : url
}

/**
 * Board type of a profile source. A serving slug states it in its suffix
 * (`blofin_futures`, `okx_spot`); otherwise the configured exchange decides.
 */
function boardTypeOf(source: string): keyof typeof TYPE_KEY | null {
  const slug = source.toLowerCase()
  if (slug.endsWith('_futures')) return 'futures'
  if (slug.endsWith('_spot')) return 'spot'
  const key = knownExchangeKey(source)
  const type = key ? SOURCE_TYPE_MAP[key] : undefined
  return type && type in TYPE_KEY ? (type as keyof typeof TYPE_KEY) : null
}

/**
 * "Where do these numbers come from, and how old are they" (#954): which
 * exchange leaderboard, the exchange data time, and a link to the trader's
 * page there. `asOf` must be a source-capture time (see header-data-time.ts);
 * an unusable value reads as unknown, never as "now".
 */
export default function TraderDataSourceLine({
  source,
  traderKey,
  handle,
  asOf,
  oldestValueAsOf,
  sourceAliases,
  derivedPeriod = false,
}: {
  source: string | null | undefined
  /**
   * Public names the page verified for the same account (a serving slug such
   * as `blofin_futures` is `blofin` in the exchange URL map).
   */
  sourceAliases?: readonly string[] | null
  traderKey: string | null | undefined
  handle?: string | null
  asOf: string | null | undefined
  /** #1460: capture time of the row's oldest published value (native period). */
  oldestValueAsOf?: string | null
  /**
   * The exchange has no leaderboard for the period shown; its figures are
   * assembled from each trader's own profile page (#1264). Decided by the
   * caller from the source capabilities, never from the source name.
   */
  derivedPeriod?: boolean
}) {
  const { t, language } = useLanguage()
  if (!source) return null

  const boardTemplate = t('traderDataSourceBoard')
  // The full dictionary loads after mount; never print a bare key meanwhile.
  if (boardTemplate === 'traderDataSourceBoard') return null

  // A serving slug (`blofin_futures`) reads as its exchange, never the slug.
  const name = exchangeDisplayName(source) ?? source
  const boardType = boardTypeOf(source)
  const typeKey = boardType ? TYPE_KEY[boardType] : null
  const derivedTemplate = t('traderDataSourceDerived')
  // Same guard as above for the derived wording; fall back to saying nothing
  // about a leaderboard rather than claiming one that does not exist.
  const useDerived = derivedPeriod && derivedTemplate !== 'traderDataSourceDerived'
  const board = (useDerived ? derivedTemplate : boardTemplate)
    .replace('{exchange}', name)
    .replace('{type}', typeKey ? t(typeKey) : '')
    // A source with no known board type leaves empty brackets behind.
    .replace(/\s*[（(]\s*[）)]/, '')

  const dataTime = describeDataTime(asOf)
  const earlier = useDerived ? null : earlierValuesAsOf(asOf, oldestValueAsOf)
  const earlierTemplate = t('traderDataSourceEarlierValues')
  let url: string | null = null
  for (const name of [source, ...(sourceAliases ?? [])]) {
    url = traderOriginalPageUrl(name, traderKey ?? '', handle)
    if (url) break
  }

  return (
    <p
      data-testid="trader-data-source"
      style={{
        margin: `${tokens.spacing[2]} 0 0`,
        color: tokens.colors.text.tertiary,
        fontSize: tokens.typography.fontSize.xs,
        lineHeight: 1.6,
      }}
    >
      {t('provenanceSource')}: {board}
      {useDerived && (
        // An info control, not a bare title attribute: it opens on tap and on
        // keyboard focus, so phone and keyboard users get the explanation too.
        <span data-derived-period style={{ marginLeft: 4 }}>
          <InfoTooltip text={t('traderDataSourceDerivedTip')} />
        </span>
      )}
      {' · '}
      {dataTime.iso ? (
        <>
          {/* For a derived period this is still the whole board's time, not
              each row's; say so until the per-row time is published (#1199). */}
          {t(useDerived ? 'traderDataSourceBoardTime' : 'traderDataSourceTime')}{' '}
          {/* One text node: the local clock and the relative age differ between
              server and browser, which suppressHydrationWarning covers only for
              text, not for a different element tree. */}
          <time dateTime={dataTime.iso} suppressHydrationWarning>
            {`${new Date(dataTime.iso).toLocaleString(language)} (${formatTimeAgo(dataTime.iso, language)})`}
          </time>
        </>
      ) : (
        t('traderDataSourceTimeUnknown')
      )}
      {earlier && earlierTemplate !== 'traderDataSourceEarlierValues' && (
        <>
          {' · '}
          {/* #1460: a metric on this row was captured before the board time. */}
          <span data-earlier-values suppressHydrationWarning>
            {earlierTemplate.replace('{time}', formatTimeAgo(earlier, language))}
          </span>
        </>
      )}
      {url && (
        <>
          {' · '}
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer nofollow"
            style={{ color: tokens.colors.accent.primary, textDecoration: 'underline' }}
          >
            {t('traderDataSourceOriginal').replace('{exchange}', name)}
            <span aria-hidden="true"> ↗</span>
          </a>
        </>
      )}
    </p>
  )
}
