'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Image from 'next/image'
import { tokens } from '@/lib/design-tokens'
import Card from '@/app/components/ui/Card'
import { Box, Text, Button } from '@/app/components/base'
import { authedFetch } from '@/lib/api/client'
import { logger } from '@/lib/logger'

export type BannedMember = {
  user_id: string
  handle: string | null
  avatar_url: string | null
  reason: string | null
  created_at: string | null
}

interface BannedMembersPanelProps {
  groupId: string
  /** Owners and admins only; the panel renders nothing for anyone else. */
  canManage: boolean
  accessToken: string | null
  userId: string | null
  language: string
  /** Bump to reload the list, e.g. after a member was banned from the member list. */
  reloadKey?: number
  showToast: (message: string, type: 'success' | 'error' | 'warning' | 'info') => void
  t: (key: string) => string
}

function readBans(payload: unknown): BannedMember[] | null {
  if (!payload || typeof payload !== 'object') return null
  const list = (payload as { bans?: unknown }).bans
  if (!Array.isArray(list)) return null
  return list.filter(
    (row): row is BannedMember =>
      !!row && typeof row === 'object' && typeof (row as BannedMember).user_id === 'string'
  )
}

function errorMessage(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const message = (payload as { error?: unknown }).error
  return typeof message === 'string' ? message : null
}

/**
 * Who is banned from the group, with the way to undo it. Renders nothing when
 * nobody is banned or the list cannot be loaded.
 */
export default function BannedMembersPanel({
  groupId,
  canManage,
  accessToken,
  userId,
  language,
  reloadKey = 0,
  showToast,
  t,
}: BannedMembersPanelProps) {
  const [bans, setBans] = useState<BannedMember[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)
  // A list read and an unban can overlap: banning someone from the member list
  // bumps `reloadKey` and starts a GET while the Unban buttons stay enabled. If
  // that GET read the table before the DELETE removed a row but answers after
  // it, applying its result would bring the removed row back. So every
  // successful unban bumps this generation, and a GET whose generation is no
  // longer current is dropped (success or failure) and replaced by a fresh read
  // via `refetchTick`. The fresh read starts after the DELETE finished, so it
  // cannot contain the removed row, and it still picks up whatever the dropped
  // read was started for.
  const unbanGeneration = useRef(0)
  const [refetchTick, setRefetchTick] = useState(0)

  useEffect(() => {
    if (!canManage || !accessToken || !userId || !groupId) {
      setBans([])
      return
    }
    let alive = true
    const generation = unbanGeneration.current
    const overtakenByUnban = () => {
      if (generation === unbanGeneration.current) return false
      setRefetchTick((tick) => tick + 1)
      return true
    }
    void authedFetch<unknown>(
      `/api/groups/${groupId}/bans`,
      'GET',
      accessToken,
      undefined,
      15_000,
      { expectedUserId: userId }
    )
      .then((result) => {
        if (!alive || result.stale || overtakenByUnban()) return
        const loaded = result.ok ? readBans(result.data) : null
        if (loaded) {
          setBans(loaded)
          return
        }
        logger.error('Failed to load group bans', { groupId, status: result.status })
        setBans([])
      })
      .catch((error: unknown) => {
        if (!alive || overtakenByUnban()) return
        logger.error('Failed to load group bans', error)
        setBans([])
      })
    return () => {
      alive = false
    }
  }, [accessToken, canManage, groupId, refetchTick, reloadKey, userId])

  const unban = useCallback(
    async (target: BannedMember) => {
      if (!accessToken || !userId || busyId) return
      setBusyId(target.user_id)
      try {
        const result = await authedFetch<unknown>(
          `/api/groups/${groupId}/members/${target.user_id}/ban`,
          'DELETE',
          accessToken,
          undefined,
          15_000,
          { expectedUserId: userId }
        )
        if (result.stale) return
        if (result.ok) {
          unbanGeneration.current += 1
          setBans((previous) => previous.filter((row) => row.user_id !== target.user_id))
          showToast(t('memberUnbanned'), 'success')
          return
        }
        showToast(errorMessage(result.data) || t('operationFailed'), 'error')
      } catch {
        showToast(t('networkErrorRetry'), 'error')
      } finally {
        setBusyId(null)
      }
    },
    [accessToken, busyId, groupId, showToast, t, userId]
  )

  if (!canManage || bans.length === 0) return null

  return (
    <Card title={`${t('bannedMembers')} (${bans.length})`}>
      <Box style={{ display: 'flex', flexDirection: 'column', gap: tokens.spacing[3] }}>
        {bans.map((ban) => {
          const busy = busyId === ban.user_id
          return (
            <Box
              key={ban.user_id}
              data-testid="banned-member"
              style={{ display: 'flex', alignItems: 'flex-start', gap: tokens.spacing[3] }}
            >
              <Box
                style={{
                  position: 'relative',
                  width: 36,
                  height: 36,
                  flexShrink: 0,
                  borderRadius: tokens.radius.full,
                  overflow: 'hidden',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: tokens.colors.bg.tertiary,
                }}
              >
                {ban.avatar_url ? (
                  <Image
                    src={ban.avatar_url}
                    alt={ban.handle || t('avatar')}
                    fill
                    sizes="36px"
                    style={{ objectFit: 'cover' }}
                  />
                ) : (
                  <Text size="sm" color="tertiary">
                    {(ban.handle || '?').charAt(0).toUpperCase()}
                  </Text>
                )}
              </Box>
              <Box style={{ flex: 1, minWidth: 0 }}>
                <Text weight="bold">{ban.handle ? `@${ban.handle}` : t('unknownUser')}</Text>
                {ban.created_at ? (
                  <Text size="xs" color="tertiary">
                    {new Date(ban.created_at).toLocaleString(language)}
                  </Text>
                ) : null}
                {ban.reason ? (
                  <Text
                    size="sm"
                    style={{ marginTop: 4, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
                  >
                    {t('banReasonLabel')}: {ban.reason}
                  </Text>
                ) : null}
              </Box>
              <Button
                variant="secondary"
                size="sm"
                disabled={busyId !== null}
                onClick={() => void unban(ban)}
                style={{ flexShrink: 0 }}
              >
                {busy ? '…' : t('unban')}
              </Button>
            </Box>
          )
        })}
      </Box>
    </Card>
  )
}
