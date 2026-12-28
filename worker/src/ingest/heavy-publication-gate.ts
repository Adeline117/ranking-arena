/**
 * Process-level gate for large Tier-A publication transactions (#1698).
 *
 * The production database is a 2 GB instance. When several large boards
 * finished crawling in the same minutes, their publication transactions ran
 * side by side (bitunix 4.9k rows + 142k series points, bitget_spot 5.4k,
 * bybit_copytrade 7k, ...) and pushed memory commitment past the instance's
 * capacity: Postgres was OOM-restarted five times between 12-20 and 12-26.
 *
 * Crawling stays fully concurrent. Only the database write of a large
 * publication waits here, BEFORE its transaction opens, so a waiting job holds
 * no transaction and no row locks. Small publications never wait.
 */

/** Rows at or above this size count as a large publication. */
export const HEAVY_PUBLICATION_ROWS = 2_000

const DEFAULT_CAPACITY = 1
const MAX_CAPACITY = 4

export function heavyPublicationCapacity(raw: string | undefined): number {
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1) return DEFAULT_CAPACITY
  return Math.min(value, MAX_CAPACITY)
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  return reason instanceof Error
    ? reason
    : new Error('[heavy-publication-gate] wait cancelled before the publication started')
}

export class HeavyPublicationGate {
  private active = 0
  private readonly waiters: Array<() => void> = []

  constructor(private readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new Error(`[heavy-publication-gate] bad capacity ${capacity}`)
    }
  }

  /** Publications currently holding a slot (for tests and diagnostics). */
  get inFlight(): number {
    return this.active
  }

  /** Publications queued behind the held slots. */
  get queued(): number {
    return this.waiters.length
  }

  async run<T>(
    rowCount: number,
    signals: readonly (AbortSignal | undefined)[],
    work: () => Promise<T>
  ): Promise<T> {
    if (rowCount < HEAVY_PUBLICATION_ROWS) return work()
    await this.acquire(signals.filter((s): s is AbortSignal => s !== undefined))
    try {
      return await work()
    } finally {
      this.release()
    }
  }

  private acquire(signals: readonly AbortSignal[]): Promise<void> {
    const aborted = signals.find((s) => s.aborted)
    if (aborted) return Promise.reject(abortReason(aborted))
    if (this.active < this.capacity) {
      this.active += 1
      return Promise.resolve()
    }
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        for (const s of signals) s.removeEventListener('abort', onAbort)
      }
      const grant = () => {
        cleanup()
        resolve()
      }
      const onAbort = (event: Event) => {
        const index = this.waiters.indexOf(grant)
        if (index >= 0) this.waiters.splice(index, 1)
        cleanup()
        reject(abortReason(event.target as AbortSignal))
      }
      for (const s of signals) s.addEventListener('abort', onAbort, { once: true })
      this.waiters.push(grant)
    })
  }

  private release(): void {
    const next = this.waiters.shift()
    if (next) {
      // The slot passes straight to the next waiter; `active` is unchanged.
      next()
      return
    }
    this.active -= 1
  }
}

let processGate: HeavyPublicationGate | null = null

/** The one gate shared by every Tier-A publication in this worker process. */
export function heavyPublicationGate(): HeavyPublicationGate {
  processGate ??= new HeavyPublicationGate(
    heavyPublicationCapacity(process.env.INGEST_HEAVY_PUBLISH_CONCURRENCY)
  )
  return processGate
}

export function resetHeavyPublicationGateForTest(): void {
  processGate = null
}
