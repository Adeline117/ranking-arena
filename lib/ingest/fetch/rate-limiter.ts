/**
 * Per-session pacing for adapter fetches (spec §4 anti-bot baseline):
 * start at 1 req / rate_budget_ms with jitter; exponential backoff on
 * 403/429/captcha. One PacedGate per FetchSession — sources scale by
 * adding parallel sessions on different IPs, never by speeding one up.
 */

export interface PacedGateOptions {
  /** Minimum gap between request starts (sources.rate_budget_ms). */
  budgetMs: number
  /** Random extra delay added per request: [0, jitterMs). */
  jitterMs?: number
  /** Base backoff after a blocked response (doubles per consecutive block). */
  backoffBaseMs?: number
  /** Cap for exponential backoff. */
  backoffMaxMs?: number
}

export class BlockedUpstreamError extends Error {
  constructor(
    public readonly status: number,
    url: string,
    /**
     * Value of a `cf-mitigated` response header, when the block is a
     * Cloudflare challenge page rather than a plain refusal. Recorded so the
     * failure diagnosis says "access verification"; never bypassed.
     */
    public readonly challenge: string | null = null
  ) {
    super(
      `[ingest] blocked upstream (${status}): ${url}` +
        (challenge ? ` — Cloudflare challenge (cf-mitigated: ${challenge})` : '')
    )
    this.name = 'BlockedUpstreamError'
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export class PacedGate {
  private nextAllowedAt = 0
  private blockedUntil = 0
  private consecutiveBlocks = 0
  private budgetMs: number
  private jitterMs: number
  private readonly backoffBaseMs: number
  private readonly backoffMaxMs: number

  constructor(opts: PacedGateOptions) {
    this.budgetMs = opts.budgetMs
    this.jitterMs = opts.jitterMs ?? Math.round(opts.budgetMs / 2)
    this.backoffBaseMs = opts.backoffBaseMs ?? 5_000
    this.backoffMaxMs = opts.backoffMaxMs ?? 120_000
  }

  /** Raise (never lower) the request gap, e.g. when a shared gate gains a slower member. */
  raiseBudget(budgetMs: number): void {
    if (Number.isFinite(budgetMs) && budgetMs > this.budgetMs) {
      this.budgetMs = budgetMs
      this.jitterMs = Math.max(this.jitterMs, Math.round(budgetMs / 2))
    }
  }

  /** Current consecutive-block count (feeds the circuit breaker). */
  get blocks(): number {
    return this.consecutiveBlocks
  }

  /**
   * Run fn under the gate. On BlockedUpstreamError the gate backs off
   * exponentially and rethrows — retry policy belongs to the caller (BullMQ
   * job attempts), not the gate, so a hard-blocked source fails fast into
   * the circuit breaker instead of spinning here.
   */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    // Reserve the start slot before sleeping, so concurrent callers sharing
    // one gate (see sharedPacedGate) queue behind each other instead of all
    // waking at the same nextAllowedAt.
    const now = Date.now()
    const jitter = Math.floor(Math.random() * this.jitterMs)
    const startAt = Math.max(now, this.nextAllowedAt) + jitter
    this.nextAllowedAt = startAt + this.budgetMs
    if (startAt > now) await sleep(startAt - now)
    // A block seen by another caller while this one slept still applies.
    const blockedWait = this.blockedUntil - Date.now()
    if (blockedWait > 0) await sleep(blockedWait)

    try {
      const result = await fn()
      this.consecutiveBlocks = 0
      return result
    } catch (err) {
      if (err instanceof BlockedUpstreamError) {
        this.consecutiveBlocks += 1
        const backoff = Math.min(
          this.backoffBaseMs * 2 ** (this.consecutiveBlocks - 1),
          this.backoffMaxMs
        )
        this.blockedUntil = Date.now() + backoff
        this.nextAllowedAt = Math.max(this.nextAllowedAt, this.blockedUntil)
      }
      throw err
    }
  }
}

const sharedGates = new Map<string, PacedGate>()

/**
 * Process-wide gate for sessions that hit one upstream rate limit from
 * several sources (e.g. bitget spot/futures/cfd on the same trace API).
 * Sources opt in with sources.meta.rate_limit_group (+ rate_limit_group_lanes);
 * the key is scoped per fetch lane so only the same kind of work queues together.
 * The first caller's budget is kept, raised if a later caller asks for more.
 */
export function sharedPacedGate(key: string, budgetMs: number): PacedGate {
  const existing = sharedGates.get(key)
  if (existing) {
    existing.raiseBudget(budgetMs)
    return existing
  }
  const gate = new PacedGate({ budgetMs })
  sharedGates.set(key, gate)
  return gate
}

/** Test hook: forget every shared gate. */
export function resetSharedPacedGatesForTest(): void {
  sharedGates.clear()
}

/** Classify an HTTP status as a block signal (403/429/anti-bot challenge). */
export function isBlockedStatus(status: number): boolean {
  return status === 403 || status === 429 || status === 401
}
