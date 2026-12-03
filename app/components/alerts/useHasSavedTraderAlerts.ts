'use client'

import { useEffect, useState } from 'react'
import { authedFetch } from '@/lib/api/client'
import { useAuthSession } from '@/lib/hooks/useAuthSession'
import { logger } from '@/lib/logger'
import { captureSettingsViewer } from '@/app/(app)/settings/hooks/settings-viewer-scope'

type TraderAlertsPayload = {
  data?: { alerts?: unknown }
  alerts?: unknown
}

/**
 * Whether the signed-in viewer still has saved (legacy) trader-alert
 * configurations. Used to decide if the paused alerts surface deserves a
 * navigation slot; the list itself is rendered by TraderAlertsManager.
 * Reads only — a failed read keeps the answer `false` (Settings still lists them).
 */
export function useHasSavedTraderAlerts(enabled: boolean): boolean {
  const auth = useAuthSession()
  const viewer = captureSettingsViewer(auth)
  const scopeKey = viewer ? `${viewer.viewerKey}\u0000${viewer.sessionGeneration}` : null
  const [foundFor, setFoundFor] = useState<string | null>(null)

  useEffect(() => {
    if (!enabled || !viewer || !scopeKey) return
    const controller = new AbortController()
    let cancelled = false
    void (async () => {
      try {
        const result = await authedFetch<TraderAlertsPayload>(
          '/api/trader-alerts',
          'GET',
          viewer.accessToken,
          undefined,
          15_000,
          {
            expectedUserId: viewer.userId,
            expectedSessionGeneration: viewer.sessionGeneration,
            signal: controller.signal,
          }
        )
        if (cancelled || result.stale || !result.ok) return
        const alerts = result.data?.data?.alerts ?? result.data?.alerts
        // A successful read is authoritative both ways: an empty list clears a
        // previous `true` (e.g. the viewer just removed their last alert).
        setFoundFor(Array.isArray(alerts) && alerts.length > 0 ? scopeKey : null)
      } catch (error) {
        if (!cancelled) logger.warn('Failed to check saved trader alerts:', error)
      }
    })()
    return () => {
      cancelled = true
      controller.abort()
    }
    // Access-token rotation does not change the viewer-owned resource identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, scopeKey])

  return scopeKey !== null && foundFor === scopeKey
}
