import HashtagPage from '../page'

const mockGetPostsByHashtag = jest.fn()
const mockNotFound = jest.fn(() => {
  throw new Error('NEXT_NOT_FOUND')
})
const mockAdmin = { tag: 'admin-client' }

jest.mock('next/navigation', () => ({
  notFound: () => mockNotFound(),
}))
jest.mock('@/lib/supabase/server', () => ({
  getSupabaseAdmin: () => mockAdmin,
}))
jest.mock('@/lib/data/hashtags', () => ({
  getPostsByHashtag: (...args: unknown[]) => mockGetPostsByHashtag(...args),
}))
jest.mock('../HashtagClient', () => ({
  __esModule: true,
  default: () => null,
}))

const params = (tag: string) => ({ params: Promise.resolve({ tag }) })

describe('/hashtag/[tag] existence (#827)', () => {
  beforeEach(() => {
    mockGetPostsByHashtag.mockReset()
    mockNotFound.mockClear()
  })

  it('returns a real 404 when the topic has no publicly readable post', async () => {
    mockGetPostsByHashtag.mockResolvedValue({ posts: [], total: 0 })

    await expect(HashtagPage(params('nosuchtopic'))).rejects.toThrow('NEXT_NOT_FOUND')
    expect(mockNotFound).toHaveBeenCalledTimes(1)
    expect(mockGetPostsByHashtag).toHaveBeenCalledWith(
      mockAdmin,
      'nosuchtopic',
      expect.objectContaining({ limit: expect.any(Number) })
    )
  })

  it('renders the topic feed when at least one public post carries the tag', async () => {
    mockGetPostsByHashtag.mockResolvedValue({ posts: [{ id: 'p1' }], total: 1 })

    const element = await HashtagPage(params('btc'))
    expect(mockNotFound).not.toHaveBeenCalled()
    expect(element.props).toEqual({ tag: 'btc' })
  })

  it('looks the topic up by its decoded text', async () => {
    mockGetPostsByHashtag.mockResolvedValue({ posts: [{ id: 'p1' }], total: 1 })

    await HashtagPage(params(encodeURIComponent('比特币')))
    expect(mockGetPostsByHashtag.mock.calls[0][1]).toBe('比特币')
  })
})
