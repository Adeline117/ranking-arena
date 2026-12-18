/**
 * #1621 (owner option B on #953): the exchanges' style labels mapped onto
 * Arena's unified categories. Coverage and per-source cases read the repo's
 * real recorded fixtures.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { EXCHANGE_STYLE_LABELS_KEY, projectBoardExtras } from '@/lib/data/serving/board-extras'
import { parseBitgetProfile } from '@/lib/ingest/adapters/bitget/parsers'
import { parseHtxProfile } from '@/lib/ingest/adapters/htx/parsers'
import type { ParseCtx } from '@/lib/ingest/core/types'
import {
  STYLE_CATEGORIES,
  STYLE_VOCABULARIES,
  categorize,
  normalizeStyleLabel,
  type StyleVocabularyFamily,
} from '@/lib/rankings/trading-style-categories'

type Dict = Record<string, unknown>
const ADAPTERS = join(process.cwd(), 'lib/ingest/adapters')

const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null
const dicts = (v: unknown): Dict[] => (Array.isArray(v) ? v.filter(isDict) : [])

/** Every label text the source's recorded fixtures contain, wherever it sits. */
function fixtureLabels(family: StyleVocabularyFamily): Set<string> {
  const found = new Set<string>()
  const add = (v: unknown) => {
    if (typeof v === 'string' && v.trim().length > 0) found.add(v)
  }
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk)
    if (!isDict(node)) return
    if (family === 'mexc') dicts(node.tags).forEach((tag) => add(tag.content))
    if (family === 'gate') {
      if (isDict(node.label_info)) dicts(node.label_info.text).forEach((l) => add(l.label_name))
      dicts(node.style_label).forEach((l) => add(l.label_title))
    }
    if (family === 'xt' && Array.isArray(node.label)) node.label.forEach(add)
    // Profile labels (not on the board row): trace labelVos, CFD publicDetail.labels.
    if (family === 'bitget')
      [...dicts(node.labelVos), ...dicts(node.labels)].forEach((l) => add(l.name))
    if (family === 'htx' && typeof node.tagMappings === 'string') {
      node.tagMappings.split(',').forEach(add)
    }
    Object.values(node).forEach(walk)
  }
  const dir = join(ADAPTERS, family, '__tests__/fixtures')
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    walk(JSON.parse(readFileSync(join(dir, file), 'utf8')))
  }
  return found
}

function boardRows(fixture: string, path: string[]): Dict[] {
  let value: unknown = JSON.parse(readFileSync(join(ADAPTERS, fixture), 'utf8'))
  for (const key of path) value = (value as Dict)[key]
  return value as Dict[]
}

/** What the trader page sees: the projected labels, then categorized. */
function categoriesOfRow(source: string, row: Dict) {
  const labels = projectBoardExtras(source, row)[EXCHANGE_STYLE_LABELS_KEY]
  return categorize(source, Array.isArray(labels) ? labels : []).map(
    ({ category, sourceLabels }) => [category, sourceLabels]
  )
}

