import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const read = (path: string) => readFileSync(join(root, path), 'utf8')

describe('public profile service-route audience boundary', () => {
  it('filters every authenticated search candidate through current public state', () => {
    const source = read('app/api/users/search/route.ts')
    const stateSelect = source.indexOf(
      "'id, handle, avatar_url, deleted_at, banned_at, is_banned, ban_expires_at'"
    )
    const currentFilter = source.indexOf('isPublicProfileActive(candidate, now)')

    expect(stateSelect).toBeGreaterThan(-1)
    expect(currentFilter).toBeGreaterThan(stateSelect)
    expect(source).toContain("'Cache-Control': 'private, no-store, max-age=0'")
  })
})
