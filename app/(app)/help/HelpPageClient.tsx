'use client'

// 2026-07-12 治 SSR 裸 key:模块顶层同步注册全量 en 字典(路由级代码分割 →
// 只进本路由 chunk,不碰首页 LCP)。SSR 与客户端首绘同模块图 → t() 两端可解
// 全量 key,零键名泄漏、零水合错配,页面保持静态预渲染。
import enFull from '@/lib/i18n/en'
import { registerFullDict } from '@/lib/i18n'
registerFullDict('en', enFull as unknown as Record<string, string>)

import { useState, useId } from 'react'
import Link from 'next/link'
import { useAuthSession } from '@/lib/hooks/useAuthSession'
import { tokens } from '@/lib/design-tokens'
// MobileBottomNav is rendered by root layout — do not duplicate here
import { Box, Text } from '@/app/components/base'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import ContactSupportButton from '@/app/components/ui/ContactSupportButton'
import EmptyState from '@/app/components/ui/EmptyState'

// FAQ data using i18n
const getFaqData = (t: (key: string) => string) => {
  return {
    gettingStarted: {
      title: t('helpGettingStartedTitle'),
      items: [
        { q: t('helpWhatIsArenaQ'), a: t('helpWhatIsArenaA') },
        { q: t('helpHowToStartQ'), a: t('helpHowToStartA') },
        { q: t('helpArenaScoreQ'), a: t('helpArenaScoreA') },
        { q: t('helpFollowTraderQ'), a: t('helpFollowTraderA') },
        { q: t('helpJoinGroupQ'), a: t('helpJoinGroupA') },
        { q: t('helpCompareQ'), a: t('helpCompareA') },
        { q: t('helpFeedbackQ'), a: t('helpFeedbackA') },
      ],
    },
    // #827: Beta 期间全站免费,订阅/付款与 Pro 功能 FAQ、Pro 徽章问答和
    // 「升级 Pro」快捷卡片一并删除;Pro 上线时再按实际套餐补回。
    account: {
      title: t('helpAccountTitle'),
      items: [
        { q: t('helpChangePasswordQ'), a: t('helpChangePasswordA') },
        { q: t('helpBindExchangeQ'), a: t('helpBindExchangeA') },
        { q: t('helpDataSecurityQ'), a: t('helpDataSecurityA') },
      ],
    },
    // #848: 联系入口只留页面上方的「联系客服」卡片一处;「联系我们」FAQ 分组和
    // 页面底部的「发送私信给我们」链接删除。
  }
}

// 展开/收起图标
const ChevronIcon = ({ isOpen }: { isOpen: boolean }) => (
  <svg
    width={20}
    height={20}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    aria-hidden="true"
    style={{
      transition: 'transform 0.2s',
      transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)',
    }}
  >
    <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

// FAQ 项组件
function FaqItem({ question, answer }: { question: string; answer: string }) {
  const [isOpen, setIsOpen] = useState(false)
  const contentId = useId()

  return (
    <Box
      style={{
        borderBottom: '1px solid var(--color-border-primary)',
      }}
    >
      <Box
        as="button"
        aria-expanded={isOpen}
        aria-controls={contentId}
        onClick={() => setIsOpen(!isOpen)}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          width: '100%',
          padding: `${tokens.spacing[4]} 0`,
          background: 'none',
          border: 'none',
          textAlign: 'left',
          color: 'inherit',
          font: 'inherit',
          cursor: 'pointer',
          transition: 'color 0.2s',
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.color = 'var(--color-pro-gradient-start)'
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.color = 'var(--color-text-primary)'
        }}
      >
        <Text size="sm" weight="semibold" style={{ flex: 1, paddingRight: tokens.spacing[3] }}>
          {question}
        </Text>
        <Box style={{ color: 'var(--color-text-tertiary)', flexShrink: 0 }}>
          <ChevronIcon isOpen={isOpen} />
        </Box>
      </Box>

      {isOpen && (
        <Box
          id={contentId}
          className="faq-item-content"
          style={{
            paddingBottom: tokens.spacing[4],
            paddingRight: tokens.spacing[6],
          }}
        >
          <Text size="sm" color="secondary" style={{ lineHeight: 1.7 }}>
            {answer}
          </Text>
        </Box>
      )}
    </Box>
  )
}

// FAQ 分类组件
function FaqSection({ title, items }: { title: string; items: Array<{ q: string; a: string }> }) {
  return (
    <Box
      style={{
        marginBottom: tokens.spacing[6],
      }}
    >
      <Text
        size="lg"
        weight="bold"
        style={{
          marginBottom: tokens.spacing[4],
          paddingBottom: tokens.spacing[2],
          borderBottom: '2px solid var(--color-pro-gradient-start)',
          display: 'inline-block',
        }}
      >
        {title}
      </Text>
      <Box>
        {items.map((item, idx) => (
          <FaqItem key={idx} question={item.q} answer={item.a} />
        ))}
      </Box>
    </Box>
  )
}

