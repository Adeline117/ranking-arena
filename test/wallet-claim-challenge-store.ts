/**
 * In-memory stand-in for the PostgREST calls lib/services/wallet-verification.ts
 * makes against public.wallet_claim_challenges. It evaluates the same filters
 * the service sends (eq / is / not-is / gt / lt), and each UPDATE applies to
 * every matching row in one synchronous step, like the single conditional
 * UPDATE Postgres runs. Real-database semantics are proven separately in
 * supabase/migrations/__tests__/wallet-claim-challenges.pg17.sh.
 */

import type { PostgrestError } from '@supabase/supabase-js'
import type { Database } from '@/lib/supabase/database.types'

export type ChallengeRow = Database['public']['Tables']['wallet_claim_challenges']['Row']
type Operation = 'select' | 'insert' | 'update' | 'delete'
type Filter = (row: ChallengeRow) => boolean

export function postgrestError(code: string, message = `error ${code}`): PostgrestError {
  return { code, message, details: '', hint: '' } as PostgrestError
}

export function createWalletChallengeStore() {
  const rows: ChallengeRow[] = []
  const failures: Partial<Record<Operation, PostgrestError[]>> = {}
  const calls: Array<{ table: string; op: Operation }> = []

  function takeFailure(op: Operation): PostgrestError | null {
    return failures[op]?.shift() ?? null
  }

  function builder(table: string, op: Operation, payload?: Partial<ChallengeRow>) {
    calls.push({ table, op })
    const filters: Filter[] = []

    const run = (): { data: ChallengeRow[] | null; error: PostgrestError | null } => {
      if (table !== 'wallet_claim_challenges') {
        return { data: null, error: postgrestError('PGRST205', `unknown table ${table}`) }
      }
      const failure = takeFailure(op)
      if (failure) return { data: null, error: failure }

      if (op === 'insert') {
        const row = payload as Partial<ChallengeRow> & { nonce: string }
        if (rows.some((existing) => existing.nonce === row.nonce)) {
          return { data: null, error: postgrestError('23505', 'duplicate nonce') }
        }
        rows.push({
          id: `id-${rows.length + 1}`,
          created_at: new Date().toISOString(),
          consumed_at: null,
          reservation_token: null,
          ...row,
        } as ChallengeRow)
        return { data: null, error: null }
      }

      const matched = rows.filter((row) => filters.every((filter) => filter(row)))
      if (op === 'delete') {
        for (const row of matched) rows.splice(rows.indexOf(row), 1)
        return { data: matched, error: null }
      }
      if (op === 'update') {
        for (const row of matched) Object.assign(row, payload)
      }
      return { data: matched.map((row) => ({ ...row })), error: null }
    }

    const chain = {
      eq(column: keyof ChallengeRow, value: unknown) {
        filters.push((row) => row[column] === value)
        return chain
      },
      is(column: keyof ChallengeRow, value: null) {
        filters.push((row) => row[column] === value)
        return chain
      },
      not(column: keyof ChallengeRow, operator: 'is', value: null) {
        filters.push((row) => row[column] !== value)
        return chain
      },
      gt(column: keyof ChallengeRow, value: string) {
        filters.push((row) => Date.parse(String(row[column])) > Date.parse(value))
        return chain
      },
      lt(column: keyof ChallengeRow, value: string) {
        filters.push((row) => Date.parse(String(row[column])) < Date.parse(value))
        return chain
      },
      select() {
        return chain
      },
      async maybeSingle() {
        const { data, error } = run()
        return { data: data?.[0] ?? null, error }
      },
      then<T>(
        resolve: (value: { data: ChallengeRow[] | null; error: PostgrestError | null }) => T,
        reject?: (reason: unknown) => T
      ) {
        try {
          return Promise.resolve(resolve(run()))
        } catch (error) {
          return reject ? Promise.resolve(reject(error)) : Promise.reject(error)
        }
      },
    }
    return chain
  }

  const client = {
    from(table: string) {
      return {
        select: () => builder(table, 'select'),
        insert: (payload: Partial<ChallengeRow>) => builder(table, 'insert', payload),
        update: (payload: Partial<ChallengeRow>) => builder(table, 'update', payload),
        delete: () => builder(table, 'delete'),
      }
    },
  }

  return {
    rows,
    calls,
    /** Make the next call of this kind return a PostgREST error. */
    failNext(op: Operation, error: PostgrestError) {
      ;(failures[op] ??= []).push(error)
    },
    find(nonce: string) {
      return rows.find((row) => row.nonce === nonce)
    },
    client,
  }
}
