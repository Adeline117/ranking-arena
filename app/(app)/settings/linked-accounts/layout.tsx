import { notFound } from 'next/navigation'
import { features } from '@/lib/features'

// Launch scope (#1594): linked accounts are claimed trader profiles, so this
// page exists only while claim is on.
export default function LinkedAccountsLayout({ children }: { children: React.ReactNode }) {
  if (!features.claim) notFound()
  return children
}
