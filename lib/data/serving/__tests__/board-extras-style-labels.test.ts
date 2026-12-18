/**
 * #1621 (owner option A on #953): the exchange's own style labels, carried
 * as-is from the stored raw board row. Every case below reads the repo's real
 * recorded board fixtures.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  EXCHANGE_STYLE_LABELS_KEY,
  MAX_EXCHANGE_STYLE_LABELS,
  projectBoardExtras,
} from '@/lib/data/serving/board-extras'

type Dict = Record<string, unknown>

function boardRows(fixture: string, path: string[]): Dict[] {
  let value: unknown = JSON.parse(
    readFileSync(join(process.cwd(), 'lib/ingest/adapters', fixture), 'utf8')
  )
  for (const key of path) value = (value as Dict)[key]
  if (!Array.isArray(value) || value.length === 0) throw new Error(`no board rows in ${fixture}`)
  return value as Dict[]
}

const labels = (source: string, raw: Dict) =>
  projectBoardExtras(source, raw)[EXCHANGE_STYLE_LABELS_KEY]

describe('exchange_style_labels from the board row (#1621)', () => {
  describe('mexc_futures', () => {
    const rows = boardRows('mexc/__tests__/fixtures/traders-v2-p1.json', ['data', 'content'])

    it('carries the tag text, never the code, capped at the maximum', () => {
      // The row has nine tags; the ninth ("High ROI") is past the cap.
      expect(labels('mexc_futures', rows[0])).toEqual([
        'High Stress Tolerance',
        'High-Risk High-Return',
        'Short-Term Holding',
        '> 24H entries',
        'Neutral',
        'Altcoins',
        'Low Frequency',
        'High PNL',
      ])
    })

    it('keeps the text of numeric-coded tags and drops tags without text', () => {
      expect(labels('mexc_futures', rows[1])).toContain('API Trading')
      expect(
        labels('mexc_futures', {
          tags: [
            { code: '1002' },
            { code: '1001', content: '' },
            { code: 'GOLD', content: 'GOLD' },
          ],
        })
      ).toBeUndefined()
    })

    it('stays within the maximum on every recorded row', () => {
      for (const row of rows) {
        const value = labels('mexc_futures', row) as string[] | undefined
        expect((value ?? []).length).toBeLessThanOrEqual(MAX_EXCHANGE_STYLE_LABELS)
      }
    })
  })

  describe('gate_futures', () => {
    const rows = boardRows('gate/__tests__/fixtures/leaderboard-fut-p1.json', ['data', 'list'])

    it('carries label_info text and style_label titles, dropping untranslated keys', () => {
      // Row 0 also has "HighLeverageName", an untranslated key, not text.
      expect(labels('gate_futures', rows[0])).toEqual(['短线', '低频', '保守'])
      expect(labels('gate_futures', rows[1])).toEqual(['长线', '高频', '激进', '重仓博弈'])
    })

    it('carries nothing for the CFD board, whose rows have no labels', () => {
      for (const row of boardRows('gate/__tests__/fixtures/leaderboard-cfd-p1.json', [
        'data',
        'lists',
      ])) {
        expect(EXCHANGE_STYLE_LABELS_KEY in projectBoardExtras('gate_cfd', row)).toBe(false)
      }
    })
  })

  describe('xt_futures', () => {
    const rows = boardRows('xt/__tests__/fixtures/leaderboard-fut-30.json', ['result', 'items'])

    it('carries the labels trimmed', () => {
      expect(labels('xt_futures', rows[0])).toEqual(['Short term', 'Long term'])
      expect(labels('xt_futures', rows[1])).toEqual(['Long term', 'Low frequency', 'conservative'])
    })

    it('carries nothing for the spot board, whose rows have no labels', () => {
      const spot = boardRows('xt/__tests__/fixtures/leaderboard-spot-30.json', ['result', 'items'])
      expect(EXCHANGE_STYLE_LABELS_KEY in projectBoardExtras('xt_spot', spot[0])).toBe(false)
    })
  })

  it('caps, trims, de-duplicates and never invents text', () => {
    const many = Array.from({ length: 12 }, (_, i) => `  Label ${i}  `)
    expect(labels('xt_futures', { label: [...many, 'Label 0'] })).toEqual(
      many.slice(0, MAX_EXCHANGE_STYLE_LABELS).map((l) => l.trim())
    )
    expect(labels('xt_futures', { label: ['', '   ', 'Short term', 'Short term', 7] })).toEqual([
      'Short term',
    ])
    expect(labels('xt_futures', { label: 'Short term' })).toBeUndefined()
  })

  it('is not carried for sources whose board row has no labels (bitget, htx)', () => {
    const bitget = boardRows('bitget/__tests__/fixtures/uta-board-futures-7d-p1.json', [
      'data',
      'rows',
    ])
    expect(EXCHANGE_STYLE_LABELS_KEY in projectBoardExtras('bitget_futures', bitget[0])).toBe(false)
    const htx = boardRows('htx/__tests__/fixtures/rank-futures-p1.json', ['data', 'itemList'])
    expect(EXCHANGE_STYLE_LABELS_KEY in projectBoardExtras('htx_futures', htx[0])).toBe(false)
  })
})
