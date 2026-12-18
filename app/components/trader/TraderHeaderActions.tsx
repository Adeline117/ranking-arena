'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Box } from '../base'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { useComparisonStore } from '@/lib/stores/comparisonStore'
import TraderFollowButton from '../ui/TraderFollowButton'
import UserFollowButton from '../ui/UserFollowButton'
import MessageButton from '../ui/MessageButton'
import WatchlistToggleButton from './WatchlistToggleButton'
import AlertBellButton from './AlertBellButton'
import TraderShareActions from './TraderShareActions'
import { ActionButton } from './TraderHeaderHelpers'
import { formatDisplayName } from '@/app/components/ranking/utils'
import { trackEvent } from '@/lib/analytics/track'
import type { CompareAccountRef } from '@/lib/compare/identity'
import { useToast } from '@/app/components/ui/Toast'
import { TRADER_ALERTS_PUBLISHED } from '@/lib/alerts/trader-alert-publication'
import { traderProfilePath } from '@/lib/seo/trader-url'
import { features } from '@/lib/features'

interface TraderHeaderActionsProps {
  traderId: string
  /** Canonical user_profiles.id for a claimed/registered trader. */
  registeredUserId?: string
  handle: string
  /** Canonical route identity; display handles may be ambiguous. */
  routeKey?: string
  source?: string
  displayName?: string
  effectiveAvatarUrl?: string
  isOwnProfile: boolean
  isRegistered?: boolean
  userId: string | null
  rank?: number | null
  roi90d?: number
  /** Board window of the headline rank/ROI; the share card defaults to 90D. */
  headlineWindow?: string
  arenaScore?: number | null
  /** Called whenever the followers count changes (for the parent's animation) */
  onFollowChange?: (delta: 1 | -1) => void
}

/** Reactive Compare toggle button (P0-4) */
function CompareToggle({
  traderId,
  handle,
  source,
  avatarUrl,
}: {
  traderId: string
  handle: string
  source: string
  avatarUrl?: string
}) {
  const compareAccount: CompareAccountRef = { id: traderId, source }
  const isSelected = useComparisonStore((s) => s.isSelected(compareAccount))
  const addTrader = useComparisonStore((s) => s.addTrader)
  const removeTrader = useComparisonStore((s) => s.removeTrader)
  const canAddMore = useComparisonStore((s) => s.canAddMore())
  const { t } = useLanguage()
  const { showToast } = useToast()

  const handleToggle = () => {
    if (isSelected) {
      removeTrader(compareAccount)
      trackEvent('compare_trader', { traderId, source, selected: false })
    } else {
      const added = addTrader({ id: traderId, handle, source, avatarUrl })
      if (!added) {
        showToast(t('compareListFull'), 'warning')
        return
      }
      trackEvent('compare_trader', { traderId, source, selected: true })
    }
  }

  const label = isSelected ? t('comparing') : t('compare')
  const titleText = isSelected
    ? t('removeFromCompare')
    : !canAddMore
      ? t('compareListFull')
      : t('addToCompare')

  return (
    <ActionButton
      onClick={handleToggle}
      variant={isSelected ? 'accent' : 'ghost'}
      ariaLabel={label}
      icon={
        isSelected ? (
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points="20 6 9 17 4 12" />
          </svg>
        ) : (
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
          </svg>
        )
      }
    >
      <span title={titleText} style={{ opacity: !isSelected && !canAddMore ? 0.5 : 1 }}>
        {label}
      </span>
    </ActionButton>
  )
}

/**
 * Right-side action cluster for the trader header:
 * Edit (own profile) | Follow | Watchlist | Compare | Share rank card | Share dropdown
 *
 * Pulled out of TraderHeader.tsx 2026-04-09 to keep that file under
 * 500 lines and make the actions independently testable.
 */
