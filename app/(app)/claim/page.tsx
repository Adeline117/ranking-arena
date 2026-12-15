'use client'

/**
 * /claim - Landing page for traders to claim their profiles.
 * Includes:
 * - Marketing content explaining benefits
 * - Search box to find trader profile
 * - V1 wallet-signature verification for Hyperliquid and GMX
 * - FAQ section
 * - Stats (claimed/total traders)
 */

import { useState, useEffect, useCallback, useRef } from 'react'
import type { User } from '@supabase/supabase-js'
import { useRouter, useSearchParams } from 'next/navigation'
import { tokens, alpha } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { supabase } from '@/lib/supabase/client'
// MobileBottomNav is rendered by root layout — do not duplicate here
import { Box, Text } from '@/app/components/base'
import { useToast } from '@/app/components/ui/Toast'

import { SearchResult, LinkedTrader } from './components/types'
import { HeroSection } from './components/HeroSection'
import { BenefitsSection } from './components/BenefitsSection'
import { SearchSection } from './components/SearchSection'
import { FaqSection } from './components/FaqSection'
import { DexVerifyForm } from './components/DexVerifyForm'
import { LinkedAccountsSidebar } from './components/LinkedAccountsSidebar'
import { avatarSrc } from '@/lib/utils/avatar-proxy'
import { buildTraderClaimLoginHref } from '@/lib/auth/trader-claim-login'
import { claimMethodForSource } from '@/lib/constants/trader-claim-platforms'
import { logger } from '@/lib/logger'

// ============================================
// Main Page Component
// ============================================

