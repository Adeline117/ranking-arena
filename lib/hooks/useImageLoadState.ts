'use client'

import { useCallback, useState } from 'react'

export type ImageLoadState = 'pending' | 'loaded' | 'failed'

/**
 * Load state of one <img>, so a placeholder can sit behind it while it is
 * pending (lazy images below the fold) and replace it when it fails (#875).
 *
 * Spread `imgProps` on the image. The ref check covers images that finished
 * (or failed) before React attached the handlers, e.g. cached images during
 * hydration, whose load/error events are never replayed.
 */
export function useImageLoadState(): {
  state: ImageLoadState
  imgProps: {
    ref: (node: HTMLImageElement | null) => void
    onLoad: () => void
    onError: () => void
  }
} {
  const [state, setState] = useState<ImageLoadState>('pending')
  const onLoad = useCallback(() => setState('loaded'), [])
  const onError = useCallback(() => setState('failed'), [])
  const ref = useCallback((node: HTMLImageElement | null) => {
    if (!node || !node.complete) return
    setState(node.naturalWidth > 0 ? 'loaded' : 'failed')
  }, [])
  return { state, imgProps: { ref, onLoad, onError } }
}
