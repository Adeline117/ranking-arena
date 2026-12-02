import { buildFavoriteFolderLoginHref, buildFavoriteFolderReturnPath } from '../login-intent'

describe('favorite folder login intent', () => {
  it('returns users to the exact folder after login', () => {
    expect(buildFavoriteFolderReturnPath('folder-1')).toBe('/favorites/folder-1')
    expect(buildFavoriteFolderLoginHref('folder-1')).toBe(
      '/login?returnUrl=%2Ffavorites%2Ffolder-1'
    )
  })

  it('keeps reserved characters inside the folder path segment', () => {
    const returnPath = buildFavoriteFolderReturnPath('folder/with?reserved#characters')

    expect(returnPath).toBe('/favorites/folder%2Fwith%3Freserved%23characters')
    expect(
      new URL(
        buildFavoriteFolderLoginHref('folder/with?reserved#characters'),
        'https://arena.test'
      ).searchParams.get('returnUrl')
    ).toBe(returnPath)
  })

  it('falls back to the saved posts tab before the route param resolves', () => {
    expect(buildFavoriteFolderReturnPath('')).toBe('/saved?tab=posts')
    expect(buildFavoriteFolderLoginHref('')).toBe('/login?returnUrl=%2Fsaved%3Ftab%3Dposts')
  })
})