describe('trading-style vocabulary (#1621)', () => {
  it.each(['mexc', 'gate', 'xt', 'bitget', 'htx'] as const)(
    'gives every %s fixture label a place: mapped or deliberately unmapped',
    (family) => {
      const labels = fixtureLabels(family)
      expect(labels.size).toBeGreaterThan(0)
      const { mapped, unmapped } = STYLE_VOCABULARIES[family]
      const homeless = [...labels].filter((label) => {
        const key = normalizeStyleLabel(label)
        return !(key in mapped) && !(key in unmapped)
      })
      expect(homeless).toEqual([])
    }
  )

  it.each(['mexc', 'gate', 'xt', 'bitget', 'htx'] as const)(
    'keeps %s keys normalized, unique across lists, with a reason each',
    (family) => {
      const { mapped, unmapped } = STYLE_VOCABULARIES[family]
      for (const [key, entry] of Object.entries(mapped)) {
        expect(key).toBe(normalizeStyleLabel(key))
        expect(key in unmapped).toBe(false)
        expect(entry.why.length).toBeGreaterThan(0)
        if (entry.category) expect(STYLE_CATEGORIES[entry.category]).toBe(entry.dimension)
      }
      for (const [key, why] of Object.entries(unmapped)) {
        expect(key).toBe(normalizeStyleLabel(key))
        expect(why.length).toBeGreaterThan(0)
      }
    }
  )

  it('covers the Bitget and HTX samples named in the #953 decision comment', () => {
    for (const [family, labels] of [
      ['bitget', ['超短线', '高频', '多元专家']],
      ['htx', ['Short-term', 'Momentum', 'Prudent']],
    ] as const) {
      const { mapped, unmapped } = STYLE_VOCABULARIES[family]
      for (const label of labels) {
        const key = normalizeStyleLabel(label)
        expect(key in mapped || key in unmapped).toBe(true)
      }
    }
  })

  it('covers the labels named in the #953 decision comment (MEXC codes)', () => {
    const { mapped, unmapped } = STYLE_VOCABULARIES.mexc
    const all = { ...mapped, ...unmapped }
    const codes = Object.values(all).map((v) => (typeof v === 'string' ? v : v.why))
    for (const code of [
      'INTRADAY',
      'DAY',
      'EIGHT_HOUR',
      'RANGE',
      'HIGH_LEVERAGE',
      'LOW_LEVERAGE',
      'HIGH_PRESSURE',
      'LOW_PRESSURE',
      'NO_PRESSURE',
      'SECONDARY_CRYPTO',
      'MEME_CRYPTO',
      '1001',
      '1002',
      '1010',
      '1011',
    ]) {
      expect(codes.some((why) => why.startsWith(`[${code}]`))).toBe(true)
    }
  })
})

