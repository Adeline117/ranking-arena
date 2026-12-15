import {
  activeBanExpiryOrFilter,
  isBanned,
  isMuted,
  notBannedOrFilter,
} from '@/lib/moderation/ban-state'

const NOW = Date.parse('2026-12-15T12:00:00.000Z')
const PAST = '2026-12-15T11:59:59.000Z'
const FUTURE = '2026-12-22T12:00:00.000Z'

describe('isBanned', () => {
  it('treats an expired temporary ban as lifted even though banned_at is still set', () => {
    expect(isBanned({ banned_at: '2026-12-08T12:00:00.000Z', ban_expires_at: PAST }, NOW)).toBe(
      false
    )
  })

  it('keeps an active temporary ban', () => {
    expect(isBanned({ banned_at: '2026-12-15T00:00:00.000Z', ban_expires_at: FUTURE }, NOW)).toBe(
      true
    )
  })

  it('keeps a permanent ban (no expiry) banned', () => {
    expect(isBanned({ banned_at: '2026-01-01T00:00:00.000Z', ban_expires_at: null }, NOW)).toBe(
      true
    )
  })

  it('reports no ban when nothing is set', () => {
    expect(isBanned({ banned_at: null, ban_expires_at: null, is_banned: false }, NOW)).toBe(false)
    expect(isBanned({ banned_at: null, ban_expires_at: null }, NOW)).toBe(false)
  })

  it('ignores a leftover expiry when no ban flag is set', () => {
    expect(isBanned({ banned_at: null, ban_expires_at: FUTURE, is_banned: false }, NOW)).toBe(false)
  })

  it('honours the legacy is_banned flag with the same expiry rule', () => {
    expect(isBanned({ banned_at: null, is_banned: true, ban_expires_at: null }, NOW)).toBe(true)
    expect(isBanned({ banned_at: null, is_banned: true, ban_expires_at: FUTURE }, NOW)).toBe(true)
    expect(isBanned({ banned_at: null, is_banned: true, ban_expires_at: PAST }, NOW)).toBe(false)
  })

  it('treats the exact expiry instant as lifted', () => {
    expect(isBanned({ banned_at: PAST, ban_expires_at: new Date(NOW).toISOString() }, NOW)).toBe(
      false
    )
  })

  it('accepts a Date for now', () => {
    expect(isBanned({ banned_at: PAST, ban_expires_at: FUTURE }, new Date(NOW))).toBe(true)
  })

  it('fails closed on an unparseable expiry or clock', () => {
    expect(isBanned({ banned_at: PAST, ban_expires_at: 'not-a-date' }, NOW)).toBe(true)
    expect(isBanned({ banned_at: PAST, ban_expires_at: PAST }, Number.NaN)).toBe(true)
  })
})

describe('isMuted', () => {
  it('is muted until muted_until passes', () => {
    expect(isMuted({ muted_until: FUTURE }, NOW)).toBe(true)
    expect(isMuted({ muted_until: PAST }, NOW)).toBe(false)
  })

  it('is not muted without a mute', () => {
    expect(isMuted({ muted_until: null }, NOW)).toBe(false)
    expect(isMuted({ muted_until: undefined }, NOW)).toBe(false)
  })

  it('fails closed on an unparseable timestamp', () => {
    expect(isMuted({ muted_until: 'garbage' }, NOW)).toBe(true)
  })
})

describe('PostgREST filters', () => {
  it('builds the not-banned and active-ban expiry filters', () => {
    const iso = '2026-12-15T12:00:00.000Z'
    expect(notBannedOrFilter(iso)).toBe(`banned_at.is.null,ban_expires_at.lte.${iso}`)
    expect(activeBanExpiryOrFilter(iso)).toBe(`ban_expires_at.is.null,ban_expires_at.gt.${iso}`)
  })
})
