import { BASE_URL } from '@/lib/constants/urls'
import type { Metadata } from 'next'
import { tokens, alpha } from '@/lib/design-tokens'
import { ApiPricingSection } from './ApiPricingSection'
import { isStripePaymentRuntimeReady, STRIPE_API_PRICE_IDS } from '@/lib/stripe'
import { getServerTranslation } from '@/lib/i18n/server'
import { getHeroStats } from '@/lib/data/hero-stats'
import { buildProductFactsSnapshot } from '@/lib/config/product-facts'

// Stable, XSS-safe anchor id for an endpoint name.
function epId(name: string): string {
  return (
    'endpoint-' +
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
  )
}

type Translate = (key: string) => string

// Fill `{name}` placeholders in a translated string.
function fill(t: Translate, desc: { key: string; vars?: Record<string, string> }): string {
  let text = t(desc.key)
  for (const [k, v] of Object.entries(desc.vars ?? {})) text = text.replace(`{${k}}`, v)
  return text
}

// Render a translated sentence whose `{name}` placeholders are inline code tokens.
function withCode(text: string, codes: Record<string, string>, style: React.CSSProperties) {
  return text.split(/(\{\w+\})/).map((part, i) => {
    const m = /^\{(\w+)\}$/.exec(part)
    if (m && codes[m[1]] !== undefined) {
      return (
        <code key={i} style={style}>
          {codes[m[1]]}
        </code>
      )
    }
    return part
  })
}

export const metadata: Metadata = {
  title: 'API Documentation — Arena Data API',
  description:
    'Access cross-exchange crypto trader rankings, performance data, and search. Free tier: 100 requests/day.',
  alternates: { canonical: `${BASE_URL}/api-docs` },
}

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

