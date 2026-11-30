import NotFoundContent from './components/NotFoundContent'
import AppLayout from './(app)/layout'

/**
 * Root 404 — completely unmatched URLs (e.g. /totally-nonexistent-xyz).
 * The root tree has no TopNav, so this wraps the content in the same (app)
 * shell (TopNav + MobileBottomNav + Providers) instead of a hand-rolled mini
 * header — users get the real global navigation on a dead link.
 *
 * notFound() thrown inside (app) pages is handled by app/(app)/not-found.tsx,
 * which already lives inside that shell.
 */
export default function NotFoundPage() {
  return (
    <AppLayout>
      <NotFoundContent inAppShell />
    </AppLayout>
  )
}
