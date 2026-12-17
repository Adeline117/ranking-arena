/**
 * `promise`, or `fallback` after `ms`. The timer is cleared once the race
 * settles, so `onTimeout` runs only for a real timeout.
 */
export async function raceWithFallback<T>(
  promise: Promise<T>,
  ms: number,
  fallback: T,
  onTimeout: () => void
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      onTimeout()
      resolve(fallback)
    }, ms)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}
