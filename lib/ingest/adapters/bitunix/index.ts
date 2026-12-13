/**
 * Bitunix Futures copy-trading adapter (spec §7 #24 / §11.16).
 * Board URL: https://www.bitunix.com/zh-tw/copy-trading/square/2/PL/1
 *            (square/{statisticType}/{oderType}/{page})
 * Profile URL: /zh-tw/copy-trading/profile/{uid}
 *
 * FETCH MODEL: api.bitunix.com is fully public — it accepts plain external
 * requests with no cookies or signed headers (verified by curl 2026-06-11),
 * so no warm page load is needed: every surface is direct APIRequestContext
 * JSON replay (spec §2.2).
 *
 * Endpoints (base api.bitunix.com/copy/trading/v1):
 *   list:      POST trader/list {statisticType,oderType:'PL',nickname:'',
 *              page,pageSize,version:1} — statisticType 1/2/3 = 7/30/90d
 *              ("oderType" is Bitunix's own typo); 180d (4) ignored (§1.1)
 *   profile:   POST trader/statistic {statisticType,uid} +
 *              POST trader/detail {uid}
 *   positions: GET  trader/position/pending?traderUid=
 *   history:   GET  trader/position/history?traderUid&page&pageSize
 *   copiers:   POST trader/follow/list {traderUid,page,pageSize}
 *
 * WORKER-ONLY MODULE (imported via adapters/register in the worker).
 */

import type {
  HistoryKind,
  ParseCtx,
  RankingTimeframe,
  RawBundle,
  RawPage,
  SourceRow,
  Timeframe,
} from '../../core/types'
import { CopierPageCapReachedError } from '../../core/history-page-cap'
import type { LeaderboardExhaustionDeclaration } from '../../acquisition-exhaustion'
import { registerAdapter, type SourceAdapter } from '../../core/adapter'
import type { FetchSession } from '../../fetch/types'
import { apiFetcher, replayJson, type JsonFetcher } from '../../fetch/capture'
import {
  captureReplayLeaderboard,
  collectionMeta,
  requireEnvelopeValue,
} from '../../fetch/replay-capture'
import { extractCopierCandidateRecords } from '../../copier-candidate-conservation'
import {
  parseBitunixHistory,
  parseBitunixLeaderboardPage,
  parseBitunixLeaderboardSeries,
  parseBitunixPositions,
  parseBitunixProfile,
} from './parsers'

const BASE = 'https://api.bitunix.com/copy/trading/v1'

/** statisticType window selector (4 = 180d deliberately unused, spec §1.1). */
const TF_STAT: Record<RankingTimeframe, number> = { 7: 1, 30: 2, 90: 3 }

const HEADERS = { accept: 'application/json', 'content-type': 'application/json' }

function endpoint(src: SourceRow, key: string, fallback: string): string {
  const endpoints = (src.meta.endpoints ?? {}) as Record<string, string>
  return endpoints[key] ?? fallback
}

function nonNegativeSafeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function positiveSafeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

async function bitunixFetcher(session: FetchSession): Promise<JsonFetcher> {
  return apiFetcher(await session.api())
}

/** Upstream page meta: rows counted before parser validation; board population as reported. */
const bitunixLeaderboardMeta = collectionMeta({
  label: 'bitunix',
  assertSuccess: requireEnvelopeValue('bitunix', ['code'], [0]),
  list: ['data', 'records'],
  total: ['data', 'total'],
  // data.totalPage is not read: it is ceil(total / pageSize), so it moves
  // whenever the drifting total crosses a page boundary and says nothing the
  // total does not (gate, #944). The capture ends at its short final page.
})

/**
 * Exhausted-completeness contract for bitunix_futures (registered in
 * arena.leaderboard_exhaustion_contracts, #1060). The board is live (~4,850
 * traders, 25 pages of 200): traders enter and leave while it is paged and
 * data.total moves with them, so the total mode (one total on every page)
 * refused the capture as pagination_unknown. Worker log, 2026-12-04..12: 38
 * such refusals against 196 publications; the total moved by 1 row in 37 and
 * by 3 in one (4827..4830), no row was read twice, and no page failed. One
 * more capture read one trader twice under a steady total.
 *
 * The capture now reads to its short (or empty) final page and is proven
 * complete by bounded drift: page totals, |last total - distinct rows| and
 * duplicate rows each within 0.25% of the last reported total (12 rows at
 * 4,860) and never more than 20 rows. The allowance is the most rows a
 * complete capture may be missing and the registered row is immutable, so it
 * is sized from the observed movement (at most 3 rows) with headroom, not set
 * to the 1% ceiling.
 */
