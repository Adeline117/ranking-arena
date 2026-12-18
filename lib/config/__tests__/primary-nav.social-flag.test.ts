/**
 * Launch scope (#1594): Groups and Hot are social destinations. They are in
 * the primary navigation only while NEXT_PUBLIC_FEATURE_SOCIAL is 'true'.
 */

type PrimaryNavModule = typeof import('../primary-nav')

function loadPrimaryNav(social: 'true' | 'false'): PrimaryNavModule {
  const previous = process.env.NEXT_PUBLIC_FEATURE_SOCIAL
  process.env.NEXT_PUBLIC_FEATURE_SOCIAL = social
  let loaded: PrimaryNavModule | undefined
  try {
    jest.isolateModules(() => {
      loaded = require('../primary-nav') as PrimaryNavModule
    })
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_FEATURE_SOCIAL
    else process.env.NEXT_PUBLIC_FEATURE_SOCIAL = previous
  }
  if (!loaded) throw new Error('primary-nav did not load')
  return loaded
}

describe('PRIMARY_NAV_ITEMS and the social flag', () => {
  it('lists Rankings, Market, Groups and Hot while social is on', () => {
    const { PRIMARY_NAV_ITEMS } = loadPrimaryNav('true')
    expect(PRIMARY_NAV_ITEMS.map((item) => item.href)).toEqual(['/', '/market', '/groups', '/hot'])
  })

  it('lists only Rankings and Market while social is off', () => {
    const { PRIMARY_NAV_ITEMS } = loadPrimaryNav('false')
    expect(PRIMARY_NAV_ITEMS.map((item) => item.href)).toEqual(['/', '/market'])
  })
})