export default function HelpPageClient() {
  const { t } = useLanguage()
  // Only a viewer known to be signed out gets the login detour; while auth is
  // still resolving the card keeps /settings (which itself sends a signed-out
  // visitor to login), so a member never sees the login link flash.
  const auth = useAuthSession()
  const signedOut = auth.authChecked && !auth.loading && !auth.userId
  const [searchQuery, setSearchQuery] = useState('')

  const faqData = getFaqData(t)

  // Filter FAQ items by search query
  const filterItems = (items: Array<{ q: string; a: string }>) => {
    if (!searchQuery.trim()) return items
    const query = searchQuery.toLowerCase()
    return items.filter(
      (item) => item.q.toLowerCase().includes(query) || item.a.toLowerCase().includes(query)
    )
  }

  const filteredSections = Object.entries(faqData)
    .map(([key, section]) => ({
      key,
      title: section.title,
      items: filterItems(section.items),
    }))
    .filter((section) => section.items.length > 0)

  const hasResults = filteredSections.length > 0

  return (
    <Box
      style={{
        minHeight: '100vh',
        background: 'var(--color-bg-primary)',
        color: 'var(--color-text-primary)',
      }}
    >
      {/* Background */}
      <Box
        style={{
          position: 'fixed',
          inset: 0,
          background: `radial-gradient(ellipse at 30% 20%, var(--color-pro-glow) 0%, transparent 50%),
                       radial-gradient(ellipse at 70% 80%, var(--color-accent-primary-08) 0%, transparent 50%)`,
          pointerEvents: 'none',
          zIndex: 0,
        }}
      />
      <Box
        style={{
          maxWidth: 800,
          margin: '0 auto',
          padding: tokens.spacing[6],
          position: 'relative',
          zIndex: 1,
        }}
      >
        {/* 标题 */}
        <Box style={{ textAlign: 'center', marginBottom: tokens.spacing[8] }}>
          <Text
            as="h1"
            weight="black"
            style={{
              fontSize: 'clamp(28px, 3.5vw, 40px)',
              letterSpacing: '-0.02em',
              lineHeight: 1.15,
              marginBottom: tokens.spacing[3],
            }}
          >
            {t('helpCenter')}
          </Text>
          <Text size="md" color="secondary">
            {t('helpSubtitle')}
          </Text>
        </Box>

        {/* 快速操作 */}
        <Box
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
            gap: tokens.spacing[4],
            marginBottom: tokens.spacing[8],
          }}
        >
          {/* #874: same shape as the contact card beside it — icon tile on the
              left, label next to it — instead of a stray icon above centered text. */}
          {/* Settings need an account: a signed-out visitor logs in first and
              lands on /settings afterwards. */}
          <Link
            href={signedOut ? '/login?returnUrl=/settings' : '/settings'}
            style={{ textDecoration: 'none', display: 'flex' }}
          >
            <Box
              style={{
                flex: 1,
                display: 'flex',
                alignItems: 'center',
                gap: tokens.spacing[3],
                padding: tokens.spacing[4],
                background: 'var(--color-bg-secondary)',
                borderRadius: tokens.radius.xl,
                border: '1px solid var(--color-border-primary)',
                transition: 'all 0.2s',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.borderColor = 'var(--color-text-tertiary)'
                e.currentTarget.style.transform = 'translateY(-2px)'
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.borderColor = 'var(--color-border-primary)'
                e.currentTarget.style.transform = 'translateY(0)'
              }}
            >
              <Box
                style={{
                  width: 48,
                  height: 48,
                  flexShrink: 0,
                  borderRadius: tokens.radius.lg,
                  background: 'var(--color-bg-tertiary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <svg
                  width={22}
                  height={22}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="var(--color-text-secondary)"
                  strokeWidth="2"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                </svg>
              </Box>
              <Text size="sm" weight="bold" color="secondary">
                {t('helpAccountSettings')}
              </Text>
            </Box>
          </Link>

          <ContactSupportButton variant="card" label={t('contactSupport')} />
        </Box>

        {/* Search */}
        <Box style={{ marginBottom: tokens.spacing[5] }}>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('faqSearchPlaceholder')}
            style={{
              width: '100%',
              padding: `${tokens.spacing[3]} ${tokens.spacing[4]}`,
              background: 'var(--color-bg-secondary)',
              border: '1px solid var(--color-border-primary)',
              borderRadius: tokens.radius.lg,
              color: 'var(--color-text-primary)',
              fontSize: tokens.typography.fontSize.sm,
              outline: 'none',
              transition: `border-color ${tokens.transition.fast}`,
              boxSizing: 'border-box',
            }}
            onFocus={(e) => {
              e.currentTarget.style.borderColor = 'var(--color-pro-gradient-start)'
            }}
            onBlur={(e) => {
              e.currentTarget.style.borderColor = 'var(--color-border-primary)'
            }}
          />
        </Box>

        {/* FAQ content */}
        <Box
          style={{
            background: 'var(--color-bg-secondary)',
            borderRadius: tokens.radius.xl,
            border: '1px solid var(--color-border-primary)',
            padding: tokens.spacing[6],
          }}
        >
          {hasResults ? (
            filteredSections.map((section) => (
              <FaqSection key={section.key} title={section.title} items={section.items} />
            ))
          ) : (
            <EmptyState variant="compact" title={t('faqNoResults')} />
          )}
        </Box>
      </Box>

      {/* 动画样式 */}
      <style jsx global>{`
        @keyframes fadeIn {
          from {
            opacity: 0;
            transform: translateY(-8px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }
      `}</style>
      {/* MobileBottomNav rendered in root layout */}
    </Box>
  )
}
