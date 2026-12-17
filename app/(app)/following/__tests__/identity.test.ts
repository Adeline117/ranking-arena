import {
  followItemHref,
  followItemMatches,
  followItemName,
  followItemIdentity,
  removeFollowItemByIdentity,
  restoreFollowItem,
} from '../identity'

describe('following composite UI identity', () => {
  const bybit = {
    id: 'shared-id',
    identity_key: 'trader:source:bybit:shared-id',
    type: 'trader' as const,
    source: 'bybit',
    platform: 'bybit',
    handle: 'Bybit trader',
  }
  const binance = {
    id: 'shared-id',
    identity_key: 'trader:source:binance_futures:shared-id',
    type: 'trader' as const,
    source: 'binance_futures',
    platform: 'binance_futures',
    handle: 'Binance trader',
  }

  it('removes only the selected source when raw trader ids collide', () => {
    expect(followItemIdentity(bybit)).not.toBe(followItemIdentity(binance))
    expect(removeFollowItemByIdentity([bybit, binance], bybit)).toEqual([binance])
  })

  it('builds the canonical platform query for trader details', () => {
    // The trader's id, not its display handle (#1323).
    expect(followItemHref(binance)).toBe('/trader/shared-id?platform=binance_futures')
    expect(followItemHref(bybit)).toBe('/trader/shared-id?platform=bybit')
  })

  it('keeps an unresolved legacy edge removable without routing it to a guessed platform', () => {
    const legacy = {
      id: 'legacy-id',
      identity_key: 'trader:legacy-null:legacy-id',
      type: 'trader' as const,
      source: null,
      handle: 'legacy-id',
    }
    expect(followItemIdentity(legacy)).toBe('trader:legacy-null:legacy-id')
    expect(followItemHref(legacy)).toBeNull()
    expect(removeFollowItemByIdentity([legacy, bybit], legacy)).toEqual([bybit])
  })

  describe('restoreFollowItem (undo one optimistic unfollow)', () => {
    const gate = { ...bybit, id: 'g', identity_key: 'trader:source:gate:g', source: 'gate' }

    it('puts the item back at its original index', () => {
      const after = removeFollowItemByIdentity([bybit, gate, binance], gate)
      expect(restoreFollowItem(after, gate, 1)).toEqual([bybit, gate, binance])
    })

    it('keeps rows that arrived while the request was in flight', () => {
      const appended = { ...bybit, id: 'n', identity_key: 'trader:source:okx:n', source: 'okx' }
      const current = [bybit, binance, appended]
      expect(restoreFollowItem(current, gate, 1)).toEqual([bybit, gate, binance, appended])
    })

    it('appends when the original index is past the end of a shorter list', () => {
      expect(restoreFollowItem([bybit], gate, 5)).toEqual([bybit, gate])
    })

    it('does not duplicate an item a refetch already brought back', () => {
      const current = [gate, bybit]
      expect(restoreFollowItem(current, gate, 1)).toBe(current)
    })
  })
})

describe('followItemName (#1520)', () => {
  it('shows a followed trader the way the rankings do', () => {
    expect(
      followItemName({
        id: '1020034',
        type: 'trader',
        source: 'kucoin',
        handle: 'ama***@gmail.com',
      })
    ).toBe('KuCoin #020034')
    expect(followItemName({ id: 't1', type: 'trader', source: 'bybit', handle: 'Whale' })).toBe(
      'Whale'
    )
  })

  it('keeps an Arena user handle as written', () => {
    expect(followItemName({ id: 'u1', type: 'user', handle: 'ama_trader' })).toBe('ama_trader')
  })
})

describe('followItemMatches (#1552)', () => {
  const masked = {
    id: '123451',
    type: 'trader' as const,
    source: 'mexc',
    handle: 'ama***@gmail.com',
  }

  it('finds a trader by the name the row shows', () => {
    expect(followItemMatches(masked, 'mexc #1234')).toBe(true)
  })

  it('does not match the hidden masked name', () => {
    expect(followItemMatches(masked, '@gmail')).toBe(false)
  })

  it('finds a trader by id', () => {
    expect(followItemMatches(masked, '23451')).toBe(true)
  })

  it('still matches a real nickname and an Arena user handle', () => {
    expect(
      followItemMatches({ id: 'w1', type: 'trader', source: 'bybit', handle: 'WhaleKing' }, 'whale')
    ).toBe(true)
    expect(followItemMatches({ id: 'u1', type: 'user', handle: 'ama_trader' }, 'AMA')).toBe(true)
    expect(followItemMatches({ id: 'u1', type: 'user', handle: 'ama_trader' }, 'zzz')).toBe(false)
  })
})
