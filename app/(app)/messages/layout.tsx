import { notFound } from 'next/navigation'
import { features } from '@/lib/features'
import type { Metadata } from 'next'

export const revalidate = 0 // Auth-walled: no cache

export const metadata: Metadata = {
  title: 'Messages',
  description: 'Direct messages with other traders on Arena.',
  robots: { index: false, follow: false },
}

export default function MessagesLayout({ children }: { children: React.ReactNode }) {
  // Social is outside the launch scope: the whole subtree answers 404 while the flag is off.
  if (!features.social) notFound()
  return <>{children}</>
}
