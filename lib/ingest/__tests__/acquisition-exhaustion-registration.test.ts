/**
 * exhaustionRegistrationIssue (#882): the worker asks it before finalizing an
 * attempt as exhausted. The database records the proof only when the
 * source's arena.leaderboard_exhaustion_contracts row equals the manifest's
 * declaration as jsonb, so key order does not matter and every value does.
 */

import { readFileSync } from 'fs'
import { join } from 'path'

import { exhaustionRegistrationIssue } from '../acquisition-exhaustion'
import { OKX_WEB3_LEADERBOARD_EXHAUSTION } from '../adapters/okx-web3'

/** The declaration 20261130111007 registers for okx_web3_solana, as the database returns it. */
function registeredOkxWeb3Declaration(): unknown {
  const sql = readFileSync(
    join(
      __dirname,
      '../../../supabase/migrations/20261130111007_register_okx_web3_solana_live_board_exhaustion_contract.sql'
    ),
    'utf8'
  )
  const match = /\('okx_web3_solana',\s*'(\{[^']+\})'\)/.exec(sql)
  if (match === null) throw new Error('okx_web3_solana seed declaration not found')
  return JSON.parse(match[1])
}

/** Re-key objects the way jsonb stores them (shorter keys first, then bytewise). */
function jsonbKeyOrder(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(jsonbKeyOrder)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.keys(value)
      .sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0))
      .map((key) => [key, jsonbKeyOrder((value as Record<string, unknown>)[key])])
  )
}

describe('exhaustionRegistrationIssue', () => {
  it('accepts the okx_web3_solana registration of 20261130111007 (same declaration, jsonb key order)', () => {
    const registered = jsonbKeyOrder(registeredOkxWeb3Declaration())
    expect(Object.keys(registered as object)).not.toEqual(
      Object.keys(OKX_WEB3_LEADERBOARD_EXHAUSTION)
    )
    expect(exhaustionRegistrationIssue(OKX_WEB3_LEADERBOARD_EXHAUSTION, registered)).toBeNull()
  })

  it('names a missing registration (production okx_web3_solana, 2026-12-03)', () => {
    expect(exhaustionRegistrationIssue(OKX_WEB3_LEADERBOARD_EXHAUSTION, null)).toBe(
      'no exhaustion contract is registered for the source (arena.leaderboard_exhaustion_contracts)'
    )
    expect(exhaustionRegistrationIssue(OKX_WEB3_LEADERBOARD_EXHAUSTION, undefined)).not.toBeNull()
  })

  it.each([
    ['a wider drift allowance', { max_drift_bps: 101 }],
    ['another total path', { path: ['data', 'total'] }],
  ])('refuses a registration with %s', (_label, boardVersion) => {
    const registered = {
      ...OKX_WEB3_LEADERBOARD_EXHAUSTION,
      board_version: { ...OKX_WEB3_LEADERBOARD_EXHAUSTION.board_version, ...boardVersion },
    }
    expect(exhaustionRegistrationIssue(OKX_WEB3_LEADERBOARD_EXHAUSTION, registered)).toBe(
      'the registered exhaustion contract differs from the adapter declaration'
    )
  })

  it('refuses a registration with an extra key or another duplicate allowance', () => {
    expect(
      exhaustionRegistrationIssue(OKX_WEB3_LEADERBOARD_EXHAUSTION, {
        ...OKX_WEB3_LEADERBOARD_EXHAUSTION,
        max_duplicate_rows: 39,
      })
    ).not.toBeNull()
    expect(
      exhaustionRegistrationIssue(OKX_WEB3_LEADERBOARD_EXHAUSTION, {
        ...OKX_WEB3_LEADERBOARD_EXHAUSTION,
        identity_merge: { kind: 'best_rank', identity_path: ['walletAddress'] },
      })
    ).not.toBeNull()
  })

  it('refuses a value the canonical form cannot encode instead of throwing', () => {
    expect(
      exhaustionRegistrationIssue(OKX_WEB3_LEADERBOARD_EXHAUSTION, {
        ...OKX_WEB3_LEADERBOARD_EXHAUSTION,
        max_duplicate_rows: Number.NaN,
      })
    ).not.toBeNull()
  })
})
