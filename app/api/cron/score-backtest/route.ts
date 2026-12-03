/**
 * Retired Arena Score forward-backtest command.
 *
 * The prior command called snapshot_score_backtest() and
 * evaluate_score_backtest(30), which write public.score_backtest_snapshots and
 * public.score_backtest_runs. It was never scheduled in V1; storage slimming
 * (#735) archives and drops score_backtest_snapshots together with both
 * functions (score_backtest_runs is kept). A future backtest needs its own
 * reviewed, provenance-bound design. The endpoint stays authentication-first
 * and unavailable before it can touch any store.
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
