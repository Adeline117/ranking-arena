'use client'

import { useEffect, useState, useCallback, useRef, useMemo } from 'react'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { getCsrfHeaders } from '@/lib/api/client'
import {
  initializeHistory,
  addToHistory,
  removeFromHistory,
  clearHistory,
} from '@/lib/services/search-history'
import { useAuthSession } from '@/lib/hooks/useAuthSession'
import type { UnifiedSearchResponse, UnifiedSearchResult } from '@/lib/search/contracts'
import { logger } from '@/lib/logger'
import { features } from '@/lib/features'
import { mapHotPosts } from './hot-posts'

// Module-level cache for trending searches (5-min TTL)
let _trendingCache: { data: TrendingSearchItem[]; ts: number } | null = null
const TRENDING_CACHE_TTL = 5 * 60 * 1000 // 5 minutes
// The server derives fallback pills from the published source boards
// (arena_visible_sources); the client never guesses exchange names that may
// not be published, so a failed fetch shows no pills.
const FALLBACK_TRENDING: string[] = []

export interface TrendingSearchItem {
  query: string
  searchCount: number
  rank: number
  category?: 'trader' | 'token' | 'general'
}

export interface HotPost {
  id: string
  title: string
  hotScore: number
  rank: number
  view_count?: number
}