describe('categorize (#1621)', () => {
  it('drops unknown labels and unknown sources, never guessing', () => {
    expect(categorize('xt_futures', ['Scalper', 'Swing trader', 42])).toEqual([])
    expect(categorize('bitget_spot', ['超短线', '高频'])).toEqual([])
    expect(categorize('gate_futures', ['Short term'])).toEqual([])
    expect(categorize('htx_futures', ['短线'])).toEqual([])
  })

  it('normalizes text: trim and case-fold', () => {
    expect(categorize('xt_futures', [' SHORT TERM ', 'Conservative'])).toEqual([
      { dimension: 'holding', category: 'short_term', sourceLabels: ['SHORT TERM'] },
      { dimension: 'risk', category: 'conservative', sourceLabels: ['Conservative'] },
    ])
  })

  it('omits a dimension whose labels disagree, and keeps the others', () => {
    expect(categorize('gate_futures', ['保守', '激进', '高频'])).toEqual([
      { dimension: 'frequency', category: 'high_frequency', sourceLabels: ['高频'] },
    ])
    expect(categorize('mexc_futures', ['High-Risk High-Return', 'Conservative'])).toEqual([])
  })

  it('counts dimension-only labels as disagreement', () => {
    // XT often sends both holding labels; Long term has no category but still
    // contradicts Short term.
    expect(categorize('xt_futures', ['Short term', 'Long term'])).toEqual([])
    expect(categorize('mexc_futures', ['High Frequency', 'Low Frequency'])).toEqual([])
    expect(categorize('mexc_futures', ['Balanced'])).toEqual([])
  })

  it('merges agreeing labels into one category with all their texts', () => {
    expect(categorize('gate_futures', ['激进', '重仓博弈', '激进'])).toEqual([
      { dimension: 'risk', category: 'aggressive', sourceLabels: ['激进', '重仓博弈'] },
    ])
  })

  it('returns at most one category per dimension, in dimension order', () => {
    const out = categorize('mexc_futures', [
      'Conservative',
      'High Frequency',
      'Day Trading',
      'API Trading',
    ])
    expect(out.map((c) => c.dimension)).toEqual(['holding', 'frequency', 'leverage'])
  })

  describe('from the recorded board rows', () => {
    it('mexc_futures', () => {
      const rows = boardRows('mexc/__tests__/fixtures/traders-v2-p1.json', ['data', 'content'])
      // Low Frequency has no category; holding and leverage map.
      expect(categoriesOfRow('mexc_futures', rows[0])).toEqual([
        ['short_term', ['Short-Term Holding']],
        ['high_leverage', ['High-Risk High-Return']],
      ])
      for (const row of rows) {
        const out = categoriesOfRow('mexc_futures', row)
        expect(new Set(out.map(([c]) => c)).size).toBe(out.length)
      }
      const all = rows.flatMap((row) => categoriesOfRow('mexc_futures', row).map(([c]) => c))
      expect(all).toEqual(expect.arrayContaining(['intraday', 'swing', 'high_frequency']))
    })

    it('gate_futures', () => {
      const rows = boardRows('gate/__tests__/fixtures/leaderboard-fut-p1.json', ['data', 'list'])
      expect(categoriesOfRow('gate_futures', rows[0])).toEqual([
        ['short_term', ['短线']],
        ['conservative', ['保守']],
      ])
      expect(categoriesOfRow('gate_futures', rows[1])).toEqual([
        ['high_frequency', ['高频']],
        ['aggressive', ['激进', '重仓博弈']],
      ])
    })

    it('xt_futures', () => {
      const rows = boardRows('xt/__tests__/fixtures/leaderboard-fut-30.json', ['result', 'items'])
      expect(categoriesOfRow('xt_futures', rows[0])).toEqual([])
      expect(categoriesOfRow('xt_futures', rows[1])).toEqual([['conservative', ['conservative']]])
    })
    // Bitget and HTX labels are on the profile, stored by the parser as
    // trader_stats.extras style_labels / style_tags; categorize what it stores.
    const profileCtx = (sourceSlug: string): ParseCtx => ({
      sourceSlug,
      currency: 'USDT',
      tfLabelMap: {},
      scrapedAt: '2026-12-18T00:00:00.000Z',
      meta: {},
    })
    const fixtureJson = (path: string): Dict =>
      JSON.parse(readFileSync(join(ADAPTERS, path), 'utf8')) as Dict
    const categoriesOf = (source: string, labels: unknown) =>
      categorize(source, Array.isArray(labels) ? labels : []).map(({ category, sourceLabels }) => [
        category,
        sourceLabels,
      ])

    it('bitget_futures (trace profile labelVos)', () => {
      const profile = parseBitgetProfile(
        {
          detailV2: fixtureJson('bitget/__tests__/fixtures/profile-detail-v2.json'),
          cycleData: fixtureJson('bitget/__tests__/fixtures/profile-cycle-30.json'),
          timeframe: 30,
        },
        profileCtx('bitget_futures')
      )
      // 多元专家 (coin breadth) has no category.
      expect(categoriesOf('bitget_futures', profile.stats[0].extras.style_labels)).toEqual([
        ['high_frequency', ['高频']],
      ])
    })

    it('bitget_cfd (CFD profile publicDetail.labels)', () => {
      const capture = fixtureJson('bitget/__tests__/fixtures/cfd-profile-capture-90.json')
      const profile = parseBitgetProfile(
        {
          cfdDetails: capture.details as Dict,
          cfdPerformance: capture.performance as Dict,
          timeframe: 90,
        },
        profileCtx('bitget_cfd')
      )
      expect(categoriesOf('bitget_cfd', profile.stats[0].extras.style_labels)).toEqual([
        ['short_term', ['超短线']],
      ])
    })

    it('htx_futures (profile tagMappings)', () => {
      const profile = parseHtxProfile(
        {
          baseInfo: fixtureJson('htx/__tests__/fixtures/base-info.json'),
          performance: fixtureJson('htx/__tests__/fixtures/performance.json'),
          timeframe: 90,
        },
        profileCtx('htx_futures')
      )
      // Momentum (a strategy) has no category.
      expect(categoriesOf('htx_futures', profile.stats[0].extras.style_tags)).toEqual([
        ['short_term', ['Short-term']],
        ['conservative', ['Prudent']],
      ])
    })
  })
})
