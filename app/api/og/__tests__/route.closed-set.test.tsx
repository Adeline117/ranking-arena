/**
 * The generic site card draws a card from a closed set written in the
 * repository, and nothing a caller writes into the URL.
 *
 * Before this, the route painted `title`, `subtitle` and three label/value
 * "stat" pairs straight from query parameters, so anyone could mint an
 * arenafi.org image saying "Fake Trader #1 · ROI 99999%". Only the rate
 * limiter and the image renderer are faked; the article list is the real one.
 */
import React from 'react'

let mockImageTree: React.ReactNode = null

jest.mock('next/og', () => ({
  ImageResponse: jest.fn().mockImplementation((element: React.ReactNode, init: unknown) => {
    mockImageTree = element
    return { element, init, status: 200 }
  }),
}))

const mockFeatures = { social: true, claim: true, checkout: true }
jest.mock('@/lib/features', () => ({
  get features() {
    return mockFeatures
  },
}))

jest.mock('@/lib/api', () => ({
  checkRateLimit: jest.fn(async () => null),
  RateLimitPresets: { public: {} },
}))

import { ImageResponse } from 'next/og'
import { GET } from '../route'
import { ARTICLES } from '@/app/(app)/learn/articles'

type ElementProps = { children?: React.ReactNode }

function collectText(node: React.ReactNode, found: string[] = []) {
  if (Array.isArray(node)) {
    for (const child of node) collectText(child, found)
    return found
  }
  if (typeof node === 'string' || typeof node === 'number') {
    found.push(String(node))
    return found
  }
  if (React.isValidElement(node)) collectText((node.props as ElementProps).children, found)
  return found
}

function get(query: string) {
  const url = new URL(`https://arenafi.org/api/og${query ? `?${query}` : ''}`)
  return GET({ url: url.toString(), nextUrl: url } as never) as Promise<Response>
}

const FORGED =
  'title=Fake%20Trader%20%231&subtitle=ROI%2099999%25&s1l=Rank&s1v=1&s2l=ROI&s2v=99999%25' +
  '&s3l=Score&s3v=100&author=fakeauthor&avatar=data:image/png;base64,AAAA'
const FORGED_WORDS = ['Fake', '99999', 'fakeauthor']
const FORGED_CELLS = ['Rank', 'ROI', 'Score', '1', '100']
const SITE_TEXT = ['Arena', 'Crypto Trader Leaderboard', 'Arena', 'arenafi.org']

function expectNoForgedText(text: string[]) {
  const joined = text.join('|')
  for (const word of FORGED_WORDS) expect(joined).not.toContain(word)
  for (const cell of FORGED_CELLS) expect(text).not.toContain(cell)
}

/** No <img> anywhere: the card never draws a caller-supplied avatar. */
function hasImage(node: React.ReactNode): boolean {
  if (Array.isArray(node)) return node.some(hasImage)
  if (!React.isValidElement(node)) return false
  return node.type === 'img' || hasImage((node.props as ElementProps).children)
}

describe('/api/og draws a card from the closed set, not the URL', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockImageTree = null
  })

  it('audit request (fake title, subtitle and stat cells, no type) gets the site card with none of it', async () => {
    const response = await get(FORGED)

    expect(response.status).toBe(200)
    const text = collectText(mockImageTree)
    expect(text).toEqual(SITE_TEXT)
    expectNoForgedText(text)
    expect(hasImage(mockImageTree)).toBe(false)
  })

  it('no parameters: the site card', async () => {
    const response = await get('')

    expect(response.status).toBe(200)
    expect(collectText(mockImageTree)).toEqual(SITE_TEXT)
  })

  it('type=site: the site card', async () => {
    await get('type=site')

    expect(collectText(mockImageTree)).toEqual(SITE_TEXT)
  })

  it.each(['trader', 'default', 'x', ''])('unknown type=%s gets 404 and no image', async (type) => {
    const response = await get(`type=${type}&${FORGED}`)

    expect(response.status).toBe(404)
    expect(ImageResponse).not.toHaveBeenCalled()
    expect(response.headers.get('Cache-Control')).toContain('no-store')
  })

  it('type=learn with a slug that is not an article gets 404 and no image', async () => {
    const response = await get(`type=learn&slug=fake-article&${FORGED}`)

    expect(response.status).toBe(404)
    expect(ImageResponse).not.toHaveBeenCalled()
    expect(response.headers.get('Cache-Control')).toContain('no-store')
  })

  it('type=learn with a real slug draws the title from the article list, not the URL', async () => {
    const article = ARTICLES[0]

    const response = await get(`type=learn&slug=${article.slug}&${FORGED}`)

    expect(response.status).toBe(200)
    const text = collectText(mockImageTree)
    expect(text).toEqual([article.title.en, 'Arena Learn', 'Arena', 'arenafi.org'])
    expectNoForgedText(text)
  })

  it('type=learn without a slug draws the Learn index card', async () => {
    await get(`type=learn&${FORGED}`)

    expect(collectText(mockImageTree)).toEqual(['Learn', 'Arena Learn', 'Arena', 'arenafi.org'])
  })

  it('type=claim is a 404 with no image while claim is off', async () => {
    mockFeatures.claim = false
    try {
      const response = await get('type=claim')
      expect(response.status).toBe(404)
      expect(ImageResponse).not.toHaveBeenCalled()
    } finally {
      mockFeatures.claim = true
    }
  })

  it('type=claim draws the claim card written in the route', async () => {
    await get(`type=claim&${FORGED}`)

    expect(collectText(mockImageTree)).toEqual([
      'Claim Your Trader Profile',
      'Verify ownership and take control',
      'Arena',
      'arenafi.org',
    ])
  })

  it.each(['post', 'group', 'hashtag', 'user'])(
    'social type=%s is not in the set: 404 and no image',
    async (type) => {
      const response = await get(`type=${type}&id=1&${FORGED}`)

      expect(response.status).toBe(404)
      expect(ImageResponse).not.toHaveBeenCalled()
    }
  )

  it('keeps the cache header on a drawn card', async () => {
    await get('')

    const init = (ImageResponse as unknown as jest.Mock).mock.calls[0][1] as {
      headers: Record<string, string>
    }
    expect(init.headers['Cache-Control']).toBe(
      'public, s-maxage=3600, stale-while-revalidate=86400'
    )
  })
})
