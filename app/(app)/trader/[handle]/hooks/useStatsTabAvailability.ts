'use client'

/**
 * Whether one serving trader has anything for the Stats tab, and whether the
 * tab is shown (phase 4A, #1594).
 *
 * Position history and orders are the requests the page already makes on
 * first paint (same React Query entries as the tab content). Transfers and
 * copiers are asked "stored only": the answer is what is already published,
 * and no on-demand upstream fetch is queued just because a page was viewed.
 * A trader whose only Stats data would come from an on-demand transfers or
 * copiers fetch therefore has no Stats tab. Only kinds the source supports
 * are asked.
 */

import { useEffect, useState } from 'react'
import { useCopierAggregate, useTraderRecords } from '@/lib/hooks/useTraderRecords'
import type { SourceCapability } from '@/lib/data/serving/types'
import {
  copierKindState,
  isStatsTabHidden,
  recordsKindState,
  resolveStatsTabAvailability,
  type StatsTabAvailability,
  type StatsTabKind,
  type StatsTabKindState,
} from '../stats-tab-visibility'
import type { TraderTabKey } from './useTraderTabs'

export interface StatsTabSubject {
  source: string
  exchangeTraderId: string
  capability: SourceCapability | null
  /** False for non-serving traders and suppressed account content: no request. */
  enabled: boolean
}

export function useStatsTabAvailability({
  source,
  exchangeTraderId,
  capability,
  enabled,
}: StatsTabSubject): StatsTabAvailability {
  const supports = (kind: StatsTabKind) => enabled && Boolean(capability?.surfaces?.[kind])

  const positionHistory = useTraderRecords({
    source,
    exchangeTraderId,
    kind: 'position_history',
    tf: 90,
    enabled: supports('position_history'),
  })
  const orders = useTraderRecords({
    source,
    exchangeTraderId,
    kind: 'orders',
    tf: 90,
    enabled: supports('orders'),
  })
  const transfers = useTraderRecords({
    source,
    exchangeTraderId,
    kind: 'transfers',
    tf: 90,
    enabled: supports('transfers'),
    storedOnly: true,
  })
  const copiers = useCopierAggregate({
    source,
    exchangeTraderId,
    enabled: supports('copiers'),
    storedOnly: true,
  })

  if (!enabled) return 'unknown'

  const states: Partial<Record<StatsTabKind, StatsTabKindState>> = {}
  if (supports('position_history')) {
    states.position_history = recordsKindState('position_history', positionHistory)
  }
  if (supports('orders')) states.orders = recordsKindState('orders', orders)
  if (supports('transfers')) states.transfers = recordsKindState('transfers', transfers)
  if (supports('copiers')) states.copiers = copierKindState(copiers)

  return resolveStatsTabAvailability(capability, states)
}

export interface UseStatsTabVisibilityOptions extends StatsTabSubject {
  tabKeys: TraderTabKey[]
  activeTab: TraderTabKey
  handleTabChange: (tab: TraderTabKey) => void
}

export interface StatsTabVisibility {
  availability: StatsTabAvailability
  /** The Stats tab button and swipe pane are left out. */
  statsTabHidden: boolean
  /** Tab keys of the swipe panes, in order (Stats left out when hidden). */
  swipeTabKeys: TraderTabKey[]
}

/**
 * Tab-bar decision for the Stats tab of the trader on screen: hides the tab
 * when the trader has nothing for it and moves an active Stats tab back to
 * Overview once that is confirmed. Never active for a disabled subject.
 */
export function useStatsTabVisibility({
  tabKeys,
  activeTab,
  handleTabChange,
  ...subject
}: UseStatsTabVisibilityOptions): StatsTabVisibility {
  const availability = useStatsTabAvailability(subject)
  const subjectKey = `${subject.source}:${subject.exchangeTraderId}`

  // A Stats tab that was open while the answer was unknown stays offered for
  // this trader until there is an answer, also after switching to another tab.
  const [keptSubject, setKeptSubject] = useState<string | null>(null)
  const openWhileUnknown = subject.enabled && availability === 'unknown' && activeTab === 'stats'
  useEffect(() => {
    if (openWhileUnknown) setKeptSubject(subjectKey)
  }, [openWhileUnknown, subjectKey])

  const statsTabHidden =
    subject.enabled &&
    isStatsTabHidden(availability, openWhileUnknown || keptSubject === subjectKey)

  // Confirmed empty (never "still loading", never "failed"): leave the tab.
  const leaveStats = subject.enabled && availability === 'empty' && activeTab === 'stats'
  useEffect(() => {
    if (leaveStats) handleTabChange('overview')
  }, [handleTabChange, leaveStats])

  return {
    availability,
    statsTabHidden,
    swipeTabKeys: statsTabHidden ? tabKeys.filter((key) => key !== 'stats') : tabKeys,
  }
}