const ENDPOINTS = [
  {
    name: 'Rankings',
    method: 'GET',
    path: '/api/v3?endpoint=rankings',
    descriptionKey: 'apiDocsEpRankingsDesc',
    params: [
      {
        name: 'platform',
        required: false,
        description: { key: 'apiDocsParamPlatformExample' },
      },
      { name: 'period', required: false, description: { key: 'apiDocsParamPeriod' } },
      {
        name: 'limit',
        required: false,
        description: { key: 'apiDocsParamRange', vars: { range: '1-200', value: '50' } },
      },
      { name: 'offset', required: false, description: { key: 'apiDocsParamOffset' } },
    ],
    example: {
      curl: `curl "https://www.arenafi.org/api/v3?endpoint=rankings&platform=binance_futures&period=90D&limit=3"`,
      response: `{
  "success": true,
  "data": [
    {
      "traderKey": "abc123",
      "handle": "TopTrader",
      "platform": "binance_futures",
      "roi": 245.5,
      "pnl": 89000,
      "arenaScore": 87.3,
      "rank": 1,
      "winRate": 68.5,
      "maxDrawdown": -12.3
    }
  ],
  "meta": {
    "total": 500,
    "endpoint": "rankings",
    "version": "v3",
    "rate_limit": { "daily_limit": 100, "remaining": 99 }
  }
}`,
    },
  },
  {
    name: 'Trader Detail',
    method: 'GET',
    path: '/api/v3?endpoint=trader',
    descriptionKey: 'apiDocsEpTraderDetailDesc',
    params: [
      { name: 'platform', required: true, description: { key: 'apiDocsParamPlatformKey' } },
      { name: 'trader_key', required: true, description: { key: 'apiDocsParamTraderKey' } },
    ],
    example: {
      curl: `curl "https://www.arenafi.org/api/v3?endpoint=trader&platform=binance_futures&trader_key=abc123"`,
      response: `{
  "success": true,
  "data": {
    "profile": {
      "handle": "TopTrader",
      "platform": "binance_futures",
      "avatarUrl": "..."
    },
    "performance": {
      "roi_90d": 245.5,
      "pnl": 89000,
      "arena_score": 87.3,
      "rank": 1
    },
    "equityCurve": {
      "90D": [{ "date": "2026-01-01", "roi": 10.5, "pnl": 1050 }]
    }
  },
  "meta": { "endpoint": "trader", "version": "v3" }
}`,
    },
  },
  {
    name: 'Search',
    method: 'GET',
    path: '/api/v3?endpoint=search',
    descriptionKey: 'apiDocsEpSearchDesc',
    params: [
      { name: 'q', required: true, description: { key: 'apiDocsParamQuery' } },
      {
        name: 'limit',
        required: false,
        description: { key: 'apiDocsParamRange', vars: { range: '1-100', value: '20' } },
      },
      { name: 'platform', required: false, description: { key: 'apiDocsParamPlatformFilter' } },
    ],
    example: {
      curl: `curl "https://www.arenafi.org/api/v3?endpoint=search&q=whale&limit=5"`,
      response: `{
  "success": true,
  "data": [
    {
      "traderKey": "whale_master",
      "handle": "WhaleMaster",
      "platform": "bybit",
      "roi": 180.2,
      "arenaScore": 82.1
    }
  ],
  "meta": { "total": 12, "endpoint": "search", "version": "v3" }
}`,
    },
  },
  {
    name: 'Platforms',
    method: 'GET',
    path: '/api/v3?endpoint=platforms',
    descriptionKey: 'apiDocsEpPlatformsDesc',
    params: [],
    example: {
      curl: `curl "https://www.arenafi.org/api/v3?endpoint=platforms"`,
      response: `{
  "success": true,
  "data": [
    {
      "key": "binance_futures",
      "name": "Binance",
      "type": "futures",
      "traderCount": 4200
    },
    {
      "key": "hyperliquid",
      "name": "Hyperliquid",
      "type": "web3",
      "traderCount": 3100
    }
  ],
  "meta": { "total": 28, "endpoint": "platforms", "version": "v3" }
}`,
    },
  },
  {
    name: 'History',
    method: 'GET',
    path: '/api/v3?endpoint=history',
    descriptionKey: 'apiDocsEpHistoryDesc',
    params: [
      { name: 'platform', required: true, description: { key: 'apiDocsParamPlatformKey' } },
      { name: 'trader_key', required: true, description: { key: 'apiDocsParamTraderKey' } },
      {
        name: 'days',
        required: false,
        description: { key: 'apiDocsParamRange', vars: { range: '1-90', value: '30' } },
      },
    ],
    example: {
      curl: `curl "https://www.arenafi.org/api/v3?endpoint=history&platform=binance_futures&trader_key=abc123&days=7"`,
      response: `{
  "success": false,
  "error": {
    "code": "TRADER_HISTORY_NOT_PUBLISHED",
    "message": "Trader history is not published: snapshot provenance is unverified"
  }
}`,
    },
  },
  {
    name: 'Bulk',
    method: 'GET',
    path: '/api/v3?endpoint=bulk',
    descriptionKey: 'apiDocsEpBulkDesc',
    params: [
      { name: 'period', required: false, description: { key: 'apiDocsParamPeriod' } },
      {
        name: 'limit',
        required: false,
        description: { key: 'apiDocsParamRange', vars: { range: '1-500', value: '100' } },
      },
    ],
    example: {
      curl: `curl -H "X-API-Key: your_api_key" \\
  "https://www.arenafi.org/api/v3?endpoint=bulk&period=90D&limit=200"`,
      response: `{
  "success": true,
  "data": [
    {
      "traderKey": "abc123",
      "handle": "TopTrader",
      "platform": "binance_futures",
      "roi": 245.5,
      "pnl": 89000,
      "arenaScore": 87.3,
      "rank": 1
    }
  ],
  "meta": { "total": 8493, "endpoint": "bulk", "version": "v3" }
}`,
    },
  },
]

const CODE_EXAMPLES = {
  curl: `curl -H "X-API-Key: your_api_key" \\
  "https://www.arenafi.org/api/v3?endpoint=rankings&limit=10"`,
  python: `import requests

resp = requests.get(
    "https://www.arenafi.org/api/v3",
    params={"endpoint": "rankings", "limit": 10},
    headers={"X-API-Key": "your_api_key"},
)
traders = resp.json()["data"]`,
  javascript: `const res = await fetch(
  "https://www.arenafi.org/api/v3?endpoint=rankings&limit=10",
  { headers: { "X-API-Key": "your_api_key" } }
);
const { data: traders } = await res.json();`,
}

// ---------------------------------------------------------------------------
// Styles (shared)
// ---------------------------------------------------------------------------

