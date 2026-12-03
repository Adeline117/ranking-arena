import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  TOKEN_RANKING_CONTAINMENT_BODY,
  TOKEN_RANKING_CONTAINMENT_HEADERS,
  TOKEN_RANKING_NOT_PUBLISHED_CODE,
} from '@/lib/rankings/token-ranking-containment'

const root = process.cwd()

function source(path: string): string {
  return readFileSync(join(root, path), 'utf8')
}

describe('token-ranking containment contract', () => {
  it('keeps the fixed response immutable and private across browser and CDN caches', () => {
    expect(Object.isFrozen(TOKEN_RANKING_CONTAINMENT_BODY)).toBe(true)
    expect(Object.isFrozen(TOKEN_RANKING_CONTAINMENT_HEADERS)).toBe(true)
    expect(TOKEN_RANKING_CONTAINMENT_BODY.code).toBe(TOKEN_RANKING_NOT_PUBLISHED_CODE)
    expect(TOKEN_RANKING_CONTAINMENT_HEADERS).toEqual({
      'Cache-Control': 'private, no-store, max-age=0, must-revalidate',
      'CDN-Cache-Control': 'no-store',
      'Vercel-CDN-Cache-Control': 'no-store',
      'Retry-After': '3600',
    })
  })

  it('has no token ranking pages left to render (deleted in #819)', () => {
    expect(existsSync(join(root, 'app/(app)/rankings/tokens'))).toBe(false)
    expect(source('next.config.ts')).toContain(
      "{ source: '/rankings/tokens/:path*', destination: '/rankings/exchanges', permanent: true }"
    )
  })

  it('removes token rankings from navigation and the sitemap', () => {
    expect(source('app/(app)/rankings/RankingsSubNav.tsx')).not.toContain(
      "{ href: '/rankings/tokens'"
    )
    // 站点地图只有 /api/sitemap-xml 一套；app/sitemap.ts 不得复活成第二套。
    expect(existsSync(join(process.cwd(), 'app/sitemap.ts'))).toBe(false)
    expect(source('app/api/sitemap-xml/route.ts')).not.toContain('/rankings/tokens')
  })
})
