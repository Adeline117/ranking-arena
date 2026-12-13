/**
 * MEXC parser tests over real RAW fixtures (captured live 2026-06-11 from
 * www.mexc.com/zh-CN/futures/copyTrade/home — the REAL copy-trading URL,
 * spec §9.1 resolved). trader-30.json symbols/symbolDetails and
 * ai-detail.json curve arrays are truncated (parser never reads them).
 */

import { readFileSync } from 'fs'
import { join } from 'path'
import {
  parseMexcHistory,
  parseMexcLeaderboardPage,
  parseMexcPositions,
  parseMexcProfile,
} from '../parsers'
import type { ParseCtx } from '../../../core/types'

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8'))
}

const ctx: ParseCtx = {
  sourceSlug: 'mexc_futures',
  currency: 'USDT',
  tfLabelMap: {},
  scrapedAt: '2026-06-11T00:00:00.000Z',
  meta: {},
}

describe('parseMexcLeaderboardPage', () => {
  it('parses a live 全部交易员 page (fraction→percent + total)', () => {
    const page = parseMexcLeaderboardPage({ list: fixture('leaderboard-p1.json'), aiUids: [] }, ctx)
    expect(page.reportedTotal).toBe(7664)
    expect(page.rows).toHaveLength(3)
    expect(page.rows[0]).toMatchObject({
      exchangeTraderId: '02298603',
      rank: 1,
      nickname: '02*****3',
      headlineRoi: 431.3, // roi 4.313 fraction
      headlinePnl: 2586.8283,
      headlineWinRate: 71.42, // winRate 0.7142 fraction
      traderKind: 'human',
      botStrategy: null,
      traderMeta: null,
    })
    expect(page.rows[0].avatarUrlOrigin).toMatch(/^https:\/\/public\.mocortech\.com\//)
    // Style tags + sparkline + pair mix preserved verbatim (Arena Score v2)
    const raw = page.rows[0].raw as Record<string, unknown>
    expect((raw.tags as Array<{ code: string }>).map((t) => t.code)).toContain('HIGH_PRESSURE')
    expect(Array.isArray(raw.curveValues)).toBe(true)
    expect(Array.isArray(raw.contractRateList)).toBe(true)
    expect(page.rows[1].rank).toBe(2)
  })

  it('marks rows in the AI roster as bot/ai even on the main board', () => {
    const page = parseMexcLeaderboardPage(
      { list: fixture('leaderboard-p1.json'), aiUids: ['02298603'] },
      ctx
    )
    expect(page.rows[0]).toMatchObject({
      traderKind: 'bot',
      botStrategy: 'ai',
      traderMeta: { trader_type: 'AI' },
    })
    expect(page.rows[1].traderKind).toBe('human')
  })

  it('parses the AI 交易员 tab page (aiDetail shape, all rows = bot)', () => {
    const aiList = fixture('ai-list.json') as {
      data: { traders: Array<{ uid: string }> }
    }
    const aiUids = aiList.data.traders.map((t) => t.uid)
    const page = parseMexcLeaderboardPage({ aiDetail: fixture('ai-detail.json'), aiUids }, ctx)
    expect(page.reportedTotal).toBeNull()
    expect(page.rows.length).toBeGreaterThanOrEqual(2)
    expect(page.rows[0]).toMatchObject({
      exchangeTraderId: '35158194',
      nickname: 'Echo_Agent',
      traderKind: 'bot',
      botStrategy: 'ai',
      headlineRoi: 1, // roi 0.01 fraction
    })
    // AI-tab rows are bot even WITHOUT roster membership: the live roster
    // (traders/ai) only lists enabled agents while aiDetail returns the
    // full competition set (16 vs 10 divergence observed 2026-06-11).
    const inline = parseMexcLeaderboardPage(
      { aiDetail: fixture('ai-detail.json'), aiUids: [] },
      ctx
    )
    expect(inline.rows.length).toBe(16)
    expect(inline.rows.every((r) => r.traderKind === 'bot' && r.botStrategy === 'ai')).toBe(true)
  })

  it('roster marking never leaks into main-board rows of other traders', () => {
    // main-list shape keeps per-row signals only (roster uids + traderType)
    const page = parseMexcLeaderboardPage({ list: fixture('leaderboard-p1.json'), aiUids: [] }, ctx)
    expect(page.rows.every((r) => r.traderKind === 'human')).toBe(true)
  })

  it('parses the exact traders/v2 response stored by attempt-bound capture', () => {
    // Live 2026-11-18, truncated to 10 rows (total kept as served).
    const page = parseMexcLeaderboardPage(fixture('traders-v2-p1.json'), ctx)
    expect(page.reportedTotal).toBe(7100)
    expect(page.rows).toHaveLength(10)
    expect(page.rows[0]).toMatchObject({
      exchangeTraderId: '88790103',
      rank: 1,
      headlineRoi: 128.13, // roi 1.2813 fraction
      headlinePnl: 1464.90304981003,
      headlineWinRate: 64,
      headlineMdd: 40,
      traderKind: 'human',
      headlineMetricSources: {
        roi: { fieldPath: 'data.content[].roi' },
        pnl: { fieldPath: 'data.content[].pnl' },
      },
    })
    expect(page.rows.map((row) => row.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })

  it('marks a roster-less NORMAL row as a defaulted identity, never a traderType=AI row (#770)', () => {
    // The exact traders/v2 response has no AI-tab roster, and roster agents
    // report traderType=NORMAL there, so NORMAL is no evidence of a human.
    const board = fixture('traders-v2-p1.json') as { data: { content: Record<string, unknown>[] } }
    board.data.content[1] = { ...board.data.content[1], traderType: 'AI' }
    const page = parseMexcLeaderboardPage(board, ctx)
    expect(page.rows[0]).toMatchObject({
      traderKind: 'human',
      botStrategy: null,
      traderKindDefaulted: true,
    })
    expect(page.rows[1]).toMatchObject({ traderKind: 'bot', botStrategy: 'ai' })
    expect(page.rows[1].traderKindDefaulted).toBeUndefined()
    expect(page.rows.filter((row) => row.traderKindDefaulted).length).toBe(9)

    // Legacy composites carried the roster, so their human rows are observed.
    const legacy = parseMexcLeaderboardPage(
      { list: fixture('traders-v2-p1.json'), aiUids: [] },
      ctx
    )
    expect(legacy.rows.every((row) => row.traderKindDefaulted === undefined)).toBe(true)
    const ai = parseMexcLeaderboardPage({ aiDetail: fixture('ai-detail.json'), aiUids: [] }, ctx)
    expect(ai.rows.every((row) => row.traderKindDefaulted === undefined)).toBe(true)
  })

  it('marks a roster uid reporting NORMAL as bot/ai read from the roster (#772)', () => {
    const board = fixture('traders-v2-p1.json') as { data: { content: Record<string, unknown>[] } }
    board.data.content[1] = { ...board.data.content[1], traderType: 'AI' }
    const uid = (index: number) => String(board.data.content[index].uid)
    const roster = {
      success: true,
      code: 0,
      // A numeric uid, a uid also flagged AI by its row, and one not on the board.
      data: { traders: [{ uid: Number(uid(0)) }, { uid: uid(1) }, { uid: '999000111' }] },
    }
    const page = parseMexcLeaderboardPage(board, {
      ...ctx,
      identityEvidence: { kind: 'uid_roster', payload: roster },
    })

    expect(page.rows[0]).toMatchObject({
      exchangeTraderId: uid(0),
      traderKind: 'bot',
      botStrategy: 'ai',
      traderKindFromRoster: true,
    })
    expect(page.rows[0].traderKindDefaulted).toBeUndefined()
    // The row's own traderType=AI is an observation, not a roster claim.
    expect(page.rows[1]).toMatchObject({ traderKind: 'bot', botStrategy: 'ai' })
    expect(page.rows[1].traderKindFromRoster).toBeUndefined()
    // The roster lists only enabled agents: a uid outside it is still unproven.
    expect(page.rows[2]).toMatchObject({ traderKind: 'human', traderKindDefaulted: true })
    expect(page.rows.filter((row) => row.traderKindDefaulted).length).toBe(8)
    // Metrics and lineage of the roster row are untouched.
    const plain = parseMexcLeaderboardPage(board, ctx).rows[0]
    expect(page.rows[0].headlineRoi).toBe(plain.headlineRoi)
    expect(page.rows[0].headlineMetricSources).toEqual(plain.headlineMetricSources)
  })

  it('matches roster uids as exact strings, keeping a leading zero (live 2026-12-03: 07877722)', () => {
    const board = fixture('traders-v2-p1.json') as { data: { content: Record<string, unknown>[] } }
    board.data.content[0] = { ...board.data.content[0], uid: '07877722', traderType: 'NORMAL' }
    board.data.content[1] = { ...board.data.content[1], uid: '7877722', traderType: 'NORMAL' }
    // The live roster shape: enable=false agents are AI agents too.
    const roster = {
      code: 0,
      message: '',
      success: true,
      data: {
        traders: [
          { uid: '07877722', name: 'Echo_Agent', enable: false, isReverse: false },
          { uid: '49632186', name: 'Anchor_Sniper', enable: true, isReverse: false },
        ],
      },
    }
    const page = parseMexcLeaderboardPage(board, {
      ...ctx,
      identityEvidence: { kind: 'uid_roster', payload: roster },
    })

    expect(page.rows[0]).toMatchObject({
      exchangeTraderId: '07877722',
      traderKind: 'bot',
      botStrategy: 'ai',
      traderKindFromRoster: true,
    })
    // A different account whose digits match without the zero is not the agent.
    expect(page.rows[1]).toMatchObject({
      exchangeTraderId: '7877722',
      traderKind: 'human',
      traderKindDefaulted: true,
    })
  })

  it('treats evidence that is not a roster response as no roster', () => {
    const board = fixture('traders-v2-p1.json')
    for (const payload of [
      null,
      {},
      { data: { traders: 'x' } },
      { data: { traders: [{}, null] } },
    ]) {
      const page = parseMexcLeaderboardPage(board, {
        ...ctx,
        identityEvidence: { kind: 'uid_roster', payload },
      })
      expect(page.rows.some((row) => row.traderKindFromRoster)).toBe(false)
      expect(page.rows.filter((row) => row.traderKindDefaulted).length).toBe(10)
    }
  })

  it('claims board lineage only for the exact traders/v2 response', () => {
    const legacy = parseMexcLeaderboardPage(
      { list: fixture('traders-v2-p1.json'), aiUids: [] },
      ctx
    )
    expect(legacy.rows[0].headlineMetricSources).toBeUndefined()
    const ai = parseMexcLeaderboardPage({ aiDetail: fixture('ai-detail.json'), aiUids: [] }, ctx)
    expect(ai.rows.every((row) => row.headlineMetricSources === undefined)).toBe(true)
  })

  it('lifts the current copier count on every board shape, zeros included (#953)', () => {
    const main = parseMexcLeaderboardPage(
      { list: fixture('leaderboard-p1.json'), aiUids: [] },
      ctx
    ).rows
    const bare = parseMexcLeaderboardPage(fixture('traders-v2-p1.json'), ctx).rows
    const ai = parseMexcLeaderboardPage(
      { aiDetail: fixture('ai-detail.json'), aiUids: [] },
      ctx
    ).rows
    expect(main.map((row) => row.headlineCopierCount)).toEqual([33, 14, 7])
    expect(bare.map((row) => row.headlineCopierCount)).toEqual([50, 4, 6, 50, 4, 3, 12, 8, 16, 1])
    expect(ai.map((row) => row.headlineCopierCount)).toEqual([
      4, 1, 10, 0, 2, 0, 2, 1, 0, 5, 257, 67, 1, 1, 9, 10,
    ])

    // The board value is the profile's own copier count, and the size of the
    // follower list — not the 2000 cap, not the lifetime total (157).
    const profile = parseMexcProfile({ trader: fixture('trader-30.json'), timeframe: 30 }, ctx)
    const followers = fixture('followers-p1.json') as { data: { total: number } }
    expect(main[0].exchangeTraderId).toBe('02298603')
    expect(profile.stats[0].copierCount).toBe(main[0].headlineCopierCount)
    expect(followers.data.total).toBe(main[0].headlineCopierCount)
    expect(main[0].raw).toMatchObject({ followersLimit: 2000, historyFollowers: 157 })
    expect(profile.stats[0].extras).toMatchObject({ copier_count_history: 157 })
  })

  it('leaves the copier count empty when the row does not report one', () => {
    const payload = fixture('leaderboard-p1.json') as {
      data: { content: Array<Record<string, unknown>> }
    }
    payload.data.content[0].followers = null
    delete payload.data.content[1].followers
    payload.data.content[2].followers = ''
    const rows = parseMexcLeaderboardPage({ list: payload, aiUids: [] }, ctx).rows
    expect(rows.map((row) => row.headlineCopierCount)).toEqual([null, null, null])
  })

  it('handles empty/malformed payloads', () => {
    expect(parseMexcLeaderboardPage({}, ctx).rows).toHaveLength(0)
    expect(parseMexcLeaderboardPage({ list: { data: null } }, ctx).rows).toHaveLength(0)
    const page = parseMexcLeaderboardPage(
      { list: { data: { total: 1, content: [{ nickname: 'no-uid' }] } } },
      ctx
    )
    expect(page.rows).toHaveLength(0)
    expect(page.reportedTotal).toBe(1)
  })
})

describe('parseMexcProfile', () => {
  const bundle = {
    trader: fixture('trader-30.json'),
    accumulate: fixture('accumulate-30.json'),
    dayPnl: fixture('day-pnl-30.json'),
    ability: fixture('ability-30.json'),
    hold: fixture('hold-30.json'),
    contractStat: fixture('contract-stat-30.json'),
    timeframe: 30,
  }

  it('extracts the per-TF 带单表现 stats block', () => {
    const profile = parseMexcProfile(bundle, ctx)
    expect(profile.stats).toHaveLength(1)
    const stats = profile.stats[0]
    expect(stats).toMatchObject({
      timeframe: 30,
      asOf: ctx.scrapedAt,
      roi: 56.84, // 0.5684 fraction
      pnl: 2431.95904,
      winRate: 88.7, // 0.887 fraction
      winPositions: 55,
      totalPositions: 62,
      copierCount: 33,
      aum: 2658.5861, // followCopyFunds 带单规模
      profitShareRate: 10, // profitRatio 0.1
      mdd: 0,
      sharpe: null,
      volume: null,
    })
    expect(stats.copierPnl).toBeCloseTo(-726.0971, 3)
    expect(stats.holdingDurationAvgHours).toBeCloseTo(43828 / 3600, 5)
    expect(stats.tradingPreferences).toMatchObject({
      contracts: expect.arrayContaining([
        expect.objectContaining({ contractName: 'SOL_USDT', tradeRatio: 0.3114 }),
      ]),
    })
    expect(profile.nickname).toBe('02*****3')
    expect(profile.avatarUrlOrigin).toMatch(/^https:\/\//)
  })

  it('captures radar percentiles, grade and style tags in extras (§12.2)', () => {
    const { extras } = parseMexcProfile(bundle, ctx).stats[0]
    expect(extras.ability_rating).toBe('A+')
    expect(extras.ability_scores).toMatchObject({ profit: 0.9781, win_rate: 0.9472 })
    expect(extras.style_tags).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'HIGH_PRESSURE' })])
    )
    expect(extras.settled_days).toBe(913)
    expect(extras.trade_frequency_per_week).toBe(13)
    expect(extras.total_equity).toBeCloseTo(12773.246, 2)
    expect(extras.profit_and_loss_ratio).toBe(4) // "4.0:1" parsed to a finite ratio (was a non-displaying string)
    expect(extras.max_hold_time_hours).toBeCloseTo(215932 / 3600, 4)
    expect(Array.isArray(extras.hold_histogram)).toBe(true)
  })

  it('builds 累计收益 dual-chart series + daily pnl bars', () => {
    const { series } = parseMexcProfile(bundle, ctx)
    const roi = series.find((s) => s.metric === 'roi')
    const pnl = series.find((s) => s.metric === 'pnl')
    const daily = series.find((s) => s.metric === 'pnl_daily')
    expect(roi?.points).toHaveLength(30)
    expect(roi?.timeframe).toBe(30)
    expect(roi?.points.at(-1)?.value).toBe(56.84)
    expect(pnl?.points.at(-1)?.value).toBe(2431.95904)
    expect(daily?.points).toHaveLength(30)
    // ms epochs → UTC ISO
    expect(roi?.points.at(-1)?.ts).toBe(new Date(1781193600000).toISOString())
  })

  it('yields no stats block when the trader payload is missing', () => {
    const profile = parseMexcProfile({ timeframe: 7 }, ctx)
    expect(profile.stats).toHaveLength(0)
    expect(profile.series).toHaveLength(0)
  })
})