const card = {
  padding: tokens.spacing[5],
  borderRadius: tokens.radius.lg,
  background: 'var(--color-bg-secondary)',
  border: '1px solid var(--color-border-primary)',
} as const

const mono = tokens.typography.fontFamily.mono.join(', ')
const sans = tokens.typography.fontFamily.sans.join(', ')

const codeBadge = {
  padding: '2px 8px',
  borderRadius: 4,
  background: 'var(--color-bg-tertiary)',
  fontFamily: mono,
  fontSize: 12,
} as const

const preBlock = {
  padding: tokens.spacing[4],
  // Leave a top gutter for the absolutely-positioned copy button so it never
  // covers the first line of code; long lines scroll horizontally instead.
  paddingTop: 40,
  borderRadius: tokens.radius.md,
  background: 'var(--color-bg-tertiary)',
  fontFamily: mono,
  fontSize: 13,
  overflow: 'auto' as const,
  lineHeight: 1.6,
} as const

const copyBtn = {
  position: 'absolute' as const,
  top: 8,
  right: 8,
  padding: '4px 10px',
  borderRadius: tokens.radius.sm,
  background: 'var(--color-bg-secondary)',
  border: '1px solid var(--color-border-primary)',
  color: 'var(--color-text-secondary)',
  fontFamily: sans,
  fontSize: 11,
  fontWeight: 600,
  cursor: 'pointer',
  zIndex: 1,
} as const

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default async function ApiDocsPage() {
  const productFacts = buildProductFactsSnapshot(await getHeroStats())
  const { t } = await getServerTranslation()

  return (
    <div
      style={{
        maxWidth: 960,
        margin: '0 auto',
        padding: `${tokens.spacing[8]} ${tokens.spacing[5]}`,
        color: 'var(--color-text-primary)',
        fontFamily: sans,
      }}
    >
      <style
        dangerouslySetInnerHTML={{
          __html: `
.apiEndpointsLayout{display:grid;grid-template-columns:minmax(0,1fr);gap:24px}
.apiEndpointIndex ul{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:8px}
.apiEndpointIndex a{display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:8px;text-decoration:none;color:var(--color-text-secondary);font-size:13px;border:1px solid var(--color-border-primary)}
.apiEndpointIndex a:hover{color:var(--color-text-primary);background:var(--color-bg-tertiary)}
@media(min-width:880px){
  .apiEndpointsLayout{grid-template-columns:200px minmax(0,1fr);align-items:start}
  .apiEndpointIndex{position:sticky;top:88px}
  .apiEndpointIndex ul{flex-direction:column;gap:4px}
  .apiEndpointIndex a{border:none;padding:6px 8px}
}
`,
        }}
      />

      {/* Hero */}
      <div style={{ marginBottom: tokens.spacing[10], textAlign: 'center' }}>
        <h1
          style={{
            fontSize: 'clamp(28px, 3.5vw, 40px)',
            fontWeight: tokens.typography.fontWeight.black,
            letterSpacing: '-0.02em',
            lineHeight: 1.15,
            marginBottom: tokens.spacing[3],
          }}
        >
          Arena Data API
        </h1>
        <p
          style={{
            fontSize: tokens.typography.fontSize.lg,
            color: 'var(--color-text-secondary)',
            lineHeight: 1.6,
            maxWidth: 640,
            margin: '0 auto',
          }}
        >
          {t('apiDocsHeroSubtitle')
            .replace(
              '{boards}',
              productFacts.sourceBoardCount === null
                ? t('apiDocsBoardsLive')
                : t('apiDocsBoardsCount').replace('{count}', String(productFacts.sourceBoardCount))
            )
            .replace('{refresh}', productFacts.leaderboardRefreshLabel)}
        </p>
      </div>

      {/* Pricing tiers (client component with Stripe checkout) */}
      {/* Server-only readiness: only a boolean crosses to the client (#776). */}
      <ApiPricingSection
        starterCheckoutReady={
          isStripePaymentRuntimeReady() && Boolean(STRIPE_API_PRICE_IDS.starter)
        }
      />

      {/* Quick start */}
      <section style={{ marginBottom: tokens.spacing[10] }}>
        <h2
          style={{
            fontSize: tokens.typography.fontSize.xl,
            fontWeight: 700,
            marginBottom: tokens.spacing[5],
          }}
        >
          {t('apiDocsQuickStart')}
        </h2>

        <div style={{ ...card, marginBottom: tokens.spacing[4] }}>
          <h3
            style={{
              fontSize: tokens.typography.fontSize.sm,
              fontWeight: 600,
              marginBottom: tokens.spacing[2],
              color: 'var(--color-text-secondary)',
            }}
          >
            {t('apiDocsAuthentication')}
          </h3>
          <p
            style={{
              fontSize: tokens.typography.fontSize.sm,
              color: 'var(--color-text-secondary)',
              marginBottom: tokens.spacing[3],
              lineHeight: 1.6,
            }}
          >
            {withCode(t('apiDocsAuthDesc'), { header: 'X-API-Key' }, codeBadge)}
          </p>

          {Object.entries(CODE_EXAMPLES).map(([lang, code]) => (
            <div key={lang} style={{ marginBottom: tokens.spacing[3] }}>
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  textTransform: 'uppercase' as const,
                  color: 'var(--color-text-tertiary)',
                  marginBottom: tokens.spacing[1],
                  letterSpacing: '0.05em',
                }}
              >
                {lang}
              </div>
              <div data-copy-block style={{ position: 'relative' }}>
                <button type="button" data-copy-btn style={copyBtn}>
                  {t('copy')}
                </button>
                <pre tabIndex={0} style={preBlock}>
                  {code}
                </pre>
              </div>
            </div>
          ))}
        </div>

        <div style={card}>
          <h3
            style={{
              fontSize: tokens.typography.fontSize.sm,
              fontWeight: 600,
              marginBottom: tokens.spacing[2],
              color: 'var(--color-text-secondary)',
            }}
          >
            {t('apiDocsBaseUrl')}
          </h3>
          <div data-copy-block style={{ position: 'relative' }}>
            <button type="button" data-copy-btn style={copyBtn}>
              {t('copy')}
            </button>
            <pre tabIndex={0} style={{ ...preBlock, fontSize: 14 }}>
              https://www.arenafi.org/api/v3
            </pre>
          </div>
          <p
            style={{
              fontSize: 12,
              color: 'var(--color-text-tertiary)',
              marginTop: tokens.spacing[2],
            }}
          >
            {withCode(t('apiDocsBaseUrlNote'), { param: 'endpoint' }, codeBadge)}
          </p>
        </div>

        <div style={{ ...card, marginTop: tokens.spacing[4] }}>
          <h3
            style={{
              fontSize: tokens.typography.fontSize.sm,
              fontWeight: 600,
              marginBottom: tokens.spacing[2],
              color: 'var(--color-text-secondary)',
            }}
          >
            {t('apiDocsCsvTitle')}
          </h3>
          <p
            style={{
              fontSize: tokens.typography.fontSize.sm,
              color: 'var(--color-text-secondary)',
              marginBottom: tokens.spacing[3],
              lineHeight: 1.6,
            }}
          >
            {withCode(t('apiDocsCsvDesc'), { param: 'format=csv' }, codeBadge)}
          </p>
          <div data-copy-block style={{ position: 'relative' }}>
            <button type="button" data-copy-btn style={copyBtn}>
              {t('copy')}
            </button>
            <pre tabIndex={0} style={preBlock}>
              {`curl "https://www.arenafi.org/api/v3?endpoint=rankings&period=90D&limit=200&format=csv"`}
            </pre>
          </div>
        </div>
      </section>

      {/* Endpoints */}
      <section id="endpoints" style={{ marginBottom: tokens.spacing[10] }}>
        <h2
          style={{
            fontSize: tokens.typography.fontSize.xl,
            fontWeight: 700,
            marginBottom: tokens.spacing[5],
          }}
        >
          {t('apiDocsEndpoints')}
        </h2>

        <div className="apiEndpointsLayout">
          <nav className="apiEndpointIndex" aria-label={t('apiDocsOnThisPage')}>
            <ul>
              {ENDPOINTS.map((ep) => (
                <li key={ep.name}>
                  <a href={`#${epId(ep.name)}`}>
                    <span
                      style={{
                        fontFamily: mono,
                        fontSize: 10,
                        fontWeight: 700,
                        color: 'var(--color-accent-success)',
                      }}
                    >
                      {ep.method}
                    </span>
                    {ep.name}
                  </a>
                </li>
              ))}
            </ul>
          </nav>

          <div className="apiEndpointList">
            {ENDPOINTS.map((ep) => (
              <div
                key={ep.name}
                id={epId(ep.name)}
                style={{ ...card, marginBottom: tokens.spacing[5], scrollMarginTop: 88 }}
              >
                {/* Name (heading + anchor target) */}
                <h3
                  style={{
                    fontSize: tokens.typography.fontSize.lg,
                    fontWeight: 700,
                    marginTop: 0,
                    marginBottom: tokens.spacing[3],
                  }}
                >
                  {ep.name}
                </h3>
                {/* Method + path */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: tokens.spacing[3],
                    marginBottom: tokens.spacing[3],
                  }}
                >
                  <span
                    style={{
                      padding: '2px 10px',
                      borderRadius: tokens.radius.sm,
                      background: alpha(tokens.colors.accent.success, 15),
                      color: 'var(--color-accent-success)',
                      fontSize: 12,
                      fontWeight: 700,
                      fontFamily: mono,
                    }}
                  >
                    {ep.method}
                  </span>
                  <code
                    style={{
                      fontSize: tokens.typography.fontSize.base,
                      fontWeight: tokens.typography.fontWeight.semibold,
                      fontFamily: mono,
                      wordBreak: 'break-all',
                    }}
                  >
                    {ep.path}
                  </code>
                </div>
                <p
                  style={{
                    fontSize: tokens.typography.fontSize.sm,
                    color: 'var(--color-text-secondary)',
                    marginBottom: tokens.spacing[4],
                    lineHeight: 1.6,
                  }}
                >
                  {t(ep.descriptionKey)}
                </p>

                {/* Parameters */}
                <h4
                  style={{
                    fontSize: 13,
                    fontWeight: 600,
                    marginBottom: tokens.spacing[2],
                    color: 'var(--color-text-secondary)',
                  }}
                >
                  {t('apiDocsParameters')}
                </h4>
                <div
                  style={{
                    borderRadius: tokens.radius.md,
                    border: '1px solid var(--color-border-primary)',
                    overflow: 'hidden',
                    marginBottom: tokens.spacing[4],
                  }}
                >
                  {ep.params.map((p, i) => (
                    <div
                      key={p.name}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '120px 70px minmax(0, 1fr)',
                        gap: tokens.spacing[3],
                        padding: '8px 12px',
                        fontSize: 13,
                        borderBottom:
                          i < ep.params.length - 1
                            ? '1px solid var(--color-border-primary)'
                            : undefined,
                        background: i % 2 === 0 ? 'var(--color-bg-tertiary)' : 'transparent',
                      }}
                    >
                      <code style={{ fontFamily: mono, fontWeight: 600 }}>{p.name}</code>
                      <span style={{ color: 'var(--color-text-tertiary)', fontSize: 12 }}>
                        {p.required ? t('apiDocsRequired') : t('apiDocsOptional')}
                      </span>
                      <span style={{ color: 'var(--color-text-secondary)' }}>
                        {fill(t, p.description)}
                      </span>
                    </div>
                  ))}
                </div>

                {/* Example */}
                <h4
                  style={{
                    fontSize: 13,
                    fontWeight: 600,
                    marginBottom: tokens.spacing[2],
                    color: 'var(--color-text-secondary)',
                  }}
                >
                  {t('apiDocsExample')}
                </h4>
                <div
                  data-copy-block
                  style={{ position: 'relative', marginBottom: tokens.spacing[2] }}
                >
                  <button type="button" data-copy-btn style={copyBtn}>
                    {t('copy')}
                  </button>
                  <pre
                    tabIndex={0}
                    style={{
                      ...preBlock,
                      fontSize: 12,
                      color: 'var(--color-accent-success)',
                    }}
                  >
                    {ep.example.curl}
                  </pre>
                </div>
                <div data-copy-block style={{ position: 'relative' }}>
                  <button type="button" data-copy-btn style={copyBtn}>
                    {t('copy')}
                  </button>
                  <pre tabIndex={0} style={{ ...preBlock, fontSize: 11, maxHeight: 320 }}>
                    {ep.example.response}
                  </pre>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Copy-to-clipboard wiring (progressive enhancement) */}
      <script
        dangerouslySetInnerHTML={{
          __html: `(function(){
var COPY=${JSON.stringify(t('copy'))},COPIED=${JSON.stringify(t('copied'))};
document.addEventListener("click",function(e){
var btn=e.target&&e.target.closest?e.target.closest("[data-copy-btn]"):null;
if(!btn)return;
var block=btn.closest("[data-copy-block]");if(!block)return;
var pre=block.querySelector("pre");if(!pre)return;
var text=pre.innerText||pre.textContent||"";
if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(text).then(function(){btn.textContent=COPIED;setTimeout(function(){btn.textContent=COPY;},1500);}).catch(function(){});}
});
})();`,
        }}
      />

      {/* Rate limits */}
      <section style={{ marginBottom: tokens.spacing[10] }}>
        <h2
          style={{
            fontSize: tokens.typography.fontSize.xl,
            fontWeight: 700,
            marginBottom: tokens.spacing[5],
          }}
        >
          {t('apiDocsRateLimits')}
        </h2>
        <div style={card}>
          <div
            style={{
              display: 'grid',
              // Phones stack the tiers instead of squeezing three columns.
              gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
              gap: tokens.spacing[4],
            }}
          >
            {[
              { tier: 'Free', limit: t('apiPlanFreeLimits'), auth: t('apiDocsRateAuthNone') },
              {
                tier: t('apiPlanStarterName'),
                limit: t('apiPlanStarterLimits'),
                auth: t('apiDocsRateAuthKey'),
              },
              {
                tier: t('apiPlanProName'),
                limit: t('apiPlanProLimits'),
                auth: t('apiDocsRateAuthKey'),
              },
            ].map((r) => (
              <div key={r.tier}>
                <div
                  style={{
                    fontSize: tokens.typography.fontSize.sm,
                    fontWeight: 600,
                    marginBottom: tokens.spacing[1],
                  }}
                >
                  {r.tier}
                </div>
                <div
                  style={{
                    fontSize: tokens.typography.fontSize.xs,
                    color: 'var(--color-text-secondary)',
                    marginBottom: 2,
                  }}
                >
                  {r.limit}
                </div>
                <div style={{ fontSize: 11, color: 'var(--color-text-tertiary)' }}>{r.auth}</div>
              </div>
            ))}
          </div>
          <p
            style={{
              fontSize: 12,
              color: 'var(--color-text-tertiary)',
              marginTop: tokens.spacing[4],
              lineHeight: 1.6,
            }}
          >
            {withCode(
              t('apiDocsRateNote'),
              { meta: 'meta.rate_limit', status: '429', retry: 'Retry-After' },
              codeBadge
            )}
          </p>
        </div>
      </section>

      {/* CTA */}
      <div
        style={{
          ...card,
          textAlign: 'center',
          padding: tokens.spacing[8],
        }}
      >
        <h2
          style={{
            fontSize: tokens.typography.fontSize.lg,
            fontWeight: 700,
            marginBottom: tokens.spacing[2],
          }}
        >
          {t('apiDocsCtaTitle')}
        </h2>
        <p
          style={{
            fontSize: tokens.typography.fontSize.sm,
            color: 'var(--color-text-secondary)',
            marginBottom: tokens.spacing[5],
          }}
        >
          {t('apiDocsCtaLine1')}
          <br />
          {t('apiDocsCtaLine2')}
        </p>
        <div style={{ display: 'flex', justifyContent: 'center', gap: tokens.spacing[3] }}>
          <a
            href="#endpoints"
            style={{
              display: 'inline-block',
              padding: '10px 28px',
              borderRadius: tokens.radius.md,
              background: 'var(--color-brand-deep)',
              color: '#fff',
              fontSize: 14,
              fontWeight: 600,
              textDecoration: 'none',
            }}
          >
            {t('apiDocsTryApi')}
          </a>
          <a
            href="/settings#api-keys"
            style={{
              display: 'inline-block',
              padding: '10px 28px',
              borderRadius: tokens.radius.md,
              background: 'var(--color-bg-tertiary)',
              color: 'var(--color-text-primary)',
              fontSize: 14,
              fontWeight: 600,
              textDecoration: 'none',
              border: '1px solid var(--color-border-primary)',
            }}
          >
            {t('apiDocsGetKey')}
          </a>
        </div>
      </div>
    </div>
  )
}
