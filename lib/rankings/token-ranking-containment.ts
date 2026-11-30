/**
 * Token rankings are withheld (API 503, page containment, the database
 * readers are fail-closed stubs since 20261111133300). Before reopening:
 * rank boards (#728) split the leaderboard into a dollar board and a USDx
 * board, while the retired token rank orders traders by token PnL across all
 * sources. A reopened token ranking must rank within one rank board (or leave
 * the USDx sources out) and must not overlay a USDx-board Arena Score or PnL
 * next to dollar-board ones.
 */
export const TOKEN_RANKING_NOT_PUBLISHED_CODE = 'TOKEN_RANKING_NOT_PUBLISHED' as const

export const TOKEN_RANKING_CONTAINMENT_RETRY_AFTER_SECONDS = 60 * 60

export const TOKEN_RANKING_CONTAINMENT_BODY = Object.freeze({
  error: 'Token rankings are withheld while verified authority snapshots are rebuilt',
  code: TOKEN_RANKING_NOT_PUBLISHED_CODE,
})

export const TOKEN_RANKING_CONTAINMENT_HEADERS = Object.freeze({
  'Cache-Control': 'private, no-store, max-age=0, must-revalidate',
  'CDN-Cache-Control': 'no-store',
  'Vercel-CDN-Cache-Control': 'no-store',
  'Retry-After': String(TOKEN_RANKING_CONTAINMENT_RETRY_AFTER_SECONDS),
})
