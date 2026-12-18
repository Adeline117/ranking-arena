import type { ReactNode } from 'react'
import { tokens } from '@/lib/design-tokens'
import { PRO_FREE_PROMO } from '@/lib/types/premium'
import { features } from '@/lib/features'
import { FOUNDING_MEMBER_BANNER_HEIGHT } from './founding-member-layout'

function SkeletonLines({ count, height }: { count: number; height: number }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.spacing[2] }}>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="skeleton" style={{ height, borderRadius: tokens.radius.md }} />
      ))}
    </div>
  )
}

function SidebarSkeleton({ rows, rowHeight }: { rows: number; rowHeight: number }) {
  const verticalAllowance = Number.parseFloat(tokens.spacing[8])

  return (
    <div
      className="sidebar-card"
      style={{
        minHeight: rowHeight * rows + verticalAllowance,
        borderRadius: tokens.radius.lg,
      }}
    >
      <div
        className="skeleton"
        style={{
          width: '58%',
          height: 13,
          marginBottom: tokens.spacing[4],
          borderRadius: tokens.radius.sm,
        }}
      />
      <SkeletonLines count={rows} height={rowHeight} />
    </div>
  )
}

/**
 * First-paint homepage shell.
 *
 * The interactive homepage is intentionally downloaded after the server HTML,
 * but its desktop information architecture must not appear late. This shell
 * reserves the exact source-strip + left/center/right grid from the first paint
 * while keeping the real server-rendered rankings usable.
 */
export default function HomeFirstPaintShell({ children }: { children: ReactNode }) {
  return (
    <div id="ssr-home-content-shell" className="home-container has-mobile-nav home-page-container">
      {!PRO_FREE_PROMO && (
        <div
          className="skeleton contain-layout-style"
          data-testid="first-paint-founding-member-slot"
          aria-hidden="true"
          style={{
            height: FOUNDING_MEMBER_BANNER_HEIGHT,
            borderRadius: tokens.radius.md,
          }}
        />
      )}
      <div
        data-testid="first-paint-source-strip"
        aria-hidden="true"
        style={{
          height: 47,
          padding: '10px 0',
          overflow: 'hidden',
          borderBottom: '1px solid var(--color-border-primary)',
          contain: 'layout style paint',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: tokens.spacing[5] }}>
          {Array.from({ length: 8 }, (_, index) => (
            <span
              key={index}
              className="skeleton"
              style={{
                display: 'block',
                width: 96,
                minWidth: 96,
                height: 26,
                borderRadius: tokens.radius.md,
              }}
            />
          ))}
        </div>
      </div>

      {/* The left column only holds Hot Discussions (social). With social off
          the interactive layout has no left column (ThreeColumnLayout adds
          three-col-no-left), so the first paint reserves the same two columns. */}
      <div
        id="ssr-ranking-table"
        className={features.social ? 'three-col-layout' : 'three-col-layout three-col-no-left'}
      >
        {features.social && (
          <aside
            data-testid="first-paint-left"
            className="three-col-left hide-tablet"
            aria-hidden="true"
            style={{ contain: 'layout style' }}
          >
            <SidebarSkeleton rows={5} rowHeight={46} />
          </aside>
        )}

        <div data-testid="first-paint-center" className="three-col-center">
          {children}
        </div>

        <aside
          data-testid="first-paint-right"
          className="three-col-right hide-mobile"
          aria-hidden="true"
          style={{
            contain: 'layout style',
            display: 'flex',
            flexDirection: 'column',
            gap: tokens.spacing[4],
          }}
        >
          <SidebarSkeleton rows={4} rowHeight={40} />
          <SidebarSkeleton rows={5} rowHeight={44} />
        </aside>
      </div>
    </div>
  )
}
