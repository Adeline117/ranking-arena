import { isActivePath } from '../MobileBottomNav'

describe('MobileBottomNav "Me" active state (#1534)', () => {
  it('highlights Me on the viewer own profile and settings only', () => {
    expect(isActivePath('/u/alice', '/u/alice')).toBe(true)
    expect(isActivePath('/u/alice', '/u/Alice/posts')).toBe(true)
    expect(isActivePath('/u/%E5%B0%8F%E6%98%8E', '/u/小明')).toBe(true)
    expect(isActivePath('/u/alice', '/settings')).toBe(true)
    expect(isActivePath('/u/alice', '/u/bob')).toBe(false)
    expect(isActivePath('/u/alice', '/u/alicebob')).toBe(false)
  })

  it('does not highlight Me on someone else profile when signed out', () => {
    expect(isActivePath('/settings', '/u/defichad')).toBe(false)
    expect(isActivePath('/settings', '/settings/linked-accounts')).toBe(true)
  })

  it('keeps the other tabs unchanged', () => {
    expect(isActivePath('/', '/')).toBe(true)
    expect(isActivePath('/', '/rankings/weekly')).toBe(true)
    expect(isActivePath('/hot', '/hot')).toBe(true)
    expect(isActivePath('/groups', '/u/alice')).toBe(false)
  })
})
