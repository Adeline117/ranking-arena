'use client'

import { useCallback, useEffect, useState } from 'react'
import Image from 'next/image'
import { tokens } from '@/lib/design-tokens'
import Card from '@/app/components/ui/Card'
import { Box, Text, Button } from '@/app/components/base'
import { authedFetch } from '@/lib/api/client'

export type PendingJoinRequest = {
  id: string
  user_id: string
  answer_text: string | null
  created_at: string
  applicant: { handle: string | null; avatar_url: string | null } | null
}

interface JoinRequestsPanelProps {
  groupId: string
  /** Owners and admins only; the panel renders nothing for anyone else. */
  canManage: boolean
  accessToken: string | null
  userId: string | null
  language: string
  showToast: (message: string, type: 'success' | 'error' | 'warning' | 'info') => void
  t: (key: string) => string
}

function readRequests(payload: unknown): PendingJoinRequest[] | null {
  if (!payload || typeof payload !== 'object') return null
  const list = (payload as { requests?: unknown }).requests
  if (!Array.isArray(list)) return null
  return list.filter(
    (row): row is PendingJoinRequest =>
      !!row &&
      typeof row === 'object' &&
      typeof (row as PendingJoinRequest).id === 'string' &&
      typeof (row as PendingJoinRequest).user_id === 'string'
  )
}

function errorMessage(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const message = (payload as { error?: unknown }).error
  return typeof message === 'string' ? message : null
}

/**
 * Pending join requests for a group that requires approval. The list and the
 * review endpoints already existed; this is the screen that calls them.
 */
export default function JoinRequestsPanel({
  groupId,
  canManage,
  accessToken,
  userId,
  language,
  showToast,
  t,
}: JoinRequestsPanelProps) {
  const [requests, setRequests] = useState<PendingJoinRequest[]>([])
  const [loadFailed, setLoadFailed] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    if (!canManage || !accessToken || !userId || !groupId) {
      setRequests([])
      setLoadFailed(false)
      return
    }
    let alive = true
    void authedFetch<unknown>(
      `/api/groups/${groupId}/join-requests?status=pending`,
      'GET',
      accessToken,
      undefined,
      15_000,
      { expectedUserId: userId }
    )
      .then((result) => {
        if (!alive || result.stale) return
        const loaded = result.ok ? readRequests(result.data) : null
        if (loaded) {
          setRequests(loaded)
          setLoadFailed(false)
        } else {
          setLoadFailed(true)
        }
      })
      .catch(() => {
        if (alive) setLoadFailed(true)
      })
    return () => {
      alive = false
    }
  }, [accessToken, canManage, groupId, reloadKey, userId])

  const review = useCallback(
    async (request: PendingJoinRequest, decision: 'approve' | 'reject') => {
      if (!accessToken || !userId || busyId) return
      setBusyId(request.id)
      try {
        const result = await authedFetch<unknown>(
          `/api/groups/${groupId}/join-requests/${request.id}/review`,
          'POST',
          accessToken,
          { decision },
          15_000,
          { expectedUserId: userId }
        )
        if (result.stale) return
        if (result.ok) {
          // Approval does not add the member: it lets the applicant join on
          // their next visit (they are notified), so the member list is not
          // touched here.
          setRequests((previous) => previous.filter((row) => row.id !== request.id))
          // The list is capped per page; when this batch is used up, ask for
          // the next one instead of assuming nothing is left.
          if (requests.length === 1) setReloadKey((key) => key + 1)
          showToast(
            t(decision === 'approve' ? 'joinRequestApproved' : 'joinRequestRejected'),
            'success'
          )
          return
        }
        showToast(errorMessage(result.data) || t('operationFailed'), 'error')
        // Someone else may have decided it already; show the current list.
        if (result.status === 404 || result.status === 409) setReloadKey((key) => key + 1)
      } catch {
        showToast(t('networkErrorRetry'), 'error')
      } finally {
        setBusyId(null)
      }
    },
    [accessToken, busyId, groupId, requests.length, showToast, t, userId]
  )

  if (!canManage) return null
  if (loadFailed) {
    return (
      <Card title={t('joinRequestsPending')}>
        <Box style={{ display: 'flex', alignItems: 'center', gap: tokens.spacing[3] }}>
          <Text size="sm" color="tertiary">
            {t('loadFailed')}
          </Text>
          <Button variant="secondary" size="sm" onClick={() => setReloadKey((key) => key + 1)}>
            {t('retry')}
          </Button>
        </Box>
      </Card>
    )
  }
  if (requests.length === 0) return null

  return (
    <Card title={`${t('joinRequestsPending')} (${requests.length})`}>
      <Box style={{ display: 'flex', flexDirection: 'column', gap: tokens.spacing[3] }}>
        {requests.map((request) => {
          const handle = request.applicant?.handle
          const avatarUrl = request.applicant?.avatar_url
          const busy = busyId === request.id
          return (
            <Box
              key={request.id}
              data-testid="join-request"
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
                {avatarUrl ? (
                  <Image
                    src={avatarUrl}
                    alt={handle || t('avatar')}
                    fill
                    sizes="36px"
                    style={{ objectFit: 'cover' }}
                  />
                ) : (
                  <Text size="sm" color="tertiary">
                    {(handle || '?').charAt(0).toUpperCase()}
                  </Text>
                )}
              </Box>
              <Box style={{ flex: 1, minWidth: 0 }}>
                <Text weight="bold">{handle ? `@${handle}` : t('unknownUser')}</Text>
                <Text size="xs" color="tertiary">
                  {new Date(request.created_at).toLocaleString(language)}
                </Text>
                {request.answer_text ? (
                  <Text
                    size="sm"
                    style={{ marginTop: 4, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
                  >
                    {request.answer_text}
                  </Text>
                ) : null}
              </Box>
              <Box style={{ display: 'flex', gap: tokens.spacing[2], flexShrink: 0 }}>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={busyId !== null}
                  onClick={() => void review(request, 'approve')}
                >
                  {busy ? '…' : t('approve')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busyId !== null}
                  onClick={() => void review(request, 'reject')}
                >
                  {t('reject')}
                </Button>
              </Box>
            </Box>
          )
        })}
      </Box>
    </Card>
  )
}
