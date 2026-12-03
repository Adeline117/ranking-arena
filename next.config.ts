import type { NextConfig } from 'next'
// Internal Next.js path (not a public API): it can move in a Next upgrade. If it
// does, lib/seo/__tests__/html-limited-bots.test.ts fails first and says what to do.
import { HTML_LIMITED_BOT_UA_RE } from 'next/dist/shared/lib/router/utils/html-bots'
// withSentryConfig REMOVED — it injects ~194KB Sentry SDK into every page's
// initial bundle, blocking LCP. Sentry is now loaded entirely via
// instrumentation-client.ts (requestIdleCallback + dynamic import).
// Source maps are uploaded via sentry-cli in CI.

// Bundle Analyzer 条件导入
/* eslint-disable @typescript-eslint/no-require-imports */
/** Webpack filesystem-cache entries unused this long are dropped (see webpack()). */
const WEBPACK_CACHE_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000

const withBundleAnalyzer =
  process.env.ANALYZE === 'true'
    ? require('@next/bundle-analyzer')({ enabled: true })
    : (config: NextConfig) => config
/* eslint-enable @typescript-eslint/no-require-imports */

const nextConfig = {
  /* config options here */

  // React Compiler — auto-memoizes components & hooks via SWC + Babel plugin.
  // Eliminates manual useMemo/useCallback in 964 components (all passed healthcheck).
  // https://react.dev/learn/react-compiler/introduction
  reactCompiler: true,

  // Googlebot 默认被 Next 归为「会执行脚本」的爬虫，动态页的 <title>、canonical、
  // robots 标签因此被流式输出到 <body>。谷歌只认 <head> 里的 canonical/noindex，
  // 渲染被跳过或排队时这些页面就等于「未指定规范网址」。把 Googlebot 并入阻塞
  // 渲染名单（该选项会整体覆盖默认值，所以保留 Next 自带名单再追加）。
  htmlLimitedBots: new RegExp(`Googlebot|${HTML_LIMITED_BOT_UA_RE.source}`, 'i'),

  // ESLint config removed — deprecated in Next.js 16 (invalid config warning).
  // CI runs lint separately via pre-push hook.

  // Turbopack 配置 (Next.js 16 默认) - 处理服务端专用模块在客户端的导入
  turbopack: {
    resolveAlias: {
      // 客户端不需要的 Node.js 模块
      dns: { browser: './lib/stubs/empty.js' },
      'dns/promises': { browser: './lib/stubs/empty.js' },
      net: { browser: './lib/stubs/empty.js' },
      tls: { browser: './lib/stubs/empty.js' },
      fs: { browser: './lib/stubs/empty.js' },
      // Ignore optional wagmi/web3 peer dependencies we don't use
      '@react-native-async-storage/async-storage': './lib/stubs/empty.js',
      '@gemini-wallet/core': './lib/stubs/empty.js',
      porto: './lib/stubs/empty.js',
      'porto/internal': './lib/stubs/empty.js',
      // ClickHouse client is optional — only used when env vars are set
      '@clickhouse/client': './lib/stubs/empty.js',
      // Farcaster SDK — optional Privy peer dep, removed from package.json to save 45MB
      '@farcaster/mini-app-solana': './lib/stubs/empty.js',
      '@farcaster/miniapp-sdk': './lib/stubs/empty.js',
      // Solana programs — optional Privy peer deps for wallet funding.
      // Version conflicts with @solana/kit make these unbuildable;
      // stubbed out since PrivyClientProvider has lazy-load + error boundary.
      '@solana-program/system': './lib/stubs/empty.js',
      '@solana-program/memo': './lib/stubs/empty.js',
      '@solana-program/token': './lib/stubs/empty.js',
      // stripe SDK 的可选 crypto provider —— 仅 Deno/edge 的 SubtleCryptoProvider
      // 用到；Node 运行时走内置 crypto，从不 import 它。serverExternalPackages 拦不住
      // 它（stripe 包内部引用，非我们源码的 require），故 stub 成空，与上面可选 peer 同理。
      '@stripe/crypto': './lib/stubs/empty.js',
    },
  },

  // Webpack config (production builds use webpack for better chunk consolidation)
  webpack: (
    config: Record<string, any>,
    {
      dev,
      isServer,
      webpack,
    }: {
      dev: boolean
      isServer: boolean
      webpack: { IgnorePlugin: new (options: object) => unknown }
    }
  ) => {
    // Vercel restores the previous deployment's build cache. Webpack keeps
    // filesystem-cache entries for 60 days by default, so each deploy adds the
    // changed modules' new versions while the old ones stay: the restored
    // cache grew 626 → 672 MB over five deploys and compiles slowed 90 → 120 s,
    // until the build was OOM-killed on the 8 GB build machine (2026-11-28).
    // Drop entries unused for 3 days so the cache stays about one build's size.
    if (!dev && config.cache && typeof config.cache === 'object') {
      config.cache.maxAge = WEBPACK_CACHE_MAX_AGE_MS
    }
    if (!isServer) {
      config.resolve.alias = {
        ...(config.resolve.alias || {}),
        // Optional Privy Solana funding programs are not used by Arena.
        '@solana-program/system': false,
        '@solana-program/memo': false,
        '@solana-program/token': false,
        // Optional wagmi Tempo connector peer; no Tempo connector is exposed.
        accounts: false,
      }
      config.resolve.fallback = {
        ...config.resolve.fallback,
        dns: false,
        'dns/promises': false,
        net: false,
        tls: false,
        fs: false,
      }

      // Preserve Next.js' client chunk policy. It derives shared chunks from
      // route entrypoints, while the app's dynamic imports keep wallet, auth,
      // chart, Stripe, Supabase, sanitization, and Sentry code off unrelated
      // routes. Replacing it with one named node_modules bucket makes every
      // route pay for a site-wide vendor payload.
    }
    config.plugins.push(
      new webpack.IgnorePlugin({
        resourceRegExp:
          /^(@react-native-async-storage\/async-storage|@gemini-wallet\/core|porto|porto\/internal|@clickhouse\/client|@farcaster\/mini-app-solana|@farcaster\/miniapp-sdk)$/,
      })
    )
    // Production deliberately uses webpack: Turbopack/SWC has emitted invalid
    // Math.pow(base, BigInt(exponent)) for noble-curves, breaking Privy at runtime.
    return config
  },

  // The deploy gate already requires `tsc --noEmit` for this exact SHA. It
  // injects the attestation only into its staged CLI candidate so Vercel does
  // not repeat the expensive type phase after webpack. Git previews and the
  // emergency direct-deploy path do not get this flag and retain Next's check.
  typescript: {
    ignoreBuildErrors: process.env.ARENA_CI_TYPES_ATTESTED === '1',
  },

  // 性能优化
  compress: true,

  // 图片优化 - CDN 优化配置
  images: {
    // 优先使用 AVIF（更小），回退到 WebP
    formats: ['image/avif', 'image/webp'],

    localPatterns: [
      {
        pathname: '/stickers/**',
      },
      {
        pathname: '/icons/**',
      },
      {
        pathname: '/logo-symbol.png',
      },
      {
        pathname: '/logo-symbol-56.png',
      },
    ],

    // 远程图片域名白名单
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'cdn.arenafi.org',
      },
      {
        protocol: 'https',
        hostname: 'books.google.com',
      },
      // User avatars (seed data + placeholder services)
      {
        protocol: 'https',
        hostname: 'i.pravatar.cc',
      },
      {
        protocol: 'https',
        hostname: 'randomuser.me',
      },
      {
        protocol: 'https',
        hostname: 'api.dicebear.com',
      },
      {
        protocol: 'https',
        hostname: 'robohash.org',
      },
      {
        protocol: 'https',
        hostname: 'gavatar.staticimgs.com',
      },
      {
        // Google profile photos — only lh3 subdomain is used
        protocol: 'https',
        hostname: 'lh3.googleusercontent.com',
      },
      {
        // Supabase Storage — narrowed to our project instance
        protocol: 'https',
        hostname: 'iknktzifjdyujdccyhsv.supabase.co',
      },
      {
        protocol: 'https',
        hostname: '**.coingecko.com',
      },
      {
        protocol: 'https',
        hostname: 's2.coinmarketcap.com',
      },
      {
        protocol: 'https',
        hostname: 'avatars.githubusercontent.com',
      },
      // Binance 头像 CDN
      {
        protocol: 'https',
        hostname: '**.bnbstatic.com',
      },
      {
        protocol: 'https',
        hostname: '**.tylhh.net',
      },
      {
        protocol: 'https',
        hostname: '**.nftstatic.com',
      },
      {
        protocol: 'https',
        hostname: '**.bscdnweb.com',
      },
      {
        protocol: 'https',
        hostname: '**.myqcloud.com',
      },
      // Bitget 头像 CDN
      {
        protocol: 'https',
        hostname: '**.bitget.com',
      },
      {
        protocol: 'https',
        hostname: '**.bgstatic.com',
      },
      // MEXC 头像 CDN
      {
        protocol: 'https',
        hostname: '**.mocortech.com',
      },
      // Bybit 头像 CDN
      {
        protocol: 'https',
        hostname: '**.bybit.com',
      },
      {
        protocol: 'https',
        hostname: '**.staticimg.com',
      },
      {
        protocol: 'https',
        hostname: '**.bycsi.com',
      },
      // OKX 头像 CDN
      {
        protocol: 'https',
        hostname: '**.okx.com',
      },
      // okcoin.com removed to stay under remotePatterns limit
      // KuCoin 头像 CDN
      {
        protocol: 'https',
        hostname: '**.kucoin.com',
      },
      // Gate.io 头像 CDN
      {
        protocol: 'https',
        hostname: '**.gateimg.com',
      },
      {
        protocol: 'https',
        hostname: '**.gate.io',
      },
      // HTX 头像 CDN
      {
        protocol: 'https',
        hostname: '**.htx.com',
      },
      {
        protocol: 'https',
        hostname: '**.huobi.com',
      },
      {
        protocol: 'https',
        hostname: '**.hbfile.net',
      },
      {
        // CloudFront — narrowed to known exchange avatar CDN subdomains
        protocol: 'https',
        hostname: 'd2uuskl05wy6ml.cloudfront.net',
      },
      {
        protocol: 'https',
        hostname: 'd1nhio0ox7pgb.cloudfront.net',
      },
      // BingX 头像 CDN
      {
        protocol: 'https',
        hostname: '**.bingx.com',
      },
      // CoinEx 头像 CDN
      {
        protocol: 'https',
        hostname: '**.coinex.com',
      },
      // LBank 头像 CDN
      {
        protocol: 'https',
        hostname: '**.lbkrs.com',
      },
      // Other exchanges
      {
        protocol: 'https',
        hostname: '**.phemex.com',
      },
      {
        protocol: 'https',
        hostname: '**.bitmart.com',
      },
      {
        protocol: 'https',
        hostname: '**.xt.com',
      },
      {
        protocol: 'https',
        hostname: '**.pionex.com',
      },
      {
        protocol: 'https',
        hostname: '**.weex.com',
      },
      // wexx.one removed to stay under remotePatterns limit
      {
        protocol: 'https',
        hostname: '**.blofin.com',
      },
      // BingX bb-os CDN
      {
        protocol: 'https',
        hostname: '**.bb-os.com',
      },
      // BingX static-global CDN — handled via unoptimized prop in Avatar
      // GMX
      {
        protocol: 'https',
        hostname: 'gmx.io',
      },
      // BTCC
      {
        protocol: 'https',
        hostname: '**.btuserlog.com',
      },
      // Bitfinex
      {
        protocol: 'https',
        hostname: '**.bitfinex.com',
      },
      // Jupiter
      {
        protocol: 'https',
        hostname: '**.jup.ag',
      },
      // Toobit
      {
        protocol: 'https',
        hostname: '**.toobit.com',
      },
      // Aevo
      {
        protocol: 'https',
        hostname: '**.aevo.xyz',
      },
      // Hyperliquid
      {
        protocol: 'https',
        hostname: '**.hyperliquid.xyz',
      },
      // UI Avatars fallback
      // ui-avatars.com removed - not used (NO generated avatars per Adeline's rule)
      // Static global CDN (exchange avatars)
      {
        protocol: 'https',
        hostname: '**.static-global.com',
      },
    ],

    // 图片尺寸配置 - 对齐 Tailwind 响应式断点
    deviceSizes: [375, 640, 768, 1024, 1280, 1536, 1920],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],

    // 最小缓存时间（秒）- 图片缓存 24 小时（头像/logo 变更不频繁）
    minimumCacheTTL: 86400,

    dangerouslyAllowSVG: false, // Keep untrusted SVGs out of the image optimizer.
    contentDispositionType: 'attachment',
    contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox;",
  },

  // 服务端专用包（不打包到客户端）
  // 注意：@upstash/redis 使用 REST API，不需要在此配置
  // @aws-sdk/* 虽然只在 scripts 里 import，但保险起见也列出来，防止
  // 某些 route 意外引入后把 ~3MB 的 AWS SDK 打进 client bundle
  serverExternalPackages: [
    'ccxt',
    'pg',
    'redis',
    '@aws-sdk/client-s3',
    '@aws-sdk/s3-request-presigner',
    'sharp',
    'web-push',
    'resend',
    'nodemailer',
    '@sentry/profiling-node',
    // 可选 runtime require（均裹在 try/catch / globalThis.require 里，未装也优雅降级）。
    // Next 16 默认 Turbopack（vercel.json buildCommand: next build），webpack 的
    // IgnorePlugin 兜底不生效 → 必须 externalize，否则 Turbopack 静态解析 require()
    // 找不到模块直接 build 失败。externalize 后留给运行时 require，缺失即走 catch。
    'undici', // lib/search/meilisearch.ts — 自签 TLS 的 undici Agent
    '@mathieuc/tradingview', // lib/utils/tradingview-ws.ts — TradingView WS（依赖 ws）
    '@stripe/crypto', // stripe SDK 的可选 crypto provider（无源码直接 import）
  ],

  // 实验性功能
  experimental: {
    // Lower webpack's peak memory during `next build` (string interning in
    // webpack-sources). The build runs on Vercel's 8 GB standard machine.
    webpackMemoryOptimizations: true,

    // Compile each webpack target (server, edge-server, client) in its own
    // child process that exits before the next starts. Next only turns this on
    // by default when there is no custom `webpack()` hook; ours (below) silently
    // switched it off, so all three compilations shared one long-lived heap and
    // their peaks stacked up until the 8 GB Vercel build machine SIGKILLed the
    // build (2026-12-01, #798). The children inherit NODE_OPTIONS, so CI's
    // --max-old-space-size still applies per compilation.
    webpackBuildWorker: true,

    // Tree-shaking optimization for large packages
    optimizePackageImports: [
      '@supabase/supabase-js',
      '@supabase/ssr',
      '@upstash/redis',
      '@upstash/ratelimit',
      'lucide-react',
      '@sentry/nextjs',
      'zod',
      'zustand',
      'isomorphic-dompurify',
      'react-easy-crop',
      'otpauth',
      'lightweight-charts',
      '@tanstack/react-query',
      '@tanstack/react-virtual',
      'viem',
      '@rainbow-me/rainbowkit',
      'wagmi',
      'stripe',
      '@walletconnect/core',
      '@walletconnect/utils',
      '@walletconnect/types',
      '@privy-io/react-auth',
      // @solana/web3.js is 102MB installed — tree-shaking PublicKey etc.
      // avoids pulling Connection/Transaction/etc. into the wallet chunk.
      '@solana/web3.js',
    ],

    // Keep optimizeCss disabled: Next.js loads the deprecated `critters` package
    // at runtime when this experimental flag is enabled.

    // Partial Prerendering — static shell + streaming dynamic parts
    // ppr merged into cacheComponents in Next.js 16

    // Optimize font loading
    optimizeServerReact: true,

    // Client-side router cache — keep prefetched pages fresh longer
    // Reduces redundant server requests on back/forward navigation
    staleTimes: {
      dynamic: 120, // Cache dynamic pages for 2min on client (SWR handles freshness)
      static: 600, // Cache static pages for 10min on client
    },
  },

  // 生产环境不生成 source maps（减少构建大小）
  productionBrowserSourceMaps: false,

  // API 版本控制 - 将 /api/v1/* 重写到 /api/*
  // 这样可以保持向后兼容，同时支持版本化的 API 端点
  async rewrites() {
    return [
      {
        source: '/api/v1/:path*',
        destination: '/api/:path*',
      },
      // /sitemap.xml 真身在 /api/sitemap-xml(绕 Next 预渲染,见该路由注释)。
      // robots.txt 已指向 /api/sitemap-xml,但 Bing/工具默认探测 /sitemap.xml
      // → 此前 404(2026-07-11 SEO 审计)。rewrite 让根路径也命中,两全。
      {
        source: '/sitemap.xml',
        destination: '/api/sitemap-xml',
      },
    ]
  },

  // 响应头配置 - 缓存优化 + 安全头
  async headers() {
    // Content Security Policy - 允许必要的第三方服务
    // Security note on script-src:
    // 'unsafe-inline' is a fallback for pre-CSP3 browsers only.
    // 'strict-dynamic' (CSP Level 3, supported by 95%+ of browsers) overrides
    // 'unsafe-inline' in modern browsers, providing nonce-equivalent protection
    // without per-request nonce generation.
    // Full nonce support would require per-request middleware which conflicts
    // with ISR/static pages in Next.js App Router — the marginal security gain
    // does not justify the architectural complexity.
    const cspDirectives = [
      "default-src 'self'",
      `script-src 'self' 'unsafe-inline' 'strict-dynamic' ${process.env.NODE_ENV === 'development' ? "'unsafe-eval'" : ''} https://js.stripe.com https://challenges.cloudflare.com`,
      "style-src 'self' 'unsafe-inline' blob:",
      "style-src-elem 'self' 'unsafe-inline' blob:",
      "img-src 'self' data: blob: https:",
      "font-src 'self'",
      "connect-src 'self' blob: https://*.supabase.co https://*.stripe.com https://*.sentry.io https://*.ingest.us.sentry.io wss://*.supabase.co https://api.coingecko.com",
      "frame-src 'self' https://js.stripe.com https://challenges.cloudflare.com",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "worker-src 'self' blob:",
      // Do not add upgrade-insecure-requests to this static global policy.
      // WebKit applies it to HTTP preview/local origins too, upgrading their
      // same-origin JS and CSS URLs to HTTPS and disabling all hydration.
    ].join('; ')

    // Permissions Policy - 限制浏览器功能访问
    const permissionsPolicy = [
      'camera=(self)',
      'microphone=()',
      'geolocation=()',
      'interest-cohort=()',
      'payment=(self)',
      'usb=()',
      'bluetooth=()',
    ].join(', ')

    return [
      {
        // 全局安全头
        source: '/:path*',
        headers: [
          {
            key: 'X-DNS-Prefetch-Control',
            value: 'on',
          },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=31536000; includeSubDomains; preload',
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'X-XSS-Protection',
            value: '1; mode=block',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Cross-Origin-Opener-Policy',
            value: 'same-origin-allow-popups',
          },
          {
            key: 'Cross-Origin-Resource-Policy',
            value: 'same-origin',
          },
          {
            key: 'Permissions-Policy',
            value: permissionsPolicy,
          },
          {
            key: 'Content-Security-Policy',
            value: cspDirectives,
          },
          {
            // All languages served from same URL (client-side locale detection).
            // Replaces hreflang tags which were incorrect (all pointed to same URL).
            key: 'Content-Language',
            value: 'en, zh-CN, ja, ko',
          },
        ],
      },
      {
        // 静态资源缓存 1 年
        source: '/:all*(svg|jpg|jpeg|png|gif|ico|webp|avif|woff|woff2)',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=31536000, immutable',
          },
        ],
      },
      {
        // 加密图标使用较短缓存（内容可能更新），覆盖上面的通用规则
        source: '/icons/crypto/:file*',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=3600, stale-while-revalidate=86400',
          },
        ],
      },
      {
        // Apple App Site Association - serve with correct content type
        source: '/.well-known/apple-app-site-association',
        headers: [
          {
            key: 'Content-Type',
            value: 'application/json',
          },
        ],
      },
      {
        // API 响应添加版本头
        source: '/api/:path*',
        headers: [
          {
            key: 'X-API-Version',
            value: 'v1',
          },
        ],
      },
    ]
  },

  // Next.js 16 默认启用 SWC 压缩，无需配置

  async redirects() {
    return [
      // Legacy snapshots-based data health was removed. The authoritative
      // registry/source_as_of monitor is the scraper-status admin tab.
      {
        source: '/admin/data-health',
        destination: '/admin?tab=scraperStatus',
        permanent: true,
      },
      { source: '/legal/terms', destination: '/terms', permanent: true },
      { source: '/legal/privacy', destination: '/privacy', permanent: true },
      { source: '/legal/disclaimer', destination: '/terms#disclaimer', permanent: true },
      { source: '/legal/dmca', destination: '/dmca', permanent: true },
      { source: '/community', destination: '/groups', permanent: true },
      // #827 合并重复页面（2026-12）：
      // learn 文章「Arena 评分如何运作」与 /methodology 内容重复，以方法论页为准。
      {
        source: '/learn/how-arena-score-works',
        destination: '/methodology',
        permanent: true,
      },
      // 独立免责声明页并入服务条款的 #disclaimer 一节，页脚链接同步指向该锚点。
      { source: '/disclaimer', destination: '/terms#disclaimer', permanent: true },
      // /referral only said the program is unavailable (#820) — page removed.
      { source: '/referral', destination: '/', permanent: true },
      // Bot-ranking feature removed 2026-07-06 (owner call): the /rankings/bots +
      // /bot/[id] leaderboard was a one-time 2026-02-11 seed with no ingest
      // pipeline (frozen/garbage performance). Redirect old links/SEO to home.
      { source: '/rankings/bots', destination: '/', permanent: true },
      { source: '/bot/:id', destination: '/', permanent: true },
      // /library removed (feature deprecated). 只把入口页导到 /learn；书目详情页
      // (/library/:id) 没有对应内容，保持 404 —— 批量重定向到无关页面会被判软 404。
      { source: '/library', destination: '/learn', permanent: true },
      // Beta 期间全站免费：Pro 订阅介绍文章下线（#828），旧链接回到 /learn。
      { source: '/learn/arena-pro-features', destination: '/learn', permanent: true },
      // #819 减法（2026-12）：低价值页面删除，旧链接永久重定向到最近的现存页面。
      { source: '/quiz', destination: '/learn', permanent: true },
      { source: '/quiz/:path*', destination: '/learn', permanent: true },
      // 年度回顾卡 /wrapped 删除：交给 /share/rank 解析交易员后跳到详情页（?platform 原样透传）。
      { source: '/wrapped/:handle', destination: '/share/rank/:handle', permanent: true },
      // 打赏功能已下线，残留的支付成功页一并删除。
      { source: '/tip/success', destination: '/', permanent: true },
      // 5 步新手引导删除：注册/登录后直接回到 returnUrl。
      { source: '/onboarding', destination: '/', permanent: true },
      // 等级/经验值中心删除；会员状态与订阅管理并入 /settings。
      { source: '/user-center', destination: '/settings', permanent: true },
      // 代币榜占位页删除（从未发布数据），旧链接落到交易所榜。
      { source: '/rankings/tokens', destination: '/rankings/exchanges', permanent: true },
      { source: '/rankings/tokens/:path*', destination: '/rankings/exchanges', permanent: true },
      // #827 减法第二批（2026-12）：停更/空壳页删除，旧链接永久重定向。
      // /feed 交易员动态流对用户永远为空（公开活动类型为空集），连同分享页一起删除。
      { source: '/feed', destination: '/', permanent: true },
      { source: '/feed/:path*', destination: '/', permanent: true },
      // /flash-news 独立页停更（RSS 残留）。首页右栏新闻卡片保留，数据源 /api/flash-news 不动。
      { source: '/flash-news', destination: '/', permanent: true },
      // 资金费率 / 持仓量子页数据停在 11-17 且无过期提示，删除后落到 /market。
      { source: '/market/funding-rates', destination: '/market', permanent: true },
      { source: '/market/open-interest', destination: '/market', permanent: true },
      // Dead pages removed in frontend simplification (2026-03)
      { source: '/pk/:a/:b', destination: '/compare', permanent: true },
      { source: '/membership', destination: '/pricing', permanent: true },
      { source: '/welcome', destination: '/', permanent: true },
      // /pro and /account redirects (2026-03)
      { source: '/pro', destination: '/pricing', permanent: true },
      { source: '/account', destination: '/settings', permanent: true },
      // Auth aliases → /login
      { source: '/signup', destination: '/login', permanent: true },
      { source: '/register', destination: '/login', permanent: true },
      { source: '/sign-up', destination: '/login', permanent: true },
      // Renamed pages
      { source: '/posts', destination: '/', permanent: true },
      { source: '/profile', destination: '/settings', permanent: true },
      { source: '/events', destination: '/market', permanent: true },
      { source: '/market/events', destination: '/market', permanent: true },
      // /rankings (bare) → / (homepage has the main ranking table)
      { source: '/rankings', destination: '/', permanent: true },
      // /rankings/traders → / (legacy). The :exchange wildcard below now
      // excludes this via negative lookahead, but keeping the explicit rule
      // for clarity and as an extra safety net.
      { source: '/rankings/traders', destination: '/', permanent: true },
      // Exchange ranking pages removed — homepage exchange filter replaces them.
      //
      // CRITICAL: the :exchange pattern must NOT match real routes under
      // /rankings/* (bots, tokens, traders). Previously this wildcard caught
      // /rankings/bots → /?exchange=bots, making the real /rankings/bots and
      // /rankings/tokens rules unreachable. Negative lookahead fixes it.
      {
        source: '/rankings/:exchange((?!bots|tokens|traders|exchanges|weekly)[^/]+)',
        destination: '/?ex=:exchange',
        permanent: false,
      },
    ]
  },
}

// Export config — Sentry wrapper removed to eliminate 194KB from initial bundle.
// Sentry SDK loads lazily via instrumentation-client.ts (requestIdleCallback).
export default withBundleAnalyzer(nextConfig as NextConfig)
