import {
  HASHTAG_PROBE_HEADER,
  gateHashtagPage,
  hashtagPageTag,
  type PublicHashtagProbe,
} from '../page-existence'

function request(
  pathname: string,
  init: { method?: string; headers?: Record<string, string> } = {}
) {
  return {
    method: init.method ?? 'GET',
    headers: new Headers({ accept: 'text/html', ...init.headers }),
    nextUrl: { pathname },
  }
}

describe('hashtagPageTag', () => {
  it('matches only the topic page and decodes the tag', () => {
    expect(hashtagPageTag('/hashtag/btc')).toBe('btc')
    expect(hashtagPageTag('/hashtag/btc/')).toBe('btc')
    expect(hashtagPageTag(`/hashtag/${encodeURIComponent('比特币')}`)).toBe('比特币')
    expect(hashtagPageTag('/hashtag/%E0%A4%A')).toBe('%E0%A4%A')

    expect(hashtagPageTag('/hashtag')).toBeNull()
    expect(hashtagPageTag('/hashtag/btc/extra')).toBeNull()
    expect(hashtagPageTag('/api/hashtags/btc')).toBeNull()
    expect(hashtagPageTag('/trader/btc')).toBeNull()
  })
})

describe('gateHashtagPage (#846: real 404 before streaming starts)', () => {
  it('ignores every other path without probing', async () => {
    const probe = jest.fn()
    expect(await gateHashtagPage(request('/rankings'), probe)).toBeNull()
    expect(await gateHashtagPage(request('/api/hashtags/btc'), probe)).toBeNull()
    expect(probe).not.toHaveBeenCalled()
  })

  it('answers not-found for a document request to a topic with no public post', async () => {
    const probe = jest.fn().mockResolvedValue('missing')
    expect(await gateHashtagPage(request('/hashtag/nosuchtopic'), probe)).toEqual({
      notFound: true,
    })
    expect(probe).toHaveBeenCalledWith('nosuchtopic')
  })

  it.each<PublicHashtagProbe>(['exists', 'unknown'])(
    'passes "%s" through and forwards the verdict to the page',
    async (verdict) => {
      const probe = jest.fn().mockResolvedValue(verdict)
      const gate = await gateHashtagPage(request('/hashtag/btc'), probe)

      expect(gate?.notFound).toBe(false)
      if (!gate || gate.notFound) throw new Error('expected pass-through')
      expect(gate.requestHeaders.get(HASHTAG_PROBE_HEADER)).toBe(verdict)
      // The rest of the request is untouched.
      expect(gate.requestHeaders.get('accept')).toBe('text/html')
    }
  )

  it('never trusts a verdict header sent by the client', async () => {
    const probe = jest.fn().mockResolvedValue('missing')
    const spoofed = { [HASHTAG_PROBE_HEADER]: 'exists' }

    expect(
      await gateHashtagPage(request('/hashtag/nosuchtopic', { headers: spoofed }), probe)
    ).toEqual({ notFound: true })

    // Client-side navigation: not probed here, but the spoofed header is gone
    // so the page runs its own probe.
    const rsc = await gateHashtagPage(
      request('/hashtag/nosuchtopic', { headers: { ...spoofed, rsc: '1' } }),
      probe
    )
    if (!rsc || rsc.notFound) throw new Error('expected pass-through')
    expect(rsc.requestHeaders.has(HASHTAG_PROBE_HEADER)).toBe(false)
  })

  it('does not probe client-side navigations, prefetches or non-GET requests', async () => {
    const probe = jest.fn().mockResolvedValue('missing')

    for (const req of [
      request('/hashtag/btc', { headers: { rsc: '1' } }),
      request('/hashtag/btc', { headers: { rsc: '1', 'next-router-prefetch': '1' } }),
      request('/hashtag/btc', { method: 'POST' }),
    ]) {
      const gate = await gateHashtagPage(req, probe)
      expect(gate?.notFound).toBe(false)
    }
    expect(probe).not.toHaveBeenCalled()
  })

  it('fails open when the probe throws', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const probe = jest.fn().mockRejectedValue(new Error('db down'))

    const gate = await gateHashtagPage(request('/hashtag/btc'), probe)
    if (!gate || gate.notFound) throw new Error('expected pass-through')
    expect(gate.requestHeaders.get(HASHTAG_PROBE_HEADER)).toBe('unknown')
    warn.mockRestore()
  })

  it('is bounded: a probe slower than the budget passes through as unknown', async () => {
    jest.useFakeTimers()
    try {
      const probe = jest.fn(() => new Promise<PublicHashtagProbe>(() => {}))
      const pending = gateHashtagPage(request('/hashtag/btc'), probe, 50)
      await jest.advanceTimersByTimeAsync(51)

      const gate = await pending
      if (!gate || gate.notFound) throw new Error('expected pass-through')
      expect(gate.requestHeaders.get(HASHTAG_PROBE_HEADER)).toBe('unknown')
    } finally {
      jest.useRealTimers()
    }
  })
})