describe('parseMexcPositions', () => {
  it('parses 当前带单 open lead orders', () => {
    const positions = parseMexcPositions(fixture('orders-p1.json'), ctx)
    expect(positions.length).toBeGreaterThanOrEqual(1)
    expect(positions[0]).toMatchObject({
      symbol: 'TAO_USDT',
      side: 'long', // positionType 1
      leverage: 200,
      size: 40.12,
      entryPrice: 239.6,
      markPrice: null,
      unrealizedPnl: null,
    })
  })
})

describe('parseMexcHistory', () => {
  it('parses 历史带单 with orderId dedupe + ms-epoch timestamps', () => {
    const rows = parseMexcHistory(fixture('orders-his-p1.json'), 'position_history', ctx)
    expect(rows).toHaveLength(10)
    const first = rows[0]
    expect(first).toMatchObject({
      kind: 'position_history',
      symbol: 'XAUT_USDT',
      side: 'long',
      leverage: 200,
      entryPrice: 4060.2,
      exitPrice: 4072,
      realizedPnl: 67.2246,
    })
    if (first.kind === 'position_history') {
      expect(first.openedAt).toBe(new Date(1781180668410).toISOString())
      expect(first.closedAt).toBe(new Date(1781181991265).toISOString())
    }
    // orderId-keyed hash is stable
    const again = parseMexcHistory(fixture('orders-his-p1.json'), 'position_history', ctx)
    expect(again[0].dedupeHash).toBe(first.dedupeHash)
  })

  it('parses 跟随者 rows (PII label stored for dedupe only)', () => {
    const rows = parseMexcHistory(fixture('followers-p1.json'), 'copiers', ctx)
    expect(rows.length).toBeGreaterThanOrEqual(5)
    const row = rows[0]
    expect(row.kind).toBe('copiers')
    if (row.kind === 'copiers') {
      expect(row.ts).toBe(ctx.scrapedAt)
      expect(row.copierInvested).toBe(30)
      expect(row.copierPnl).toBeCloseTo(2.0928, 3)
      expect(row.copierLabel).toContain('@') // masked email, never rendered
    }
  })

  it('rejects unsupported history kinds', () => {
    expect(() => parseMexcHistory({}, 'orders', ctx)).toThrow('not supported')
    expect(() => parseMexcHistory({}, 'transfers', ctx)).toThrow('not supported')
  })
})
