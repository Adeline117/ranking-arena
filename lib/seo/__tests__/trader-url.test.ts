import { traderCanonicalPath, traderProfilePath } from '../trader-url'

describe('traderCanonicalPath', () => {
  it('is the exchange-local id plus the platform', () => {
    expect(traderCanonicalPath({ sourceTraderId: '3355', source: 'okx_futures' })).toBe(
      '/trader/3355?platform=okx_futures'
    )
    expect(traderCanonicalPath({ sourceTraderId: '0xAbC', source: 'hyperliquid' })).toBe(
      '/trader/0xAbC?platform=hyperliquid'
    )
  })

  it('does not depend on the display handle', () => {
    const named = { handle: 'Top_Trader.1', sourceTraderId: '3355', source: 'okx_futures' }
    const renamed = { ...named, handle: 'Someone Else' }
    expect(traderCanonicalPath(named)).toBe(traderCanonicalPath(renamed))
  })

  it('keeps an underscore id intact (bingx account ids, #711)', () => {
    // "{uid}_{apiIdentity}": the underscore is URL-safe and is part of the id.
    // The page route and the sitemap both use this path, and the page reads
    // the id back with decodeURIComponent, so the round trip must be exact.
    const id = '1316650541126967299_1413302534032539651'
    const path = traderCanonicalPath({ sourceTraderId: id, source: 'bingx_futures' })
    expect(path).toBe('/trader/1316650541126967299_1413302534032539651?platform=bingx_futures')
    const url = new URL(path, 'https://www.arenafi.org')
    expect(decodeURIComponent(url.pathname.split('/')[2])).toBe(id)
    expect(url.searchParams.get('platform')).toBe('bingx_futures')
  })

  it('encodes ids that are not path-safe', () => {
    expect(traderCanonicalPath({ sourceTraderId: 'a/b c', source: 'gmx' })).toBe(
      '/trader/a%2Fb%20c?platform=gmx'
    )
  })
})

describe('traderProfilePath', () => {
  it('encodes both the id and the platform', () => {
    expect(traderProfilePath('a/b c', 'x&y=z')).toBe('/trader/a%2Fb%20c?platform=x%26y%3Dz')
  })

  it('drops the platform query when there is no source', () => {
    expect(traderProfilePath('3355')).toBe('/trader/3355')
    expect(traderProfilePath('3355', null)).toBe('/trader/3355')
    expect(traderProfilePath('3355', '')).toBe('/trader/3355')
  })

  it('is the canonical path when the source is known', () => {
    expect(traderProfilePath('3355', 'okx_futures')).toBe(
      traderCanonicalPath({ sourceTraderId: '3355', source: 'okx_futures' })
    )
  })
})
