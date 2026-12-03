import HashtagPage from '../page'

const mockProbePublicHashtag = jest.fn()
const mockNotFound = jest.fn(() => {
  throw new Error('NEXT_NOT_FOUND')
})
const mockAdmin = { tag: 'admin-client' }
let mockRequestHeaders = new Headers()

jest.mock('next/navigation', () => ({
  notFound: () => mockNotFound(),
}))
jest.mock('next/headers', () => ({
  headers: async () => mockRequestHeaders,
}))
jest.mock('@/lib/supabase/server', () => ({
  getSupabaseAdmin: () => mockAdmin,
}))
jest.mock('@/lib/data/hashtags', () => ({
  probePublicHashtag: (...args: unknown[]) => mockProbePublicHashtag(...args),
}))
jest.mock('../HashtagClient', () => ({
  __esModule: true,
  default: () => null,
}))

const params = (tag: string) => ({ params: Promise.resolve({ tag }) })

describe('/hashtag/[tag] existence (#827)', () => {
  beforeEach(() => {
    mockProbePublicHashtag.mockReset()
    mockNotFound.mockClear()
    mockRequestHeaders = new Headers()
  })

  it('renders not-found when the topic has no publicly readable post', async () => {
    mockProbePublicHashtag.mockResolvedValue('missing')

    await expect(HashtagPage(params('nosuchtopic'))).rejects.toThrow('NEXT_NOT_FOUND')
    expect(mockNotFound).toHaveBeenCalledTimes(1)
    expect(mockProbePublicHashtag).toHaveBeenCalledWith(
      mockAdmin,
      'nosuchtopic',
      expect.objectContaining({ limit: expect.any(Number) })
    )
  })

  it('renders the topic feed when at least one public post carries the tag', async () => {
    mockProbePublicHashtag.mockResolvedValue('exists')

    const element = await HashtagPage(params('btc'))
    expect(mockNotFound).not.toHaveBeenCalled()
    expect(element.props).toEqual({ tag: 'btc' })
  })

  it('looks the topic up by its decoded text', async () => {
    mockProbePublicHashtag.mockResolvedValue('exists')

    await HashtagPage(params(encodeURIComponent('比特币')))
    expect(mockProbePublicHashtag.mock.calls[0][1]).toBe('比特币')
  })

  it('does not 404 a topic when the lookup itself failed', async () => {
    mockProbePublicHashtag.mockResolvedValue('unknown')

    const element = await HashtagPage(params('btc'))
    expect(mockNotFound).not.toHaveBeenCalled()
    expect(element.props).toEqual({ tag: 'btc' })
  })
})

describe('/hashtag/[tag] proxy verdict (#846)', () => {
  beforeEach(() => {
    mockProbePublicHashtag.mockReset()
    mockNotFound.mockClear()
  })

  it.each(['exists', 'unknown'])(
    'does not repeat the probe when the proxy already answered "%s"',
    async (verdict) => {
      mockRequestHeaders = new Headers({ 'x-arena-hashtag-probe': verdict })

      const element = await HashtagPage(params('btc'))
      expect(mockProbePublicHashtag).not.toHaveBeenCalled()
      expect(mockNotFound).not.toHaveBeenCalled()
      expect(element.props).toEqual({ tag: 'btc' })
    }
  )

  it('probes itself when the header is absent or not a known verdict', async () => {
    mockRequestHeaders = new Headers({ 'x-arena-hashtag-probe': 'yes-trust-me' })
    mockProbePublicHashtag.mockResolvedValue('missing')

    await expect(HashtagPage(params('nosuchtopic'))).rejects.toThrow('NEXT_NOT_FOUND')
    expect(mockProbePublicHashtag).toHaveBeenCalledTimes(1)
  })
})
