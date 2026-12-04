'use client'

import Link from 'next/link'
import { truncateGraphemes } from '@/lib/utils/truncate'
import { tokens, alpha } from '@/lib/design-tokens'
import { Box, Text } from '@/app/components/base'
import { formatTimeAgo } from '@/lib/utils/date'
import { CommentIcon, ThumbsUpIcon } from '@/app/components/ui/icons'
import { renderContentWithLinks } from '@/lib/utils/content'
import { t, type Language } from '@/lib/i18n'
import { resolveUserDisplayName } from '@/lib/utils/user-display'
import { resolvePostTitleAndBody, stripDuplicatedTitle } from '@/lib/utils/post-display'
import type { Post } from '../types'

const ARENA_PURPLE = tokens.colors.accent.brand

interface PostCardProps {
  post: Post
  rank: number
  hotTag: { label: string; color: string } | null
  /** False when every post in the list carries the same group label. */
  showGroup?: boolean
  translatedTitle?: string
  translatedBody?: string
  isExpanded: boolean
  onToggleExpand: () => void
  onOpenPost: (post: Post) => void
  localizedName: (zh: string, en?: string | null) => string
  t: (key: string) => string
  language: Language
}

export function PostCard({
  post: p,
  rank,
  hotTag,
  showGroup = true,
  translatedTitle,
  translatedBody,
  isExpanded,
  onToggleExpand,
  onOpenPost,
  localizedName,
  t,
  language,
}: PostCardProps) {
  // Real title when present, body excerpt otherwise (shared with PostDetailModal).
  // Never print the title twice: drop a body prefix that repeats it
  // ("爆仓记录：" / "爆仓记录：$BTC…") and hide a body that is only the title.
  const original = resolvePostTitleAndBody(p.title, p.body)
  const displayTitle = translatedTitle || original.title
  // An untranslated body is compared with the original title, not its translation.
  const displayBody = translatedBody
    ? stripDuplicatedTitle(translatedBody, displayTitle)
    : original.body
  const bodyIsDuplicate = displayBody.length === 0
  const isLongContent = !bodyIsDuplicate && displayBody.length > 100
  const contentToShow = bodyIsDuplicate
    ? ''
    : isExpanded || !isLongContent
      ? displayBody
      : truncateGraphemes(displayBody, 100)

  const groupLabel = localizedName(p.group, p.group_en)

  return (
    <Box
      className="hot-post-item glass-card"
      style={{
        cursor: 'pointer',
        padding: '14px 16px',
        borderRadius: tokens.radius.lg,
        background: 'var(--color-bg-secondary)',
        border: `1px solid var(--color-border-primary)`,
        boxShadow: 'none',
        transition: `all 0.2s cubic-bezier(0.4, 0, 0.2, 1)`,
      }}
      onClick={(e: React.MouseEvent) => {
        if (
          (e.target as HTMLElement).closest('a, button, [role="button"], input, textarea, select')
        )
          return
        onOpenPost(p)
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.boxShadow = `0 4px 16px var(--color-accent-primary-12)`
        e.currentTarget.style.borderColor = `${ARENA_PURPLE}40`
        e.currentTarget.style.transform = 'translateY(-1px)'
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.boxShadow = 'none'
        e.currentTarget.style.borderColor = 'var(--color-border-primary)'
        e.currentTarget.style.transform = 'translateY(0)'
      }}
    >
      {/* Top row: rank + badges + group */}
      <Box
        className="hot-post-meta"
        style={{
          display: 'flex',
          gap: tokens.spacing[2],
          marginBottom: tokens.spacing[1],
          flexWrap: 'wrap',
          alignItems: 'center',
        }}
      >
        <Text
          className="hot-post-rank"
          size="sm"
          weight="black"
          style={{
            color: rank <= 3 ? 'var(--color-accent-warning)' : 'var(--color-text-tertiary)',
            fontSize: rank <= 3 ? '15px' : '13px',
            minWidth: 28,
          }}
        >
          #{rank}
        </Text>
        {hotTag && (
          <span
            style={{
              fontSize: 11,
              fontWeight: 800,
              color: tokens.colors.white,
              background: hotTag.color,
              padding: '2px 8px',
              borderRadius: tokens.radius.full,
              lineHeight: '16px',
              letterSpacing: '0.5px',
              textTransform: 'uppercase',
            }}
          >
            {hotTag.label}
          </span>
        )}
        {!showGroup || !groupLabel ? null : p.group_id ? (
          <Link
            href={`/groups/${p.group_id}`}
            onClick={(e) => e.stopPropagation()}
            style={{
              fontSize: tokens.typography.fontSize.xs,
              color: ARENA_PURPLE,
              textDecoration: 'none',
              padding: '2px 10px',
              background: `${ARENA_PURPLE}12`,
              borderRadius: tokens.radius.full,
              fontWeight: 600,
              transition: 'background 0.15s ease',
            }}
          >
            {groupLabel}
          </Link>
        ) : (
          <Text
            size="xs"
            color="secondary"
            style={{
              padding: '2px 10px',
              background: `var(--color-text-tertiary-10)`,
              borderRadius: 999,
            }}
          >
            {groupLabel}
          </Text>
        )}
      </Box>

      {/* Title */}
      <Link
        href={`/post/${p.id}`}
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onOpenPost(p)
        }}
        style={{ textDecoration: 'none', color: 'inherit' }}
      >
        <Text
          className="hot-post-title"
          size="base"
          weight="bold"
          style={{
            marginBottom: tokens.spacing[1],
            lineHeight: 1.4,
            fontSize: '14px',
            cursor: 'pointer',
            display: '-webkit-box',
            WebkitLineClamp: 3,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {displayTitle}
          {translatedTitle && (
            <span
              style={{
                fontSize: 11,
                fontWeight: 500,
                marginLeft: 6,
                padding: '1px 6px',
                borderRadius: tokens.radius.sm,
                background: `${alpha('var(--color-text-tertiary)', 8)}`,
                color: 'var(--color-text-tertiary)',
                verticalAlign: 'middle',
              }}
            >
              {t('hotTranslatedBadge')}
            </span>
          )}
        </Text>
      </Link>

      {/* Body preview — hidden when duplicate of title */}
      {contentToShow && (
        <Text
          className="hot-post-body"
          size="sm"
          color="secondary"
          style={{
            marginBottom: tokens.spacing[1],
            lineHeight: 1.5,
            fontSize: '12px',
            color: translatedBody ? 'var(--color-text-tertiary)' : 'var(--color-text-secondary)',
          }}
        >
          {renderContentWithLinks(contentToShow)}
        </Text>
      )}
      {isLongContent && !bodyIsDuplicate && (
        <button
          onClick={(e) => {
            e.stopPropagation()
            onToggleExpand()
          }}
          style={{
            background: 'transparent',
            border: 'none',
            color: ARENA_PURPLE,
            cursor: 'pointer',
            fontSize: 12,
            fontWeight: 600,
            marginBottom: tokens.spacing[2],
            padding: 0,
          }}
        >
          {isExpanded ? t('showLess') : t('showMore')}
        </button>
      )}

      {/* Footer: author, time, stats — one non-wrapping row. On narrow screens
          the author name truncates with an ellipsis instead of wrapping onto
          its own line (which pushed time/comments/likes half a line down). */}
      <Box
        className="hot-post-footer"
        data-testid="post-card-meta"
        style={{
          display: 'flex',
          gap: tokens.spacing[2],
          fontSize: tokens.typography.fontSize.xs,
          lineHeight: tokens.typography.lineHeight.normal,
          color: 'var(--color-text-tertiary)',
          flexWrap: 'nowrap',
          alignItems: 'center',
          minWidth: 0,
          whiteSpace: 'nowrap',
          marginTop: tokens.spacing[1],
          paddingTop: tokens.spacing[1],
          borderTop: 'none',
        }}
      >
        <span
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            minWidth: 0,
            flex: '0 1 auto',
            overflow: 'hidden',
          }}
        >
          {p.author_avatar_url && (
            <img
              src={p.author_avatar_url}
              alt=""
              width={16}
              height={16}
              style={{ borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
            />
          )}
          {(() => {
            const name = resolveUserDisplayName(
              { handle: p.author_handle, displayName: p.author },
              t
            )
            return name.linkHandle ? (
              <Link
                href={`/u/${encodeURIComponent(name.linkHandle)}`}
                onClick={(e) => e.stopPropagation()}
                title={`@${name.label}`}
                style={{
                  // Mobile gives every link a 44px tap box. Centre the handle in
                  // it, otherwise it sits half a line above time/comments/likes.
                  display: 'inline-flex',
                  alignItems: 'center',
                  fontSize: tokens.typography.fontSize.xs,
                  color: 'var(--color-text-secondary)',
                  textDecoration: 'none',
                  fontWeight: 700,
                  minWidth: 0,
                }}
              >
                <span
                  style={{
                    minWidth: 0,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  @{name.label}
                </span>
              </Link>
            ) : (
              <Text
                as="span"
                size="xs"
                color="tertiary"
                style={{
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {name.label}
              </Text>
            )
          })()}
        </span>
        <Text as="span" size="xs" color="tertiary" style={{ flexShrink: 0 }}>
          {p.created_at ? formatTimeAgo(p.created_at, language) : p.time}
        </Text>
        <span
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            flexShrink: 0,
            color: 'var(--color-text-tertiary)',
          }}
        >
          <CommentIcon size={12} /> {p.comments}
        </span>
        <span
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            flexShrink: 0,
            color: 'var(--color-text-tertiary)',
          }}
        >
          <ThumbsUpIcon size={12} /> {p.likes}
        </span>
        {(p.views ?? 0) > 0 && (
          <Text as="span" size="xs" color="tertiary" style={{ marginLeft: 'auto', flexShrink: 0 }}>
            {(p.views ?? 0).toLocaleString('en-US')} {t('views')}
          </Text>
        )}
      </Box>
    </Box>
  )
}
