import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type {
  CopierAggregate,
  RecordKind,
  RecordsPage,
  SourceCapability,
} from '@/lib/data/serving/types'

export function capabilityWith(enabledKinds: RecordKind[]): SourceCapability {
  const enabled = new Set(enabledKinds)
  return {
    timeframes: { '7': 'native', '30': 'native', '90': 'native' },
    inceptionTf: false,
    metrics: [],
    surfaces: {
      positions: enabled.has('positions'),
      position_history: enabled.has('position_history'),
      orders: enabled.has('orders'),
      transfers: enabled.has('transfers'),
      copiers: enabled.has('copiers'),
    },
    copierDepth: 'none',
    currency: 'USD',
    isOnchain: false,
    derivedBoardNote: false,
    exchangeName: 'Test Exchange',
  }
}

const provenance = { source: 'okx', sourceAsOf: null, observedAt: null, publishedAt: null }

export function recordsPage(
  rows: Record<string, unknown>[],
  cacheState: RecordsPage['cacheState'] = 'warm'
): { success: true; data: RecordsPage } {
  return { success: true, data: { rows, nextCursor: null, provenance, cacheState } }
}

export function copierAggregate(copierCount: number | null): {
  success: true
  data: CopierAggregate
} {
  return {
    success: true,
    data: {
      copierCount,
      copierCountMax: null,
      totalCopierPnl: null,
      pnlDistribution: [],
      depth: 'full',
      provenance,
    },
  }
}

export const copierPending = { success: true as const, data: { cacheState: 'pending' as const } }

export interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
}

export function deferred<T = unknown>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** The `kind` query parameter of a records request URL. */
export function kindOf(url: string): RecordKind {
  return new URL(url, 'https://arena.test').searchParams.get('kind') as RecordKind
}

/** Real React Query client; retries (the records hook asks for 2) do not wait. */
export function queryWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0, gcTime: Infinity } },
  })
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }
}
