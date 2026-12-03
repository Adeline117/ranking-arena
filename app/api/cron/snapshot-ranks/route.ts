/**
 * Retired rank-history snapshot command.
 *
 * The prior command copied the sealed public cohort into public.rank_history
 * for sparklines. Nothing reads that table (public rank history returns an
 * unproved-history marker, lib/rankings/public-rank-history.ts), and storage
 * slimming (#735) archives and drops it. The endpoint stays
 * authentication-first and unavailable before it can touch any store.
 */

import {
  v1CronExecutionGate,
  v1CronExecutionUnavailableResponse,
} from '@/lib/cron/v1-execution-publication'

export const dynamic = 'force-dynamic'
export const maxDuration = 10

export function GET(request: Request) {
  return v1CronExecutionGate(request) ?? v1CronExecutionUnavailableResponse()
}
