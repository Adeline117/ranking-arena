'use client'

import React, { Suspense, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { tokens, alpha, alpha as colorAlpha } from '@/lib/design-tokens'
// MobileBottomNav is rendered in root layout.tsx — do not duplicate here
import { Box, Text, Button } from '@/app/components/base'
import dynamic from 'next/dynamic'
const ExchangeConnectionManager = dynamic(
  () => import('@/app/components/exchange/ExchangeConnection'),
  { ssr: false }
)
import { useToast } from '@/app/components/ui/Toast'
import { useDialog } from '@/app/components/ui/Dialog'
const WalletSection = dynamic(
  () =>
    import('@/app/components/web3/wallet-components').then((m) => ({ default: m.WalletSection })),
  { ssr: false }
)
const LazyWeb3Boundary = dynamic(
  () =>
    import('@/app/components/web3/wallet-components').then((m) => ({ default: m.Web3Boundary })),
  { ssr: false }
)
const ImageCropper = dynamic(
  () => import('@/app/components/ui/ImageCropper').then((m) => ({ default: m.ImageCropper })),
  { ssr: false }
)
const MobileProfileMenu = dynamic(() => import('@/app/components/profile/MobileProfileMenu'), {
  ssr: false,
})
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import ErrorBoundary from '@/app/components/utils/ErrorBoundary'
import Breadcrumb from '@/app/components/ui/Breadcrumb'
import PageHeader from '@/app/components/ui/PageHeader'
import { useActiveSection } from './hooks/useActiveSection'
import { useSettingsHandlers } from './hooks/useSettingsHandlers'

import {
  SECTION_IDS,
  SECTION_ICONS,
  SECTION_KEYS,
  SectionCard,
  SECTION_SCROLL_MARGIN,
  ProfileSection,
  SecuritySection,
  NotificationsSection,
  PrivacySection,
  AccountSection,
  SubscriptionSection,
  DeleteAccountModal,
  TraderLinksSection,
  ExchangeBindingBanner,
} from './components'
import { ApiKeysSection } from './components/ApiKeysSection'
import TraderAlertsManager from '@/app/components/alerts/TraderAlertsManager'
import { logger } from '@/lib/logger'
import { features } from '@/lib/features'
import { useAuthSession } from '@/lib/hooks/useAuthSession'
import { captureSettingsViewer, isSettingsViewerCurrent } from './hooks/settings-viewer-scope'
import { useBottomOverlayReservation } from '@/lib/hooks/useBottomOverlayReservation'

// Sections whose state and handlers are bound to the loaded profile row.
// (The profile card itself stays, showing the inline error and retry.)
const PROFILE_BACKED_SECTION_IDS: ReadonlySet<string> = new Set([
  'security',
  'notifications',
  'privacy',
])

export function SettingsContent() {
  const router = useRouter()
  const { showToast } = useToast()
  const { showConfirm } = useDialog()
  const { t } = useLanguage()
  const { activeSection, scrollToSection } = useActiveSection()
  const auth = useAuthSession()
  const authRef = useRef(auth)
  const saveBarRef = useRef<HTMLDivElement>(null)
  authRef.current = auth

  // Lazy-load flags
  const [sessionsLoaded, setSessionsLoaded] = useState(false)
  const [passkeysLoaded, setPasskeysLoaded] = useState(false)
  const [blockedUsersLoaded, setBlockedUsersLoaded] = useState(false)

  const h = useSettingsHandlers({ auth, showToast, showConfirm, t })
  const hasUnsavedChanges = h.hasUnsavedChanges()
  useBottomOverlayReservation(saveBarRef, hasUnsavedChanges)
  const {
    loadBlockedUsers,
    loadPasskeys,
    loadSessions,
    loadingBlockedUsers,
    loadingPasskeys,
    loadingSessions,
    userId,
  } = h

  // ===== Init auth =====
  useEffect(() => {
    if (auth.authChecked && !auth.loading && !auth.userId) {
      router.push('/login?redirect=/settings')
    }
  }, [auth.authChecked, auth.loading, auth.sessionGeneration, auth.userId, router])

  // Viewer-owned lazy flags must never survive an account switch.
  useEffect(() => {
    setSessionsLoaded(false)
    setPasskeysLoaded(false)
    setBlockedUsersLoaded(false)
  }, [auth.sessionGeneration])

  // ===== Lazy-load sessions and blocked users =====
  useEffect(() => {
    if (activeSection === 'security' && !sessionsLoaded && !loadingSessions) {
      setSessionsLoaded(true)
      loadSessions()
    }
    if (activeSection === 'security' && !passkeysLoaded && !loadingPasskeys) {
      setPasskeysLoaded(true)
      loadPasskeys()
    }
    if (activeSection === 'privacy' && userId && !blockedUsersLoaded && !loadingBlockedUsers) {
      setBlockedUsersLoaded(true)
      loadBlockedUsers()
    }
  }, [
    activeSection,
    sessionsLoaded,
    passkeysLoaded,
    blockedUsersLoaded,
    userId,
    loadingSessions,
    loadingPasskeys,
    loadingBlockedUsers,
    loadSessions,
    loadPasskeys,
    loadBlockedUsers,
  ])

  // ===== Render: auth required / loading states =====
  if (!h.loading && !h.userId) {
    return (
      <Box
        style={{
          minHeight: '100vh',
          background: tokens.colors.bg.primary,
          color: tokens.colors.text.primary,
        }}
      >
        <Box
          style={{
            maxWidth: 400,
            margin: '0 auto',
            padding: tokens.spacing[8],
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: tokens.spacing[4],
          }}
        >
          <Box
            style={{
              width: 64,
              height: 64,
              borderRadius: tokens.radius.full,
              background: `${alpha(tokens.colors.accent.primary, 8)}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: tokens.spacing[2],
            }}
          >
            <svg
              width="32"
              height="32"
              viewBox="0 0 24 24"
              fill="none"
              stroke={tokens.colors.accent.primary}
              strokeWidth="2"
            >
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
          </Box>
          <Text size="xl" weight="bold">
            {t('loginRequired')}
          </Text>
          <Text size="sm" color="secondary" style={{ lineHeight: 1.6 }}>
            {t('loginRequiredDesc')}
          </Text>
          <Button
            variant="primary"
            onClick={() => router.push('/login?redirect=/settings')}
            style={{ marginTop: tokens.spacing[2] }}
          >
            {t('goToLogin')}
          </Button>
        </Box>
      </Box>
    )
  }

  if (h.loading) {
    return (
      <Box
        style={{
          minHeight: '100vh',
          background: tokens.colors.bg.primary,
          color: tokens.colors.text.primary,
        }}
      >
        <Box
          style={{
            maxWidth: 800,
            margin: '0 auto',
            padding: tokens.spacing[6],
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: tokens.spacing[3],
          }}
        >
          <Box
            style={{
              width: 32,
              height: 32,
              border: `3px solid ${tokens.colors.border.primary}`,
              borderTopColor: tokens.colors.accent.primary,
              borderRadius: '50%',
              animation: 'spin 1s linear infinite',
            }}
          />
          <Text size="lg" color="secondary">
            {t('loading')}
          </Text>
          <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
        </Box>
      </Box>
    )
  }

  // A failed profile load degrades only the sections that are backed by the
  // profile row (their handlers refuse to act without a loaded profile, so
  // rendering them would show writable defaults and dead buttons). Wallet,
  // linked accounts, exchanges, API keys, alerts, membership, export and
  // logout do not depend on it and stay usable.
  const profileLoadFailed = h.profileLoadFailed
  const visibleSectionIds = profileLoadFailed
    ? SECTION_IDS.filter((sectionId) => !PROFILE_BACKED_SECTION_IDS.has(sectionId))
    : SECTION_IDS

  return (
    <Box
      style={{
        minHeight: '100vh',
        background: tokens.colors.bg.primary,
        color: tokens.colors.text.primary,
      }}
    >
      {/* Mobile profile quick-nav — shown above settings on small screens */}
      <Box
        className="settings-mobile-profile-menu"
        style={{ display: 'none', maxWidth: 900, margin: '0 auto' }}
      >
        <MobileProfileMenu />
      </Box>

      <Box
        style={{
          maxWidth: 900,
          margin: '0 auto',
          paddingLeft: tokens.spacing[6],
          paddingRight: tokens.spacing[6],
        }}
      >
        <Breadcrumb items={[{ label: t('settings') }]} />
      </Box>
      <Box
        style={{
          maxWidth: 900,
          margin: '0 auto',
          padding: tokens.spacing[6],
          paddingTop: 0,
          paddingBottom: 100,
          display: 'flex',
          gap: tokens.spacing[8],
        }}
      >
        {/* Sidebar Navigation - Desktop only */}
        <Box
          className="settings-sidebar"
          style={{
            width: 180,
            flexShrink: 0,
            position: 'sticky',
            top: 80,
            alignSelf: 'flex-start',
            display: 'flex',
            flexDirection: 'column',
            gap: tokens.spacing[1],
          }}
        >
          {visibleSectionIds.map((sectionId) => (
            <button
              key={sectionId}
              onClick={() => scrollToSection(sectionId)}
              aria-current={activeSection === sectionId ? 'true' : undefined}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: tokens.spacing[2],
                padding: `${tokens.spacing[2]} ${tokens.spacing[3]}`,
                minHeight: 44,
                borderRadius: tokens.radius.md,
                border: 'none',
                background: activeSection === sectionId ? tokens.colors.bg.tertiary : 'transparent',
                color:
                  activeSection === sectionId
                    ? tokens.colors.text.primary
                    : tokens.colors.text.secondary,
                fontWeight:
                  activeSection === sectionId
                    ? tokens.typography.fontWeight.bold
                    : tokens.typography.fontWeight.normal,
                fontSize: tokens.typography.fontSize.sm,
                cursor: 'pointer',
                textAlign: 'left',
                transition: 'all 0.15s ease',
                width: '100%',
              }}
            >
              <span
                aria-hidden="true"
                style={{ fontSize: '14px', display: 'flex', alignItems: 'center' }}
              >
                {SECTION_ICONS[sectionId]}
              </span>
              {t(SECTION_KEYS[sectionId] as keyof typeof import('@/lib/i18n').translations.zh)}
            </button>
          ))}
        </Box>

        {/* Main Content */}
        <Box style={{ flex: 1, minWidth: 0 }}>
          <PageHeader title={t('settingsTitle')} compact />

          {/* Mobile Section Navigation */}
          <Box
            className="settings-mobile-nav"
            style={{
              display: 'none',
              gap: tokens.spacing[2],
              marginBottom: tokens.spacing[5],
              overflowX: 'auto',
              paddingBottom: tokens.spacing[2],
              msOverflowStyle: 'none',
              scrollbarWidth: 'none',
            }}
          >
            {visibleSectionIds.map((sectionId) => (
              <button
                key={sectionId}
                onClick={() => scrollToSection(sectionId)}
                aria-current={activeSection === sectionId ? 'true' : undefined}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: tokens.spacing[1],
                  padding: `${tokens.spacing[2]} ${tokens.spacing[3]}`,
                  minHeight: 44,
                  borderRadius: tokens.radius.full,
                  border: `1px solid ${activeSection === sectionId ? colorAlpha(tokens.colors.accent.primary, 38) : tokens.colors.border.primary}`,
                  background:
                    activeSection === sectionId
                      ? `${alpha(tokens.colors.accent.primary, 8)}`
                      : tokens.colors.bg.secondary,
                  color:
                    activeSection === sectionId
                      ? tokens.colors.accent.primary
                      : tokens.colors.text.secondary,
                  fontSize: tokens.typography.fontSize.xs,
                  fontWeight:
                    activeSection === sectionId
                      ? tokens.typography.fontWeight.bold
                      : tokens.typography.fontWeight.normal,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                  transition: 'all 0.15s ease',
                }}
              >
                <span
                  aria-hidden="true"
                  style={{ fontSize: '12px', display: 'flex', alignItems: 'center' }}
                >
                  {SECTION_ICONS[sectionId]}
                </span>
                {t(SECTION_KEYS[sectionId] as keyof typeof import('@/lib/i18n').translations.zh)}
              </button>
            ))}
          </Box>

          {/* Exchange Binding Banner - only for users without bound exchanges */}
          <ExchangeBindingBanner userId={h.userId} />

          {profileLoadFailed ? (
            <SectionCard id="profile" title={t('profileSection')}>
              <Box
                role="alert"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  gap: tokens.spacing[3],
                }}
              >
                <Text size="sm" color="secondary" style={{ lineHeight: 1.6 }}>
                  {t('settingsProfileLoadFailed')}
                </Text>
                <Button variant="secondary" size="sm" onClick={() => void h.loadProfile()}>
                  {t('retry')}
                </Button>
              </Box>
            </SectionCard>
          ) : (
            <ProfileSection
              userId={h.userId}
              email={h.email}
              handle={h.handle}
              setHandle={h.setHandle}
              bio={h.bio}
              setBio={h.setBio}
              previewUrl={h.previewUrl}
              coverPreviewUrl={h.coverPreviewUrl}
              coverUrl={h.coverUrl}
              initialHandle={h.initialValuesRef.current?.handle || null}
              handleAvailable={h.handleAvailable}
              checkingHandle={h.checkingHandle}
              touchedHandle={h.touchedFields.handle}
              markTouched={() => h.markTouched('handle')}
              onAvatarChange={h.handleAvatarChange}
              onCoverChange={h.handleCoverChange}
              onRemoveCover={h.handleRemoveCover}
            />
          )}

          {!profileLoadFailed && (
            <SecuritySection
              email={h.email}
              newEmail={h.newEmail}
              setNewEmail={h.setNewEmail}
              savingEmail={h.savingEmail}
              onChangeEmail={h.handleChangeEmail}
              currentPassword={h.currentPassword}
              setCurrentPassword={h.setCurrentPassword}
              newPassword={h.newPassword}
              setNewPassword={h.setNewPassword}
              confirmNewPassword={h.confirmNewPassword}
              setConfirmNewPassword={h.setConfirmNewPassword}
              savingPassword={h.savingPassword}
              onChangePassword={h.handleChangePassword}
              passwordResetMode={h.passwordResetMode}
              setPasswordResetMode={h.setPasswordResetMode}
              resetCodeSent={h.resetCodeSent}
              sendingResetCode={h.sendingResetCode}
              resetCountdown={h.resetCountdown}
              onSendResetCode={h.handleSendResetCode}
              twoFAEnabled={h.twoFAEnabled}
              twoFASetupData={h.twoFASetupData}
              twoFACode={h.twoFACode}
              setTwoFACode={h.setTwoFACode}
              backupCodes={h.backupCodes}
              twoFALoading={h.twoFALoading}
              showDisable2FA={h.showDisable2FA}
              setShowDisable2FA={h.setShowDisable2FA}
              disablePassword={h.disablePassword}
              setDisablePassword={h.setDisablePassword}
              onSetup2FA={h.handleSetup2FA}
              onVerify2FA={h.handleVerify2FA}
              onDisable2FA={h.handleDisable2FA}
              passkeys={h.passkeys}
              loadingPasskeys={h.loadingPasskeys}
              passkeyBusy={h.passkeyBusy}
              newPasskeyName={h.newPasskeyName}
              setNewPasskeyName={h.setNewPasskeyName}
              onAddPasskey={h.handleAddPasskey}
              onRemovePasskey={h.handleRemovePasskey}
              sessions={h.sessions}
              loadingSessions={h.loadingSessions}
              onRevokeSession={h.handleRevokeSession}
              onRevokeAllSessions={h.handleRevokeAllSessions}
              touchedFields={{
                newPassword: h.touchedFields.newPassword,
                confirmPassword: h.touchedFields.confirmPassword,
                newEmail: h.touchedFields.newEmail,
              }}
              markTouched={h.markTouched}
            />
          )}

          {/* Wallet Section */}
          <SectionCard id="wallet" title={t('walletSection')} description={t('walletDescription')}>
            <LazyWeb3Boundary>
              <WalletSection
                onToast={(msg, type) => showToast(msg, type)}
                onConfirm={(title, msg) => showConfirm(title, msg)}
              />
            </LazyWeb3Boundary>
          </SectionCard>

          {/* Claimed trader accounts (public leaderboard profiles) */}
          {features.claim && (
            <SectionCard
              id="linked-accounts"
              title={t('linkedAccounts')}
              description={t('myTraderAccountsDesc')}
            >
              <Link
                href="/settings/linked-accounts"
                style={{
                  color: tokens.colors.accent.primary,
                  fontWeight: 600,
                  fontSize: tokens.typography.fontSize.sm,
                }}
              >
                {t('manageLinkedAccounts')}
              </Link>
            </SectionCard>
          )}

          {/* Exchange Connections */}
          <Box
            id="exchanges"
            style={{
              scrollMarginTop: SECTION_SCROLL_MARGIN,
              marginBottom: tokens.spacing[6],
              padding: tokens.spacing[6],
              borderRadius: tokens.radius['2xl'],
              background: tokens.colors.bg.secondary,
              border: `1px solid ${tokens.colors.border.primary}`,
              boxShadow: tokens.shadow.sm,
            }}
          >
            {h.userId && <ExchangeConnectionManager userId={h.userId} />}
          </Box>

          {/* Trader Links */}
          {features.claim && (
            <SectionCard
              id="trader-links"
              title={t('myTraderAccounts')}
              description={t('myTraderAccountsDesc')}
            >
              {h.userId && <TraderLinksSection userId={h.userId} />}
            </SectionCard>
          )}

          {/* API Keys */}
          <ApiKeysSection />

          {/* Trader Alerts */}
          <SectionCard
            id="alerts"
            title={t('traderAlertsTitle')}
            description={t('traderAlertsDesc2')}
          >
            <Box style={{ display: 'flex', flexDirection: 'column', gap: tokens.spacing[3] }}>
              <Text size="sm" color="secondary">
                {t('traderAlertsConfigureOnProfile')}
              </Text>
              <TraderAlertsManager />
            </Box>
          </SectionCard>

          {!profileLoadFailed && (
            <NotificationsSection
              notifyFollow={h.notifyFollow}
              setNotifyFollow={h.setNotifyFollow}
              notifyLike={h.notifyLike}
              setNotifyLike={h.setNotifyLike}
              notifyComment={h.notifyComment}
              setNotifyComment={h.setNotifyComment}
              notifyMention={h.notifyMention}
              setNotifyMention={h.setNotifyMention}
              notifyMessage={h.notifyMessage}
              setNotifyMessage={h.setNotifyMessage}
              notifyTraderEvents={h.notifyTraderEvents}
              setNotifyTraderEvents={h.setNotifyTraderEvents}
              hapticEnabled={h.hapticEnabled}
              setHapticEnabled={h.setHapticEnabled}
              emailDigest={h.emailDigest}
              onEmailDigestChange={h.handleEmailDigestChange}
              onToggleSave={h.handleNotificationToggleSave}
            />
          )}

          {!profileLoadFailed && (
            <PrivacySection
              showFollowers={h.showFollowers}
              setShowFollowers={h.setShowFollowers}
              showFollowing={h.showFollowing}
              setShowFollowing={h.setShowFollowing}
              showProBadge={h.showProBadge}
              setShowProBadge={h.setShowProBadge}
              dmPermission={h.dmPermission}
              setDmPermission={h.setDmPermission}
              blockedUsers={h.blockedUsers}
              loadingBlockedUsers={h.loadingBlockedUsers}
              unblockingId={h.unblockingId}
              onUnblock={h.handleUnblock}
            />
          )}

          {/* Membership / Stripe portal (moved from the deleted /user-center, #819) */}
          <SubscriptionSection />

          <AccountSection
            onLogout={h.handleLogout}
            onDeleteAccount={() => h.setShowDeleteAccountModal(true)}
            deleteAccountDisabled={profileLoadFailed}
          />

          <DeleteAccountModal
            isOpen={h.showDeleteAccountModal}
            onClose={() => h.setShowDeleteAccountModal(false)}
            password={h.deletePassword}
            setPassword={h.setDeletePassword}
            reason={h.deleteReason}
            setReason={h.setDeleteReason}
            error={h.deleteError}
            deleting={h.deletingAccount}
            onDelete={h.handleDeleteAccount}
            hasPassword={h.deleteHasPassword}
            confirmText={h.deleteConfirm}
            setConfirmText={h.setDeleteConfirm}
          />

          {/* Floating Save Bar */}
          {hasUnsavedChanges && (
            <Box
              ref={saveBarRef}
              className="settings-save-bar"
              style={{
                position: 'sticky',
                bottom: tokens.spacing[4],
                padding: `${tokens.spacing[3]} ${tokens.spacing[5]}`,
                borderRadius: tokens.radius.xl,
                background: tokens.colors.bg.secondary,
                border: `1px solid ${alpha(tokens.colors.accent.warning, 25)}`,
                boxShadow: tokens.shadow.lg,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                zIndex: tokens.zIndex.sticky,
              }}
            >
              <Text
                className="settings-save-bar-status"
                size="sm"
                style={{ color: tokens.colors.accent.warning }}
              >
                {t('unsavedChanges')}
              </Text>
              <Box
                className="settings-save-bar-actions"
                style={{ display: 'flex', gap: tokens.spacing[3] }}
              >
                <Button
                  className="settings-save-bar-button"
                  variant="secondary"
                  size="sm"
                  onClick={async () => {
                    const scope = captureSettingsViewer(authRef.current)
                    if (!scope) return
                    const confirmed = await showConfirm(
                      t('discardChanges'),
                      t('discardChangesConfirm')
                    )
                    if (confirmed && isSettingsViewerCurrent(scope, authRef.current)) {
                      h.setTouchedFields({
                        handle: false,
                        newPassword: false,
                        confirmPassword: false,
                        newEmail: false,
                      })
                      h.setHandleAvailable(null)
                      h.setAvatarFile(null)
                      h.setCoverFile(null)
                      h.loadProfile()
                    }
                  }}
                  disabled={h.saving}
                >
                  {t('discard')}
                </Button>
                <Button
                  className="settings-save-bar-button"
                  variant="primary"
                  size="sm"
                  onClick={h.handleSaveProfile}
                  disabled={h.saving}
                >
                  {h.saving ? t('savingChanges') : t('saveAllChanges')}
                </Button>
              </Box>
            </Box>
          )}

          <Box style={{ height: tokens.spacing[12] }} />
        </Box>
      </Box>

      {/* Avatar Cropper Modal */}
      {h.showAvatarCropper && h.cropImageSrc && (
        <ImageCropper
          imageSrc={h.cropImageSrc}
          onCropComplete={h.handleAvatarCropComplete}
          onCancel={() => {
            h.setShowAvatarCropper(false)
            h.setCropImageSrc(null)
          }}
          onError={(message) => showToast(message, 'error')}
          aspectRatio={1}
          cropShape="round"
          title={t('cropAvatar')}
        />
      )}

      {/* Cover Cropper Modal */}
      {h.showCoverCropper && h.cropImageSrc && (
        <ImageCropper
          imageSrc={h.cropImageSrc}
          onCropComplete={h.handleCoverCropComplete}
          onCancel={() => {
            h.setShowCoverCropper(false)
            h.setCropImageSrc(null)
          }}
          onError={(message) => showToast(message, 'error')}
          aspectRatio={3}
          cropShape="rect"
          title={t('cropCover')}
        />
      )}

      {/* Responsive styles */}
      <style>{`
        @media (max-width: 768px) {
          .settings-sidebar { display: none !important; }
          .settings-mobile-nav { display: flex !important; }
          .settings-mobile-nav::-webkit-scrollbar { display: none; }
          .settings-mobile-profile-menu { display: block !important; }
          .settings-save-bar {
            position: fixed !important;
            left: max(${tokens.spacing[3]}, var(--safe-area-inset-left, 0px));
            right: max(${tokens.spacing[3]}, var(--safe-area-inset-right, 0px));
            bottom: calc(
              var(--mobile-nav-height, 60px) + var(--safe-area-inset-bottom, 0px) +
              var(--transient-bottom-offset, 0px) + ${tokens.spacing[2]}
            ) !important;
            padding: ${tokens.spacing[3]} !important;
            flex-direction: column !important;
            align-items: stretch !important;
            gap: ${tokens.spacing[2]} !important;
          }
          .settings-save-bar-status {
            min-width: 0;
          }
          .settings-save-bar-actions {
            display: grid !important;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: ${tokens.spacing[2]} !important;
            min-width: 0;
            width: 100%;
          }
          .settings-save-bar-button {
            min-width: 0;
            min-height: 44px !important;
            width: 100%;
            padding-left: ${tokens.spacing[2]} !important;
            padding-right: ${tokens.spacing[2]} !important;
            white-space: normal;
          }
        }
        @media (max-width: 400px) {
          .settings-mobile-nav { gap: ${tokens.spacing[1]} !important; }
        }
      `}</style>
      {/* MobileBottomNav rendered in root layout.tsx */}
    </Box>
  )
}

export default function SettingsPage() {
  return (
    <ErrorBoundary
      pageType="profile"
      onError={(error, errorInfo) => {
        logger.error('Settings page error:', {
          error: String(error),
          componentStack: errorInfo?.componentStack,
        })
      }}
    >
      <Suspense
        fallback={
          <Box
            style={{
              minHeight: '100vh',
              background: tokens.colors.bg.primary,
              color: tokens.colors.text.primary,
            }}
          >
            <Box style={{ maxWidth: 900, margin: '0 auto', padding: tokens.spacing[6] }}>
              <Box style={{ display: 'flex', flexDirection: 'column', gap: tokens.spacing[4] }}>
                {[1, 2, 3].map((i) => (
                  <Box
                    key={i}
                    style={{
                      height: 120,
                      borderRadius: tokens.radius.xl,
                      background: tokens.colors.bg.secondary,
                      animation: 'pulse 1.5s ease-in-out infinite',
                    }}
                  />
                ))}
              </Box>
            </Box>
          </Box>
        }
      >
        <SettingsContent />
      </Suspense>
    </ErrorBoundary>
  )
}
