const mockFeatures = { social: false, claim: false, checkout: false }
jest.mock('@/lib/features', () => ({
  get features() {
    return mockFeatures
  },
}))

import { isLaunchScopeClosedPage, launchScopeClosedAction } from '../launch-scope-routes'

describe('isLaunchScopeClosedPage', () => {
  beforeEach(() => {
    mockFeatures.social = false
    mockFeatures.claim = false
  })

  it.each([
    '/hot',
    '/groups',
    '/groups/abc/manage',
    '/post/123',
    '/hashtag/btc',
    '/channels/1',
    '/favorites',
    '/messages/42',
    '/my-posts',
  ])('closes the social page %s while social is off', (path) => {
    expect(isLaunchScopeClosedPage(path)).toBe(true)
  })

  it.each(['/claim', '/trader/authorize', '/settings/linked-accounts'])(
    'closes the claim page %s while claim is off',
    (path) => {
      expect(isLaunchScopeClosedPage(path)).toBe(true)
    }
  )

  it.each(['/cl%61im', '/%68ot', '/groups%2Fabc', '/trader/%61uthorize'])(
    'closes the percent-encoded spelling %s',
    (path) => {
      expect(isLaunchScopeClosedPage(path)).toBe(true)
    }
  )

  it('matches a path that does not decode as written', () => {
    expect(isLaunchScopeClosedPage('/claim/%E0%A4%A')).toBe(true)
    expect(isLaunchScopeClosedPage('/%E0%A4%A')).toBe(false)
  })

  it.each([
    '/',
    '/inbox',
    '/pricing',
    '/settings',
    '/trader/abc',
    '/following',
    '/watchlist',
    '/u/someone',
    '/hotel',
    '/posts',
    '/claims',
    '/api/posts',
    '/api/traders/claim',
  ])('leaves %s alone', (path) => {
    expect(isLaunchScopeClosedPage(path)).toBe(false)
  })

  it('reopens social pages when social is on, without touching claim', () => {
    mockFeatures.social = true
    expect(isLaunchScopeClosedPage('/hot')).toBe(false)
    expect(isLaunchScopeClosedPage('/groups/abc')).toBe(false)
    expect(isLaunchScopeClosedPage('/claim')).toBe(true)
  })

  it('reopens claim pages when claim is on, without touching social', () => {
    mockFeatures.claim = true
    expect(isLaunchScopeClosedPage('/claim')).toBe(false)
    expect(isLaunchScopeClosedPage('/settings/linked-accounts')).toBe(false)
    expect(isLaunchScopeClosedPage('/hot')).toBe(true)
  })

  it('sends social pages home and answers 404 for claim pages', () => {
    expect(launchScopeClosedAction('/hot')).toBe('redirect-home')
    expect(launchScopeClosedAction('/groups/abc')).toBe('redirect-home')
    expect(launchScopeClosedAction('/claim')).toBe('not-found')
    expect(launchScopeClosedAction('/settings/linked-accounts')).toBe('not-found')
    expect(launchScopeClosedAction('/')).toBeNull()
  })
})