export function TraderHeaderActions({
  traderId,
  registeredUserId,
  handle,
  routeKey,
  source,
  displayName,
  effectiveAvatarUrl,
  isOwnProfile,
  isRegistered,
  userId,
  rank,
  roi90d,
  headlineWindow,
  arenaScore,
  onFollowChange,
}: TraderHeaderActionsProps) {
  const router = useRouter()
  const { t } = useLanguage()
  const [moreOpen, setMoreOpen] = useState(false)
  const actionsRef = useRef<HTMLDivElement>(null)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const secondaryActionsId = useId()
  const loginReturnPath = traderProfilePath(routeKey || handle, source)
  // Following or messaging the claiming *user* is social. With the flag off a
  // claimed trader keeps the ordinary trader-follow button instead.
  const socialRegistered = features.social && isRegistered

  useEffect(() => {
    if (!moreOpen) return
    const close = (event: MouseEvent) => {
      if (!actionsRef.current?.contains(event.target as Node)) setMoreOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMoreOpen(false)
        moreButtonRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [moreOpen])

  const resolvedDisplayName = displayName || formatDisplayName(handle, source, traderId)

  return (
    <Box
      ref={actionsRef}
      className="profile-header-actions action-buttons"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        flexShrink: 0,
        position: 'relative',
        zIndex: 1,
      }}
    >
      {isOwnProfile && (
        <ActionButton
          onClick={() => router.push('/settings')}
          variant="accent"
          icon={
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
            </svg>
          }
        >
          {t('editProfile')}
        </ActionButton>
      )}

      {/* Follow — rendered for anonymous users too. The button carries the
          exact trader route and intended action through full-page login. A
          registered profile must also carry its canonical user UUID; never
          fall back to the exchange account ID for user follow. */}
      {!isOwnProfile &&
        (socialRegistered ? (
          registeredUserId ? (
            <UserFollowButton
              targetUserId={registeredUserId}
              currentUserId={userId}
              size="sm"
              loginReturnPath={loginReturnPath}
            />
          ) : null
        ) : (
          <TraderFollowButton
            traderId={traderId}
            source={source}
            userId={userId}
            loginReturnPath={loginReturnPath}
            onFollowChange={(isFollowing) => {
              onFollowChange?.(isFollowing ? 1 : -1)
            }}
          />
        ))}

      {/* Watchlist star */}
      {source && (
        <WatchlistToggleButton
          source={source}
          sourceTraderID={traderId}
          handle={handle}
          loginReturnPath={loginReturnPath}
        />
      )}

      <button
        ref={moreButtonRef}
        type="button"
        className="trader-actions-more"
        aria-label={t('more')}
        aria-expanded={moreOpen}
        aria-controls={secondaryActionsId}
        onClick={() => setMoreOpen((open) => !open)}
      >
        <span aria-hidden="true">•••</span>
        <span>{t('more')}</span>
      </button>

      <div
        id={secondaryActionsId}
        className="trader-secondary-actions"
        data-open={moreOpen ? 'true' : 'false'}
      >
        {/* Message stays directly visible on desktop. On narrow screens the
            existing responsive secondary group moves it behind More, keeping
            one mounted instance so a login intent can only be consumed once. */}
        {!isOwnProfile && socialRegistered && registeredUserId && (
          <MessageButton
            targetUserId={registeredUserId}
            currentUserId={userId}
            size="sm"
            loginReturnPath={loginReturnPath}
          />
        )}

        {/* Trader alerts are not published during V1, so do not expose a setup
            affordance from the profile. Legacy cleanup remains in Settings. */}
        {TRADER_ALERTS_PUBLISHED && !isOwnProfile && source && (
          <AlertBellButton traderId={traderId} traderHandle={handle || traderId} source={source} />
        )}

        {/* Compare toggle (P0-4) */}
        {!isOwnProfile && source && (
          <CompareToggle
            traderId={traderId}
            handle={handle}
            source={source}
            avatarUrl={effectiveAvatarUrl}
          />
        )}

        {/* Prominent quiz-grade share: OG rank-card preview + one-tap
            X / Telegram / WhatsApp / native-share + download card. V1 keeps
            referral codes out of shared links while the program is held. */}
        <TraderShareActions
          handle={handle}
          routeKey={routeKey}
          displayName={resolvedDisplayName}
          platform={source}
          rank={rank}
          roi={roi90d}
          window={headlineWindow}
          arenaScore={arenaScore}
        />
      </div>
    </Box>
  )
}
