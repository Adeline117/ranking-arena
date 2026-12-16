import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import en from '../en'
import zh from '../zh'
import ja from '../ja'
import ko from '../ko'

const dictionaries = { en, zh, ja, ko }

// A fixed leaderboard cadence, not a raw-data fetch interval (#1450).
const LEADERBOARD_CADENCE =
  /(?:排行榜|榜单|排名|leaderboard|rankings?|リーダーボード|ランキング|리더보드|랭킹)[^。.\n]{0,20}(?:每\s*(?:两|2)\s*小时|两小时|every\s*(?:two|2)\s*hours?|two-hour|2\s*時間ごと|2\s*시간\s*(?:마다|단위))/i

describe('ranking coverage trust copy', () => {
  it.each(Object.entries(dictionaries))(
    '%s does not market batch rankings as real-time or use a stale exchange count',
    (_locale, dictionary) => {
      const copy = [
        dictionary.stepViewRankingDesc,
        dictionary.viewLiveLeaderboard,
        dictionary.snapshotWantLive,
        dictionary.snapshotViewLive,
        dictionary.exchangeRankingsSubtitle,
        dictionary.activityFeedDesc,
        dictionary.helpWhatIsArenaA,
        dictionary.aboutIntroP1,
        dictionary.aboutFeature1Title,
        dictionary.aboutFeature1Desc,
        dictionary.aboutFeature2Desc,
        dictionary.aboutDataDesc,
        dictionary.aboutDataCEX,
        dictionary.aboutDataDEX,
        dictionary.aboutDataOnChain,
        dictionary.methodologySubtitle,
        dictionary.methodologyKeyPoint2,
        dictionary.methodologySec1Intro,
        dictionary.methodologySec1List,
        dictionary.methodologySec2List,
        dictionary.methodologyFaqA2,
        dictionary.methodologyFaqA4,
        dictionary.termsSec1Body,
      ].join('\n')

      expect(copy).not.toMatch(/real[- ]?time|实时|リアルタイム|실시간/i)
      expect(copy).not.toMatch(/(?:18|22|25|26|27|30|44|45)\s*\+/)
      expect(copy).not.toMatch(/30\s*(?:minutes?|mins?|分钟|分|분)/i)
      // No fixed leaderboard recompute cadence: publication can pause, and each
      // trader row carries its own update time instead. A raw-data fetch
      // interval (CEX sources every 2 or 5 hours, #1450) is a different fact.
      expect(copy).not.toMatch(LEADERBOARD_CADENCE)
      expect(dictionary.methodologySec1List).not.toMatch(/dYdX|Drift|Vertex|Aevo|Kwenta/)
    }
  )

  it.each(Object.entries(dictionaries))(
    '%s exchange rankings copy says the figures cover the whole exchange board',
    (_locale, dictionary) => {
      // arena_exchange_rankings aggregates every row of each exchange's latest
      // passed board (binance_futures 30D: 13,644 rows), not the top rows Arena
      // publishes on its main leaderboard (1,000). The copy must not present the
      // numbers as Arena's published ranking (#955 R-04).
      const copy = `${dictionary.exchangeRankingsSubtitle}\n${dictionary.exchangeRankingsColTraders}`
      expect(copy).not.toMatch(
        /published leaderboard|已发布排行榜|公開リーダーボード|공개 리더보드/i
      )
      expect(dictionary.exchangeRankingsSubtitle).toMatch(/full|完整|全体|전체/i)
    }
  )

  it.each(Object.entries(dictionaries))(
    '%s source-coverage copy does not hard-code exchange names (published set changes)',
    (_locale, dictionary) => {
      // Which boards are live comes from arena_visible_sources (/api/sources/visible);
      // static copy that names exchanges drifts (it once listed MEXC, Hyperliquid,
      // BingX, BitMart and OKX Wallet while none of them was published).
      const coverageCopy = [
        dictionary.aboutFeature2Desc,
        dictionary.aboutDataCEX,
        dictionary.aboutDataDEX,
        dictionary.methodologySec1List,
      ].join('\n')
      expect(coverageCopy).not.toMatch(
        /\b(?:Binance|Bybit|OKX|Bitget|Gate|MEXC|HTX|BingX|BTCC|BitMart|Bitunix|Blofin|Phemex|Toobit|XT|Hyperliquid|GMX)\b/
      )
    }
  )

  it('keeps static metadata, email, OG, and social copy free of stale coverage claims', () => {
    const files = [
      'app/layout.tsx',
      'app/(app)/(legal)/about/layout.tsx',
      'app/(app)/search/page.tsx',
      'app/(app)/rankings/layout.tsx',
      'app/(app)/rankings/exchanges/page.tsx',
      'app/(app)/methodology/page.tsx',
      'app/api/email/welcome/route.ts',
      'app/api/og/exchange/route.tsx',
      'lib/services/twitter-bot.ts',
      'lib/seo/structured-data.ts',
    ]
    const copy = files.map((file) => readFileSync(join(process.cwd(), file), 'utf8')).join('\n')

    expect(copy).not.toMatch(/(?:18|22|25|26|27|30|44|45)\s*\+\s*(?:exchange|source)/i)
    expect(copy).not.toMatch(/real[- ]?time crypto trader leaderboard|live leaderboard data/i)
  })
})

describe('leaderboard cadence guard (#1450)', () => {
  it.each([
    'Rankings updated every 2 hours',
    '排名每 2 小时更新',
    '排行榜每 2 小时重算',
    'リーダーボードは2時間ごとに更新',
    'ランキングは2時間ごとに更新',
    '리더보드는 2시간마다 갱신',
    '랭킹은 2시간마다 갱신',
  ])('catches %s', (sentence) => {
    expect(sentence).toMatch(LEADERBOARD_CADENCE)
  })

  it.each([
    'CEX 数据：按来源约每 2 小时或每 5 小时抓取一次',
    'CEX data: Fetched about every 2 or 5 hours, depending on the source',
    'CEX データ: ソースにより約2時間または5時間ごとに取得',
    'CEX 데이터: 소스에 따라 약 2시간 또는 5시간마다 수집',
  ])('allows the fetch interval %s', (sentence) => {
    expect(sentence).not.toMatch(LEADERBOARD_CADENCE)
  })
})