export const BITUNIX_FUTURES_LEADERBOARD_EXHAUSTION: LeaderboardExhaustionDeclaration =
  Object.freeze({
    completeness_mode: 'exhausted' as const,
    list_path: ['data', 'records'],
    row_key_path: ['uid'],
    end_signal: { kind: 'short_page' as const },
    board_version: {
      kind: 'reported_total_drift' as const,
      path: ['data', 'total'],
      max_drift_bps: 25,
    },
    max_duplicate_rows: 20,
  })

const bitunixAdapter: SourceAdapter = {
  slug: 'bitunix',
  capabilities: {
    profile: true,
    positions: true, // GET trader/position/pending
    positionHistory: true, // GET trader/position/history
    orders: false, // no public order-level surface
    transfers: false, // no public balance-history surface
    copiers: true, // POST trader/follow/list
  },

  /** One crawl per TF — statisticType makes the server emit window-scoped
   *  headline fields (self-describing payloads, pure re-parse safe). */
  async captureLeaderboard(session, src, timeframe, options) {
    options?.signal?.throwIfAborted()
    const fetcher = await bitunixFetcher(session)
    options?.signal?.throwIfAborted()
    const listUrl = endpoint(src, 'list', `${BASE}/trader/list`)
    const pageSize = src.page_size ?? 100
    const orderType = typeof src.meta.list_order_by === 'string' ? src.meta.list_order_by : 'PL'
    return captureReplayLeaderboard(
      { session, fetcher, src, label: 'bitunix', signal: options?.signal },
      {
        buildRequest: (pageIndex) => ({
          url: listUrl,
          method: 'POST',
          headers: HEADERS,
          body: {
            statisticType: TF_STAT[timeframe],
            oderType: orderType, // sic — Bitunix's own param name
            nickname: '',
            page: pageIndex,
            pageSize,
            version: 1,
          },
        }),
        publicRequest: {
          body: ['statisticType', 'oderType', 'nickname', 'page', 'pageSize', 'version'],
        },
        pageBinding: { location: 'body', path: ['page'] },
        extractMeta: bitunixLeaderboardMeta,
        exhaustion: BITUNIX_FUTURES_LEADERBOARD_EXHAUSTION,
        pageSize,
      }
    )
  },

  async *listLeaderboard(
    session: FetchSession,
    src: SourceRow,
    timeframe: RankingTimeframe
  ): AsyncIterable<RawPage> {
    const capture = await bitunixAdapter.captureLeaderboard!(session, src, timeframe)
    yield* capture.parsePages
  },

  /** Profile bundle per TF (2 replayed requests): 帶單表現 + 帶單員總覽. */
  async getProfile(
    session: FetchSession,
    src: SourceRow,
    exchangeTraderId: string,
    timeframe: Timeframe
  ): Promise<RawBundle> {
    const fetcher = await bitunixFetcher(session)
    const tf = (timeframe === 0 ? 90 : timeframe) as RankingTimeframe
    const uid = Number(exchangeTraderId)
    const post = (url: string, body: unknown) =>
      replayJson(session, fetcher, { url, method: 'POST', headers: HEADERS, body })

    const statistic = await post(endpoint(src, 'statistic', `${BASE}/trader/statistic`), {
      statisticType: TF_STAT[tf],
      uid,
    })
    const detail = await post(endpoint(src, 'detail', `${BASE}/trader/detail`), { uid })

    const fetchedAt = new Date().toISOString()
    return {
      pages: [
        {
          pageIndex: 1,
          payload: { statistic, detail, timeframe: tf },
          url: `${BASE}/trader/statistic`,
          fetchedAt,
        },
      ],
      fetchedAt,
    }
  },

  async getPositions(
    session: FetchSession,
    src: SourceRow,
    exchangeTraderId: string
  ): Promise<RawBundle> {
    const url =
      endpoint(src, 'positions', `${BASE}/trader/position/pending`) +
      `?traderUid=${encodeURIComponent(exchangeTraderId)}`
    const payload = await replayJson(session, await bitunixFetcher(session), {
      url,
      method: 'GET',
      headers: HEADERS,
    })
    const fetchedAt = new Date().toISOString()
    return { pages: [{ pageIndex: 1, payload, url, fetchedAt }], fetchedAt }
  },

  /**
   * 歷史帶單: newest-first numeric pages; stop on empty/short page, on
   * cursor overlap (oldest mtime ≤ cursor) or at the safety cap.
   * 跟單者: snapshot-style pagination via reported totalPage.
   */
  async *getHistory(
    session: FetchSession,
    src: SourceRow,
    exchangeTraderId: string,
    kind: HistoryKind,
    cursor: string | null
  ): AsyncIterable<RawPage> {
    if (kind !== 'position_history' && kind !== 'copiers') {
      throw new Error(`[bitunix] history surface ${kind} not supported`)
    }
    const fetcher = await bitunixFetcher(session)
    const ctx = dummyCtx(src)
    const limit = 20

    if (kind === 'position_history') {
      const url = endpoint(src, 'positionHistory', `${BASE}/trader/position/history`)
      const maxPages = Number(src.meta.history_max_pages) || 20
      for (let pageIndex = 1; pageIndex <= maxPages; pageIndex++) {
        const payload = await replayJson(session, fetcher, {
          url: `${url}?traderUid=${encodeURIComponent(exchangeTraderId)}&page=${pageIndex}&pageSize=${limit}`,
          method: 'GET',
          headers: HEADERS,
        })
        const rows = parseBitunixHistory(payload, 'position_history', ctx)
        if (rows.length === 0) return
        yield { pageIndex, payload, url, fetchedAt: new Date().toISOString() }
        if (rows.length < limit) return // last (short) page
        if (cursor !== null) {
          const oldest = rows[rows.length - 1]
          if (oldest.kind === 'position_history' && oldest.closedAt && oldest.closedAt <= cursor) {
            return // overlap reached — older pages are already stored
          }
        }
      }
      return
    }

    // copiers
    const url = endpoint(src, 'copiers', `${BASE}/trader/follow/list`)
    const maxPages = Number(src.meta.copier_max_pages) || 30
    let candidatesSeen = 0
    for (let pageIndex = 1; pageIndex <= maxPages; pageIndex++) {
      const payload = await replayJson(session, fetcher, {
        url,
        method: 'POST',
        headers: HEADERS,
        body: { traderUid: Number(exchangeTraderId), page: pageIndex, pageSize: limit },
      })
      const candidateCount = extractCopierCandidateRecords({
        src,
        exchangeTraderId,
        pageIndex,
        payload,
      }).candidates.length
      candidatesSeen += candidateCount
      if (!Number.isSafeInteger(candidatesSeen)) {
        throw new Error('[bitunix] copier candidate count exceeds the safe-integer range')
      }
      const data = (payload as { data?: { total?: unknown; totalPage?: unknown } })?.data ?? {}
      const reportedTotal = nonNegativeSafeInteger(data.total)
      const totalPage = positiveSafeInteger(data.totalPage)
      if (reportedTotal !== null && candidatesSeen > reportedTotal) {
        throw new Error('[bitunix] copier candidates exceed the reported total')
      }

      const totalClaimsMore = reportedTotal !== null && candidatesSeen < reportedTotal
      const totalClaimsEnd = reportedTotal !== null && candidatesSeen === reportedTotal
      const pageClaimsMore = totalPage !== null && pageIndex < totalPage
      const pageClaimsEnd = totalPage !== null && pageIndex >= totalPage
      const metadataClaimsMore = totalClaimsMore || pageClaimsMore
      const metadataClaimsEnd = totalClaimsEnd || pageClaimsEnd
      if (candidateCount === 0) {
        if (metadataClaimsMore) {
          throw new Error('[bitunix] copier empty page still claims continuation')
        }
        // A successful, terminal empty first page is the evidence that this
        // trader has no copiers (#835); a later empty page adds nothing.
        if (pageIndex === 1) yield { pageIndex, payload, url, fetchedAt: new Date().toISOString() }
        return
      }
      if (metadataClaimsMore && metadataClaimsEnd) {
        throw new Error('[bitunix] copier pagination metadata is contradictory')
      }
      yield { pageIndex, payload, url, fetchedAt: new Date().toISOString() }
      if (metadataClaimsMore) continue
      if (metadataClaimsEnd) return
      if (candidateCount < limit) return
    }
    // Budget exhausted while the source still had pages: never let a cut
    // capture pass as a complete (unbounded) Tier-B copier snapshot.
    throw new CopierPageCapReachedError(src.slug, maxPages)
  },

  parseLeaderboard: parseBitunixLeaderboardPage,
  parseLeaderboardSeries: parseBitunixLeaderboardSeries,
  parseProfile: parseBitunixProfile,
  parsePositions: parseBitunixPositions,
  parseHistory: parseBitunixHistory,
}

/** Parse-time ctx for in-adapter parsing (counts/stop rules only). */
function dummyCtx(src: SourceRow): ParseCtx {
  return {
    sourceSlug: src.slug,
    currency: src.currency,
    tfLabelMap: src.tf_label_map,
    scrapedAt: new Date().toISOString(),
    meta: src.meta,
  }
}

registerAdapter(bitunixAdapter)

export { bitunixAdapter }
