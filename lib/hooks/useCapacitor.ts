'use client'

/**
 * Capacitor Native Integration Hook
 *
 * Provides access to native APIs when running in a Capacitor app:
 * - Splash Screen: manual hide after data loads
 * - Keyboard: event listeners for show/hide
 * - Status Bar: dynamic style changes
 * - Share: native share sheet
 * - Browser: in-app browser for external links
 * - App: lifecycle events (foreground/background)
 */

import { useCallback, useEffect, useRef, useState } from 'react'

// ============================================
// Platform Detection
// ============================================

export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false
  return !!(
    window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }
  ).Capacitor?.isNativePlatform?.()
}

export function getNativePlatform(): 'ios' | 'android' | 'web' {
  if (typeof window === 'undefined') return 'web'
  const cap = (window as unknown as { Capacitor?: { getPlatform?: () => string } }).Capacitor
  const platform = cap?.getPlatform?.()
  if (platform === 'ios') return 'ios'
  if (platform === 'android') return 'android'
  return 'web'
}

// ============================================
// Splash Screen
// ============================================

export function useCapacitorSplash() {
  const hidden = useRef(false)

  const hideSplash = useCallback(async () => {
    if (hidden.current || !isNativeApp()) return
    hidden.current = true
    try {
      const { SplashScreen } = await import('@capacitor/splash-screen')
      await SplashScreen.hide({ fadeOutDuration: 300 })
    } catch (_err) {
      // Intentionally swallowed: Capacitor plugin not available on this platform
    }
  }, [])

  return { hideSplash }
}

// ============================================
// Keyboard
// ============================================

export interface KeyboardState {
  isVisible: boolean
  height: number
}

export function useCapacitorKeyboard() {
  const [keyboardState, setKeyboardState] = useState<KeyboardState>({
    isVisible: false,
    height: 0,
  })

  useEffect(() => {
    if (!isNativeApp()) return

    let showListener: { remove: () => void } | null = null
    let hideListener: { remove: () => void } | null = null

    async function init() {
      try {
        const { Keyboard } = await import('@capacitor/keyboard')

        const show = await Keyboard.addListener('keyboardWillShow', (info) => {
          setKeyboardState({ isVisible: true, height: info.keyboardHeight })
        })
        showListener = show

        const hide = await Keyboard.addListener('keyboardWillHide', () => {
          setKeyboardState({ isVisible: false, height: 0 })
        })
        hideListener = hide
      } catch (_err) {
        // Intentionally swallowed: Capacitor plugin not available on this platform
      }
    }

    init()

    return () => {
      showListener?.remove()
      hideListener?.remove()
    }
  }, [])

  const hideKeyboard = useCallback(async () => {
    if (!isNativeApp()) return
    try {
      const { Keyboard } = await import('@capacitor/keyboard')
      await Keyboard.hide()
    } catch (_err) {
      // Intentionally swallowed: Capacitor plugin unavailable in web browser context
    }
  }, [])

  return { ...keyboardState, hideKeyboard }
}

// ============================================
// App Lifecycle
// ============================================

export function useCapacitorAppLifecycle(options?: {
  onForeground?: () => void
  onBackground?: () => void
  onUrlOpen?: (url: string) => void
}) {
  useEffect(() => {
    if (!isNativeApp()) return

    let stateListener: { remove: () => void } | null = null
    let urlListener: { remove: () => void } | null = null

    async function init() {
      try {
        const { App } = await import('@capacitor/app')

        if (options?.onForeground || options?.onBackground) {
          const listener = await App.addListener('appStateChange', ({ isActive }) => {
            if (isActive) {
              options?.onForeground?.()
            } else {
              options?.onBackground?.()
            }
          })
          stateListener = listener
        }

        if (options?.onUrlOpen) {
          const listener = await App.addListener('appUrlOpen', ({ url }) => {
            options?.onUrlOpen?.(url)
          })
          urlListener = listener
        }
      } catch (_err) {
        // Intentionally swallowed: Capacitor plugin not available on this platform
      }
    }

    init()

    return () => {
      stateListener?.remove()
      urlListener?.remove()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- options object identity changes each render; destructured callbacks are the real deps
  }, [options?.onForeground, options?.onBackground, options?.onUrlOpen])
}

// ============================================
// Haptic Feedback
// ============================================

export type HapticImpactStyle = 'light' | 'medium' | 'heavy'
export type HapticNotificationType = 'success' | 'warning' | 'error'

export function useCapacitorHaptics() {
  const impact = useCallback(async (style: HapticImpactStyle = 'medium') => {
    if (!isNativeApp()) return

    try {
      const { Haptics, ImpactStyle } = await import('@capacitor/haptics')
      const styleMap = {
        light: ImpactStyle.Light,
        medium: ImpactStyle.Medium,
        heavy: ImpactStyle.Heavy,
      }
      await Haptics.impact({ style: styleMap[style] })
    } catch (_err) {
      // Intentionally swallowed: Capacitor plugin not available on this platform
    }
  }, [])

  const notification = useCallback(async (type: HapticNotificationType = 'success') => {
    if (!isNativeApp()) return

    try {
      const { Haptics, NotificationType } = await import('@capacitor/haptics')
      const typeMap = {
        success: NotificationType.Success,
        warning: NotificationType.Warning,
        error: NotificationType.Error,
      }
      await Haptics.notification({ type: typeMap[type] })
    } catch (_err) {
      // Intentionally swallowed: Capacitor plugin not available on this platform
    }
  }, [])

  const selectionChanged = useCallback(async () => {
    if (!isNativeApp()) return

    try {
      const { Haptics } = await import('@capacitor/haptics')
      await Haptics.selectionChanged()
    } catch (_err) {
      // Intentionally swallowed: Capacitor plugin not available on this platform
    }
  }, [])

  const vibrate = useCallback(async (duration: number = 300) => {
    if (!isNativeApp()) return

    try {
      const { Haptics } = await import('@capacitor/haptics')
      await Haptics.vibrate({ duration })
    } catch (_err) {
      // Intentionally swallowed: Capacitor plugin not available on this platform
    }
  }, [])

  return { impact, notification, selectionChanged, vibrate }
}

// ============================================
// Combined Hook
// ============================================

export function useCapacitor() {
  return {
    isNative: isNativeApp(),
    platform: getNativePlatform(),
  }
}