export function useSearchData(open: boolean, query: string) {
  const { t, language } = useLanguage()
  const { userId, isLoggedIn, authChecked, accessToken } = useAuthSession()
  const [searchHistory, setSearchHistory] = useState<string[]>([])
  const [hotPosts, setHotPosts] = useState<HotPost[]>([])
  const [trendingSearches, setTrendingSearches] = useState<TrendingSearchItem[]>([])
  const [trendingLoading, setTrendingLoading] = useState(false)
  const [loading, setLoading] = useState(false)
  const [searchData, setSearchData] = useState<UnifiedSearchResponse | null>(null)
  const [searching, setSearching] = useState(false)
  const [isOffline, setIsOffline] = useState(false)
  const [searchFailed, setSearchFailed] = useState(false)
  const [selectedIndex, setSelectedIndex] = useState(-1)
  const [translatedTitles, setTranslatedTitles] = useState<Record<string, string>>({})
  const [translating, setTranslating] = useState(false)
  const abortControllerRef = useRef<AbortController | null>(null)

  // Flatten results for keyboard navigation
  const flatResults: UnifiedSearchResult[] = useMemo(
    () =>
      searchData
        ? [
            ...searchData.results.traders,
            ...(features.social ? searchData.results.posts : []),

            ...(features.social ? searchData.results.users : []),
            ...(features.social ? searchData.results.groups || [] : []),
          ]
        : [],
    [searchData]
  )

  // Load search history
  useEffect(() => {
    if (!authChecked) return
    const loadHistory = async () => {
      const history = await initializeHistory(userId ?? undefined)
      setSearchHistory(history)
    }
    loadHistory()
  }, [authChecked, userId, isLoggedIn])

  // Load trending searches (with module-level 5-min cache)
  const loadTrendingSearches = useCallback(async () => {
    if (!open) return
    if (_trendingCache && Date.now() - _trendingCache.ts < TRENDING_CACHE_TTL) {
      setTrendingSearches(_trendingCache.data)
      return
    }
    setTrendingLoading(true)
    try {
      const response = await fetch('/api/search?type=trending')
      if (response.ok) {
        const result = await response.json()
        const data = result.data || result
        const trending = data.trending || []
        const fallback: string[] = data.fallback || FALLBACK_TRENDING
        let items: TrendingSearchItem[]
        if (trending.length >= 3) {
          items = trending.slice(0, 8)
        } else {
          items = fallback.slice(0, 8).map((q: string, index: number) => ({
            query: q,
            searchCount: 100 - index * 10,
            rank: index + 1,
            category: 'general' as const,
          }))
        }
        _trendingCache = { data: items, ts: Date.now() }
        setTrendingSearches(items)
      }
    } catch (e) {
      logger.error('Failed to load trending searches:', e)
      const items = FALLBACK_TRENDING.map((q, index) => ({
        query: q,
        searchCount: 100 - index * 10,
        rank: index + 1,
        category: 'general' as const,
      }))
      setTrendingSearches(items)
    } finally {
      setTrendingLoading(false)
    }
  }, [open])

  // Load hot posts (only when social feature is enabled)
  const loadHotPosts = useCallback(async () => {
    if (!open || !features.social) return
    setLoading(true)
    try {
      const response = await fetch('/api/posts?sort_by=hot_score&sort_order=desc&limit=10&offset=0')
      if (!response.ok) return

      const result = await response.json()
      const posts = result.data?.posts
      if (Array.isArray(posts)) setHotPosts(mapHotPosts(posts, t('noTitle')))
    } catch (e) {
      logger.error('Failed to load hot posts:', e)
    } finally {
      setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- t is stable
  }, [open])

  useEffect(() => {
    loadTrendingSearches()
    loadHotPosts()
  }, [loadTrendingSearches, loadHotPosts])

  // Hot post title translation (requires auth — anonymous visitors got a 401 on every page)
  useEffect(() => {
    if (hotPosts.length === 0 || translating || !isLoggedIn || !accessToken) return

    const langKey = (id: string) => `${language}:${id}`

    // Use functional updater to read current translatedTitles without
    // including it in the dependency array (which caused extra re-fires
    // since the effect itself calls setTranslatedTitles).
    setTranslatedTitles((prev) => {
      const needsTranslation = hotPosts.some((post) => !prev[langKey(post.id)])
      if (!needsTranslation) return prev

      const isCJK = (text: string) => /[\u4e00-\u9fff\u3000-\u303f]/.test(text)
      const postsToTranslate = hotPosts.filter((post) => {
        if (prev[langKey(post.id)]) return false
        const titleIsCJK = isCJK(post.title)
        if (language === 'zh' && titleIsCJK) return false
        if (language === 'en' && !titleIsCJK) return false
        return true
      })

      if (postsToTranslate.length === 0) {
        const newTranslations = { ...prev }
        hotPosts.forEach((post) => {
          if (!newTranslations[langKey(post.id)]) newTranslations[langKey(post.id)] = post.title
        })
        return newTranslations
      }

      // Kick off async translation (outside updater)
      const doTranslate = async () => {
        setTranslating(true)
        try {
          const res = await fetch('/api/translate', {
            method: 'POST',
            // /api/translate uses requireAuth (Bearer header only) — logged-in
            // users 401'd without the Authorization header
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${accessToken}`,
              ...getCsrfHeaders(),
            },
            body: JSON.stringify({
              items: postsToTranslate.map((p) => ({
                id: p.id,
                text: p.title,
                contentType: 'post_title',
                contentId: p.id,
              })),
              targetLang: language === 'zh' ? 'zh' : 'en',
            }),
          })
          if (res.ok) {
            const json = await res.json()
            const results = json.data?.results || {}
            setTranslatedTitles((current) => {
              const updated = { ...current }
              postsToTranslate.forEach((post) => {
                if (results[post.id]?.translatedText)
                  updated[langKey(post.id)] = results[post.id].translatedText
              })
              hotPosts.forEach((post) => {
                if (!updated[langKey(post.id)]) updated[langKey(post.id)] = post.title
              })
              return updated
            })
          }
        } catch (e) {
          logger.error('Failed to translate hot posts:', e)
        } finally {
          setTranslating(false)
        }
      }
      doTranslate()
      return prev // return unchanged until async finishes
    })
  }, [language, hotPosts, translating, isLoggedIn, accessToken])

  // Unified search with debounce
  useEffect(() => {
    const trimmedQuery = query.trim()
    if (!open || trimmedQuery.length < 2) {
      setSearchData(null)
      setSearching(false)
      setSearchFailed(false)
      setSelectedIndex(-1)
      if (abortControllerRef.current) abortControllerRef.current.abort()
      return
    }

    const searchTimer = setTimeout(async () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setSearchData(null)
        setSearching(false)
        setIsOffline(true)
        return
      }
      setIsOffline(false)

      if (abortControllerRef.current) abortControllerRef.current.abort()

      const controller = new AbortController()
      abortControllerRef.current = controller
      setSearching(true)
      setSearchFailed(false)

      try {
        const response = await fetch(`/api/search?q=${encodeURIComponent(trimmedQuery)}&limit=10`, {
          signal: controller.signal,
        })
        if (!response.ok) throw new Error('Search failed')
        const json = await response.json()
        const data: UnifiedSearchResponse = json.data || json
        if (!controller.signal.aborted) {
          setSearchData(data)
          setSelectedIndex(-1)
        }
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return
        logger.error('Search error:', error)
        // Without this the dropdown kept showing the previous query's results
        // as if they matched the new one.
        if (!controller.signal.aborted) {
          setSearchData(null)
          setSearchFailed(true)
        }
      } finally {
        if (!controller.signal.aborted) setSearching(false)
      }
    }, 150)

    return () => {
      clearTimeout(searchTimer)
      if (abortControllerRef.current) abortControllerRef.current.abort()
    }
  }, [query, open])

  const saveToHistory = useCallback(
    async (searchQuery: string) => {
      if (!searchQuery.trim()) return
      const newHistory = await addToHistory(searchQuery, userId ?? undefined)
      setSearchHistory(newHistory)
    },
    [userId]
  )

  const handleDeleteHistory = async (term: string, e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const newHistory = await removeFromHistory(term, userId ?? undefined)
    setSearchHistory(newHistory)
  }

  const handleClearAllHistory = async (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    await clearHistory(userId ?? undefined)
    setSearchHistory([])
  }

  return {
    language,
    t,
    searchHistory,
    hotPosts,
    trendingSearches,
    trendingLoading,
    loading,
    searchData,
    searching,
    isOffline,
    searchFailed,
    selectedIndex,
    setSelectedIndex,
    translatedTitles,
    flatResults,
    saveToHistory,
    handleDeleteHistory,
    handleClearAllHistory,
  }
}