export default function ClaimPage() {
  const { t } = useLanguage()
  const router = useRouter()
  const searchParams = useSearchParams()
  const { showToast } = useToast()

  const [user, setUser] = useState<User | null>(null)
  const [authChecked, setAuthChecked] = useState(false)
  const authLookupRef = useRef<Promise<User | null> | null>(null)
  const [selectedTrader, setSelectedTrader] = useState<SearchResult | null>(null)
  const [step, setStep] = useState<'search' | 'verify' | 'done'>('search')
  const [linkedTraders, setLinkedTraders] = useState<LinkedTrader[]>([])

  // Fetch linked traders for the user
  const fetchLinkedTraders = useCallback(async () => {
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession()
      if (!session) return

      const res = await fetch('/api/traders/linked', {
        headers: { Authorization: `Bearer ${session.access_token}` },
      })
      if (!res.ok) {
        logger.warn('[claim] linked traders request failed', { status: res.status })
        return
      }
      const data = await res.json()
      setLinkedTraders(data.linked_traders || data.data?.linked_traders || [])
    } catch (err) {
      // The sidebar stays empty; record why instead of failing silently.
      logger.warn('[claim] linked traders request errored', { error: String(err) })
    }
  }, [])

  const getAuthUser = useCallback((): Promise<User | null> => {
    if (!authLookupRef.current) {
      authLookupRef.current = supabase.auth
        .getUser()
        .then(({ data }) => data.user)
        .catch(() => null)
    }
    return authLookupRef.current
  }, [])

  // Check URL params for direct link
  useEffect(() => {
    const traderId = searchParams?.get('trader')
    const source = searchParams?.get('source')
    const handle = searchParams?.get('handle')
    const stepParam = searchParams?.get('step')

    if (traderId && source) {
      setSelectedTrader({
        handle: handle || traderId,
        source,
        source_trader_id: traderId,
      })
      if (stepParam === 'verify') {
        setStep('verify')
      }
    }
  }, [searchParams])

  // Check auth + fetch linked traders
  useEffect(() => {
    let alive = true
    void getAuthUser().then((resolvedUser) => {
      if (!alive) return
      setUser(resolvedUser)
      setAuthChecked(true)
      if (resolvedUser) {
        void fetchLinkedTraders()
      }
    })
    return () => {
      alive = false
    }
  }, [fetchLinkedTraders, getAuthUser])

  const handleTraderSelect = async (result: SearchResult) => {
    if (claimMethodForSource(result.source) === 'unsupported') {
      setSelectedTrader(result)
      setStep('verify')
      return
    }

    const activeUser = authChecked ? user : await getAuthUser()
    if (!authChecked) {
      setUser(activeUser)
      setAuthChecked(true)
    }
    if (!activeUser) {
      showToast(t('pleaseLoginFirst'), 'warning')
      router.push(
        buildTraderClaimLoginHref({
          traderId: result.source_trader_id,
          source: result.source,
          handle: result.handle,
        })
      )
      return
    }
    setSelectedTrader(result)
    setStep('verify')
  }

  const handleClaimSuccess = () => {
    setStep('done')
    fetchLinkedTraders()
    setTimeout(() => {
      if (selectedTrader) {
        router.push(
          `/trader/${encodeURIComponent(selectedTrader.source_trader_id)}?platform=${encodeURIComponent(selectedTrader.source)}`
        )
      }
    }, 2000)
  }

  const selectedClaimMethod = selectedTrader
    ? claimMethodForSource(selectedTrader.source)
    : 'unsupported'

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh' }}>
      <Box
        style={{
          flex: 1,
          padding: `0 ${tokens.spacing[4]}`,
          maxWidth: '900px',
          margin: '0 auto',
          width: '100%',
        }}
      >
        {/* Hero */}
        <HeroSection />

        {/* Step: Search / Verify / Done */}
        {step === 'search' && (
          <>
            {linkedTraders.length > 0 && (
              <>
                <LinkedAccountsSidebar linkedTraders={linkedTraders} />
                <Box
                  style={{
                    textAlign: 'center',
                    marginBottom: tokens.spacing[5],
                  }}
                >
                  <Text
                    style={{
                      fontSize: tokens.typography.fontSize.lg,
                      fontWeight: 700,
                      color: tokens.colors.text.primary,
                    }}
                  >
                    {t('linkAdditionalAccount')}
                  </Text>
                  <Text
                    style={{
                      fontSize: tokens.typography.fontSize.sm,
                      color: tokens.colors.text.secondary,
                      marginTop: tokens.spacing[1],
                    }}
                  >
                    {t('linkAdditionalAccountDesc')}
                  </Text>
                </Box>
              </>
            )}
            <SearchSection onSelect={handleTraderSelect} />
            {linkedTraders.length === 0 && (
              <>
                <BenefitsSection />
              </>
            )}
            <FaqSection />
          </>
        )}

        {step === 'verify' && selectedTrader && (
          <Box style={{ marginBottom: tokens.spacing[8] }}>
            {/* Trader info header */}
            <Box
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: tokens.spacing[3],
                padding: tokens.spacing[4],
                backgroundColor: tokens.colors.bg.secondary,
                borderRadius: tokens.radius.lg,
                marginBottom: tokens.spacing[5],
                maxWidth: '500px',
                margin: `0 auto ${tokens.spacing[5]}`,
              }}
            >
              {selectedTrader.avatar_url && (
                <img
                  src={avatarSrc(selectedTrader.avatar_url)}
                  alt={selectedTrader.handle || 'Trader'}
                  style={{ width: 40, height: 40, borderRadius: '50%' }}
                />
              )}
              <Box>
                <Text style={{ fontWeight: 700 }}>{selectedTrader.handle}</Text>
                <Text
                  style={{
                    fontSize: tokens.typography.fontSize.sm,
                    color: tokens.colors.text.tertiary,
                  }}
                >
                  {selectedTrader.source}
                </Text>
              </Box>
              <button
                onClick={() => {
                  setStep('search')
                  setSelectedTrader(null)
                }}
                style={{
                  marginLeft: 'auto',
                  background: 'none',
                  border: 'none',
                  color: tokens.colors.text.tertiary,
                  cursor: 'pointer',
                  fontSize: tokens.typography.fontSize.sm,
                }}
              >
                {t('change')}
              </button>
            </Box>

            {/* Verification form */}
            {!authChecked ? (
              <Box style={{ textAlign: 'center' }}>
                <Text>{t('loading')}</Text>
              </Box>
            ) : selectedClaimMethod === 'unsupported' ? (
              <Box
                role="alert"
                style={{
                  maxWidth: 500,
                  margin: '0 auto',
                  padding: tokens.spacing[4],
                  border: `1px solid ${alpha(tokens.colors.accent.warning, 35)}`,
                  borderRadius: tokens.radius.md,
                  backgroundColor: alpha(tokens.colors.accent.warning, 8),
                }}
              >
                <h3 style={{ marginBottom: tokens.spacing[2] }}>
                  {t('claimSourceUnsupportedTitle')}
                </h3>
                <Text style={{ color: tokens.colors.text.secondary }}>
                  {t('claimSourceUnsupportedBody')}
                </Text>
              </Box>
            ) : !user ? (
              <Box style={{ textAlign: 'center' }}>
                <Text style={{ marginBottom: tokens.spacing[3] }}>{t('pleaseLoginFirst')}</Text>
                <button
                  onClick={() =>
                    router.push(
                      buildTraderClaimLoginHref({
                        traderId: selectedTrader.source_trader_id,
                        source: selectedTrader.source,
                        handle: selectedTrader.handle,
                      })
                    )
                  }
                  style={{
                    color: tokens.colors.accent.primary,
                    background: 'none',
                    border: 'none',
                    cursor: 'pointer',
                    textDecoration: 'underline',
                    fontSize: 'inherit',
                    fontFamily: 'inherit',
                  }}
                >
                  {t('loginToClaim')}
                </button>
              </Box>
            ) : selectedClaimMethod === 'signature' ? (
              <DexVerifyForm trader={selectedTrader} onSuccess={handleClaimSuccess} />
            ) : null}
          </Box>
        )}

        {step === 'done' && (
          <Box
            style={{
              textAlign: 'center',
              padding: tokens.spacing[8],
            }}
          >
            <Box
              style={{
                width: 80,
                height: 80,
                borderRadius: '50%',
                backgroundColor: alpha(tokens.colors.accent.success, 13),
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: `0 auto ${tokens.spacing[4]}`,
                fontSize: '2rem',
              }}
            >
              &#10003;
            </Box>
            <h2
              style={{
                fontSize: tokens.typography.fontSize['2xl'],
                fontWeight: 700,
                marginBottom: tokens.spacing[3],
                color: tokens.colors.accent.success,
              }}
            >
              {t('claimSubmitted')}
            </h2>
            <Text style={{ color: tokens.colors.text.secondary, marginBottom: tokens.spacing[4] }}>
              {t('redirectingToProfile')}
            </Text>
            {linkedTraders.length > 0 && <LinkedAccountsSidebar linkedTraders={linkedTraders} />}
          </Box>
        )}
      </Box>

      {/* MobileBottomNav rendered in root layout */}
    </div>
  )
}

// window.ethereum type is already declared globally by @privy-io/react-auth
