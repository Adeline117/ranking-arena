/**
 * @jest-environment node
 *
 * Server-side (no `window`), production, Upstash not configured: the state
 * production actually runs in. Importing lib/env must not throw — when it did,
 * every route that imports it answered an empty 500 (#1074).
 */

describe('lib/env in production without Upstash (#1074)', () => {
  const originalEnv = process.env

  beforeEach(() => {
    jest.resetModules()
    const next: NodeJS.ProcessEnv = {
      ...originalEnv,
      NODE_ENV: 'production',
      NEXT_PUBLIC_SUPABASE_URL: 'https://prod.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-key',
      SUPABASE_URL: 'https://prod.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
      // Required server-side in production; set in the real environment too.
      CRON_SECRET: 'T3st/Cron+Secret_with-enough.length=0123456789abcdef',
    }
    delete next.UPSTASH_REDIS_REST_URL
    delete next.UPSTASH_REDIS_REST_TOKEN
    delete next.NEXT_PHASE
    process.env = next
  })

  afterAll(() => {
    process.env = originalEnv
  })

  it('runs on the server side, where the old assertion fired', () => {
    expect(typeof window).toBe('undefined')
  })

  it('loads instead of throwing at module load', async () => {
    const { env } = await import('../env')

    expect(env.isProduction).toBe(true)
  })

  it('still refuses a missing critical variable', async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL

    await expect(import('../env')).rejects.toThrow()
  })
})
