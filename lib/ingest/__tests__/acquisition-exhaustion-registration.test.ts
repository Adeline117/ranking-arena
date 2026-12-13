/**
 * exhaustionRegistrationIssue (#882): the worker asks it before finalizing an
 * attempt as exhausted. The database records the proof only when the
 * source's arena.leaderboard_exhaustion_contracts row equals the manifest's
 * declaration as jsonb, so key order does not matter and every value does.
 */

import { readFileSync } from 'fs'
import { join } from 'path'

import { exhaustionRegistrationIssue } from '../acquisition-exhaustion'
import { BITUNIX_FUTURES_LEADERBOARD_EXHAUSTION } from '../adapters/bitunix'
import {
  GATE_CFD_LEADERBOARD_EXHAUSTION,
  GATE_FUTURES_LEADERBOARD_EXHAUSTION,
} from '../adapters/gate'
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

/** The declaration 20261204174015 registers for one gate source, as the database returns it. */
function registeredGateDeclaration(slug: 'gate_futures' | 'gate_cfd'): unknown {
  const sql = readFileSync(
    join(
      __dirname,
      '../../../supabase/migrations/20261204174015_register_gate_live_board_exhaustion_contracts.sql'
    ),
    'utf8'
  )
  const match = new RegExp(`\\('${slug}',\\s*'(\\{[^']+\\})'\\)`).exec(sql)
  if (match === null) throw new Error(`${slug} seed declaration not found`)
  return JSON.parse(match[1])
}

describe('exhaustionRegistrationIssue', () => {
  it('accepts the bitunix_futures registration of 20261212203206 (#1060)', () => {
    const sql = readFileSync(
      join(
        __dirname,
        '../../../supabase/migrations/20261212203206_register_bitunix_live_board_exhaustion_contract.sql'
      ),
      'utf8'
    )
    const match = /\('bitunix_futures',\s*'(\{[^']+\})'\)/.exec(sql)
    if (match === null) throw new Error('bitunix_futures seed declaration not found')
    const registered = jsonbKeyOrder(JSON.parse(match[1]))
    expect(
      exhaustionRegistrationIssue(BITUNIX_FUTURES_LEADERBOARD_EXHAUSTION, registered)
    ).toBeNull()
    expect(
      exhaustionRegistrationIssue(GATE_FUTURES_LEADERBOARD_EXHAUSTION, registered)
    ).not.toBeNull()
  })

  it.each([
    ['gate_futures', GATE_FUTURES_LEADERBOARD_EXHAUSTION, GATE_CFD_LEADERBOARD_EXHAUSTION],
    ['gate_cfd', GATE_CFD_LEADERBOARD_EXHAUSTION, GATE_FUTURES_LEADERBOARD_EXHAUSTION],
  ] as const)(
    'accepts the %s registration of 20261204174015 and refuses the other board (#944)',
    (slug, own, other) => {
      const registered = jsonbKeyOrder(registeredGateDeclaration(slug))
      expect(exhaustionRegistrationIssue(own, registered)).toBeNull()
      expect(exhaustionRegistrationIssue(other, registered)).toBe(
        'the registered exhaustion contract differs from the adapter declaration'
      )
    }
  )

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
