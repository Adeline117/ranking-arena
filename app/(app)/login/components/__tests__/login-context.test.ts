import { loginContextKey, readLoginReturnParam } from '../login-context'

describe('loginContextKey', () => {
  it('maps gated routes to a context hint', () => {
    expect(loginContextKey('/compare')).toBe('loginContextCompare')
    expect(loginContextKey('/compare?ids=a,b')).toBe('loginContextCompare')
    expect(loginContextKey('/messages/abc')).toBe('loginContextMessages')
    expect(loginContextKey('/inbox')).toBe('loginContextMessages')
    expect(loginContextKey('/channels/x')).toBe('loginContextChannels')
    expect(loginContextKey('/notifications')).toBe('loginContextNotifications')
  })

  it('returns null for unknown, prefix look-alikes and external paths', () => {
    expect(loginContextKey('/')).toBeNull()
    expect(loginContextKey('/compare-old')).toBeNull()
    expect(loginContextKey('//evil.com/compare')).toBeNull()
    expect(loginContextKey('https://evil.com/compare')).toBeNull()
    expect(loginContextKey(null)).toBeNull()
  })
})

describe('readLoginReturnParam', () => {
  it('accepts both returnUrl and legacy redirect', () => {
    expect(readLoginReturnParam(new URLSearchParams('returnUrl=%2Fcompare'))).toBe('/compare')
    expect(readLoginReturnParam(new URLSearchParams('redirect=%2Finbox'))).toBe('/inbox')
    expect(readLoginReturnParam(new URLSearchParams(''))).toBeNull()
  })
})
