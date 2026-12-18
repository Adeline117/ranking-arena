'use client'

import { useState, useRef, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { tokens } from '@/lib/design-tokens'
import { Box, Text } from '../base'
import { CloseIcon } from '../ui/icons'
import SearchDropdown from './SearchDropdown'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { addToHistory } from '@/lib/services/search-history'
import { useModalA11y } from '@/lib/hooks/useModalA11y'
import { useAuthSession } from '@/lib/hooks/useAuthSession'
import { features } from '@/lib/features'

interface MobileSearchOverlayProps {
  open: boolean
  onClose: () => void
}

/**
 * Full-screen mobile search overlay
 * Triggered from mobile nav search icon
 * Optimized for touch with larger tap targets
 */
export default function MobileSearchOverlay({ open, onClose }: MobileSearchOverlayProps) {
  const { t, language: _language } = useLanguage()
  // With social off, search covers traders and exchanges only (phase 4A).
  const searchPlaceholderKey = features.social
    ? 'searchPlaceholder'
    : 'searchPlaceholderTradersOnly'
  const { userId } = useAuthSession()
  const router = useRouter()
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const saveToHistory = useCallback(
    (q: string) => {
      const trimmed = q.trim()
      if (!trimmed) return
      // Use the shared search-history service for consistency (with userId so
      // logged-in history syncs to the server like the dropdown does)
      void addToHistory(trimmed, userId ?? undefined)
    },
    [userId]
  )

  useEffect(() => {
    if (open && inputRef.current) {
      inputRef.current.focus()
    }
    if (!open) {
      setQuery('')
    }
  }, [open])

  useModalA11y({ open, onClose })

  if (!open) return null

  return (
    <Box
      role="dialog"
      aria-modal="true"
      aria-label={t('search')}
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: tokens.colors.bg.primary,
        zIndex: tokens.zIndex.modal,
        display: 'flex',
        flexDirection: 'column',
        paddingTop: 'env(safe-area-inset-top, 0px)',
      }}
    >
      {/* Header with search input */}
      <Box
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: tokens.spacing[3],
          padding: `${tokens.spacing[3]} ${tokens.spacing[4]}`,
          borderBottom: `1px solid ${tokens.colors.border.primary}`,
        }}
      >
        <Box style={{ flex: 1, position: 'relative' }}>
          <input
            ref={inputRef}
            type="text"
            maxLength={200}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && query.trim()) {
                // If the dropdown has a highlighted item, let the dropdown handle Enter
                const dropdownEl = document.getElementById('search-dropdown-listbox')
                const hasSelection = dropdownEl?.querySelector('[aria-selected="true"]')
                if (hasSelection) {
                  // Do NOT stopPropagation here: React forwards it to the native
                  // event, and the dropdown's Enter handler listens on `document`,
                  // so stopping it made Enter on a highlighted result do nothing.
                  e.preventDefault()
                  return
                }
                e.preventDefault()
                e.stopPropagation()
                saveToHistory(query.trim())
                router.push(`/search?q=${encodeURIComponent(query.trim())}`)
                onClose()
              }
            }}
            enterKeyHint="search"
            placeholder={t(searchPlaceholderKey)}
            aria-label={t(searchPlaceholderKey)}
            style={{
              width: '100%',
              padding: `${tokens.spacing[3]} ${tokens.spacing[4]}`,
              background: tokens.colors.bg.tertiary,
              border: `1px solid ${tokens.colors.border.primary}`,
              borderRadius: tokens.radius.md,
              color: tokens.colors.text.primary,
              fontSize: '16px', // >= 16px prevents iOS Safari auto-zoom on focus
              outline: 'none',
            }}
          />
          {query && (
            <button
              onClick={() => setQuery('')}
              style={{
                position: 'absolute',
                right: 12,
                top: '50%',
                transform: 'translateY(-50%)',
                background: 'transparent',
                border: 'none',
                color: tokens.colors.text.tertiary,
                cursor: 'pointer',
                padding: tokens.spacing[1],
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                minWidth: 44,
                minHeight: 44,
              }}
            >
              <CloseIcon size={16} />
            </button>
          )}
        </Box>
        <button
          onClick={onClose}
          style={{
            background: 'transparent',
            border: 'none',
            color: tokens.colors.text.secondary,
            cursor: 'pointer',
            padding: tokens.spacing[2],
            fontSize: tokens.typography.fontSize.sm,
            minWidth: 44,
            minHeight: 44,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Text size="sm">{t('cancel')}</Text>
        </button>
      </Box>

      {/* Search results area - full height scroll */}
      <Box
        className="mobile-search-results"
        style={{
          flex: 1,
          overflowY: 'auto',
          position: 'relative',
        }}
      >
        {/* Override dropdown absolute positioning for mobile overlay context */}
        <style>{`.mobile-search-results > div { position: relative !important; top: auto !important; max-height: none !important; border: none !important; box-shadow: none !important; border-radius: 0 !important; }`}</style>
        <SearchDropdown
          open={true}
          query={query}
          onClose={() => {
            if (query.trim()) saveToHistory(query.trim())
            onClose()
          }}
        />
      </Box>
    </Box>
  )
}
