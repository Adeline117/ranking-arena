import React from 'react'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const getSession = jest.fn()
const from = jest.fn()

jest.mock('@/lib/hooks/useDeferredKey', () => ({ useDeferredKey: () => true }))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ language: 'zh', t: (key: string) => key }),
}))
jest.mock('@/lib/supabase/client', () => ({
  supabase: { auth: { getSession: () => getSession() }, from: (...a: unknown[]) => from(...a) },
}))
jest.mock('@/lib/api/client', () => ({ getCsrfHeaders: () => ({}) }))

import HotDiscussions from '../HotDiscussions'

const POST = {
  id: 'p1',
  title: 'Original title',
  content: 'Original body',
  like_count: 3,
  comment_count: 1,
  created_at: '2026-12-15T00:00:00Z',
  author_handle: 'alice',
  author_avatar_url: null,
}

function json(body: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 500, json: async () => body } as Response
}

function renderCard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <HotDiscussions limit={1} />
    </QueryClientProvider>
  )
}

function translateCalls(): unknown[][] {
  return (global.fetch as jest.Mock).mock.calls.filter(([url]) => url === '/api/translate')
}

describe('HotDiscussions translations', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    global.fetch = jest.fn(async (url: string) => {
      if (url.startsWith('/api/posts')) return json({ posts: [POST] })
      if (url === '/api/translate') {
        return json({
          success: true,
          data: { results: { 't-p1': { translatedText: '译后标题', cached: true } } },
        })
      }
      throw new Error(`unexpected ${url}`)
    }) as jest.Mock
  })

  it('shows the translation returned by /api/translate for a signed-in viewer', async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: 'tok' } } })

    renderCard()

    expect(await screen.findByText('译后标题')).toBeInTheDocument()
    expect(screen.getByText('hotTranslatedBadge')).toBeInTheDocument()
    const [[, init]] = translateCalls() as [[string, RequestInit]]
    expect(JSON.parse(String(init.body))).toMatchObject({
      targetLang: 'zh',
      items: [
        { id: 't-p1', text: 'Original title', contentType: 'post_title', contentId: 'p1' },
        { id: 'c-p1', text: 'Original body', contentType: 'post_content', contentId: 'p1' },
      ],
    })
    // The cache is read only through the route, which checks the content hash.
    expect(from).not.toHaveBeenCalled()
  })

  it('does not mark a post as translated when the route echoes the original text', async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: 'tok' } } })
    ;(global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (url.startsWith('/api/posts')) return json({ posts: [POST] })
      return json({
        success: true,
        data: {
          results: {
            't-p1': { translatedText: 'Original title', cached: true },
            'c-p1': { translatedText: 'Original body', cached: true },
          },
        },
      })
    })

    renderCard()

    expect(await screen.findByText('Original title')).toBeInTheDocument()
    expect(translateCalls()).toHaveLength(1)
    expect(screen.queryByText('hotTranslatedBadge')).not.toBeInTheDocument()
  })

  it('shows the original text and sends no translation request when signed out', async () => {
    getSession.mockResolvedValue({ data: { session: null } })

    renderCard()

    expect(await screen.findByText('Original title')).toBeInTheDocument()
    expect(translateCalls()).toHaveLength(0)
    expect(from).not.toHaveBeenCalled()
  })

  it('shows the original text when the translation request fails', async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: 'tok' } } })
    ;(global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (url.startsWith('/api/posts')) return json({ posts: [POST] })
      throw new Error('network down')
    })

    renderCard()

    expect(await screen.findByText('Original title')).toBeInTheDocument()
    expect(screen.queryByText('hotTranslatedBadge')).not.toBeInTheDocument()
  })
})
