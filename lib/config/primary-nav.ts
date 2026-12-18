/**
 * Canonical primary navigation destinations — single source of truth.
 *
 * The nav surfaces (top `NavLinks`, `MobileBottomNav`) derive their primary
 * items from this list so the core
 * destinations + labels stay consistent. Each surface may append
 * surface-specific extras (e.g. "Me" on mobile / sidebar) and renders its own
 * sized SVG via the stable `icon` kind — only paths + label keys are shared.
 *
 * Decision: "/" is canonically **Rankings** (the homepage IS the leaderboard,
 * per the active-path logic `pathname === '/' || startsWith('/rankings')`), NOT
 * "Home". This reconciles the previous "/" = "Rankings" vs "Home" split.
 */

import { features } from '@/lib/features'

export type PrimaryNavIconKind = 'rankings' | 'market' | 'groups' | 'hot'

export interface PrimaryNavItem {
  href: string
  /** i18n key resolved via t() at the call site (exists in all 4 locales). */
  labelKey: string
  icon: PrimaryNavIconKind
}

const CORE_NAV_ITEMS: readonly PrimaryNavItem[] = [
  { href: '/', labelKey: 'rankings', icon: 'rankings' },
  { href: '/market', labelKey: 'market', icon: 'market' },
]

// Groups and Hot are social destinations: listed only while the social flag
// is on (lib/features.ts). Off, their pages answer 404, so no link may remain.
const SOCIAL_NAV_ITEMS: readonly PrimaryNavItem[] = [
  { href: '/groups', labelKey: 'groups', icon: 'groups' },
  { href: '/hot', labelKey: 'hot', icon: 'hot' },
]

export const PRIMARY_NAV_ITEMS: readonly PrimaryNavItem[] = features.social
  ? [...CORE_NAV_ITEMS, ...SOCIAL_NAV_ITEMS]
  : CORE_NAV_ITEMS
