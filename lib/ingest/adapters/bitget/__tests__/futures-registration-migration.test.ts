/**
 * The bitget_futures registration migration (20261201005542, #805) carries
 * the reviewed copy of BITGET_FUTURES_LEADERBOARD_EXHAUSTION and registers the
 * capture contract this adapter asks for. The database compares the
 * completeness block's declaration with the registered one, so any drift
 * between the two makes every capture fail its proof.
 */

import { readFileSync } from 'fs'
import { join } from 'path'

import { LEADERBOARD_ACQUISITION_MANIFEST_V4_CONTRACT } from '../../../acquisition-manifest'
import type { SourceRow } from '../../../core/types'
import { BITGET_FUTURES_LEADERBOARD_EXHAUSTION, bitgetAdapter } from '..'

const MIGRATION = join(
  process.cwd(),
  'supabase/migrations/20261201005542_register_bitget_futures_signed_boundary_v4_capture_contract.sql'
)

function seedLiterals(sql: string): unknown[] {
  const seed = sql.slice(
    sql.indexOf('INSERT INTO bitget_futures_capture_seed VALUES'),
    sql.indexOf('DO $preflight$')
  )
  return [...seed.matchAll(/'(\{[^']*\})'/g)].map((match) => JSON.parse(match[1]))
}

describe('bitget_futures registration migration (#805)', () => {
  const sql = readFileSync(MIGRATION, 'utf8')
  const [declaration, countShiftAck] = seedLiterals(sql)

  it('registers exactly BITGET_FUTURES_LEADERBOARD_EXHAUSTION', () => {
    expect(declaration).toEqual(BITGET_FUTURES_LEADERBOARD_EXHAUSTION)
  })

  it('registers the V4 capture contract the adapter requests for bitget_futures', () => {
    const src = { slug: 'bitget_futures', product_type: 'futures' } as SourceRow
    expect(bitgetAdapter.leaderboardAcquisitionContractFor?.(src)).toBe(
      LEADERBOARD_ACQUISITION_MANIFEST_V4_CONTRACT
    )
    expect(sql).toContain(
      `'${LEADERBOARD_ACQUISITION_MANIFEST_V4_CONTRACT}',\n  source_row.adapter_slug,`
    )
  })

  it('acknowledges the probe level per window: in-scope rows minus merged traders', () => {
    // 2026-11-30 probe: 7D 491 + 459 (5 merged), 30D 405 + 701 (7), 90D 588 + 1,044 (6).
    expect(countShiftAck).toEqual({
      '7': 491 + 459 - 5,
      '30': 405 + 701 - 7,
      '90': 588 + 1044 - 6,
    })
  })
})
