import { notFound } from 'next/navigation'
import { features } from '@/lib/features'
import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Channels',
  description: 'Group chat channels',
  robots: { index: false, follow: false },
}

export default function ChannelsLayout({ children }: { children: React.ReactNode }) {
  // Social is outside the launch scope: the whole subtree answers 404 while the flag is off.
  if (!features.social) notFound()
  return <>{children}</>
}
