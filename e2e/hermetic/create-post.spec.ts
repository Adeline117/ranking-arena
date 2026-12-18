import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'

const EMAIL = 'e2e@example.com'
const PASSWORD = 'e2e-password'
const FAKE_SUPABASE_URL = 'http://127.0.0.1:54399'

async function signIn(page: Page) {
  await page.goto('/login')
  await page.getByRole('textbox', { name: 'you@email.com' }).fill(EMAIL)
  await page.getByRole('textbox', { name: 'Password' }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Login', exact: true }).last().click()
  await expect(page).not.toHaveURL(/\/login/)
}

interface StoredPost {
  title: string
  content: string
  author_handle: string
  author_id: string
  visibility: string
  language: string
}

test.describe('creating a post', () => {
  // Social features are outside the first public launch (lib/features.ts):
  // the composer route and POST /api/posts are closed unless the build under
  // test was made with NEXT_PUBLIC_FEATURE_SOCIAL=true (a build-time variable).
  test.skip(
    process.env.NEXT_PUBLIC_FEATURE_SOCIAL !== 'true',
    'social features are switched off in this build'
  )

  test('the profile composer publishes through POST /api/posts', async ({ page, request }) => {
    // Unique per project (desktop, mobile) and per run: the fake keeps rows.
    const title = `E2E post ${test.info().project.name} ${Date.now()}`
    const body = 'first line\nsecond line #e2e'

    await signIn(page)
    await page.goto('/u/e2e_user/new')

    // #1170: the form is server-rendered. Text typed, or a click made, before
    // React hydrates is dropped (the controlled inputs remount empty; the
    // button has no handler yet), and then no request is ever sent. So fill
    // and click again until the request is actually issued. A handler that
    // is attached issues the request at once, so a retry cannot double-post.
    let sent: { title: string; content: string } | undefined
    await expect(async () => {
      await page.getByPlaceholder('Enter title...').fill(title)
      await page.getByPlaceholder(/^Enter content/).fill(body)
      const createRequest = page.waitForRequest(
        (req) => req.method() === 'POST' && new URL(req.url()).pathname === '/api/posts',
        { timeout: 5_000 }
      )
      // Bounded: with the title cleared by hydration the button is disabled,
      // and an unbounded click would wait out the whole test instead of
      // letting this attempt fail and the form be filled again.
      const clicked = page
        .getByRole('button', { name: 'Publish', exact: true })
        .click({ timeout: 5_000 })
      // Neither promise may be left unhandled when the other one rejects.
      const [request] = await Promise.all([createRequest, clicked])
      sent = request.postDataJSON() as { title: string; content: string }
    }).toPass({ timeout: 45_000 })

    // The page calls the API (it used to insert into the table directly).
    expect(sent).toMatchObject({ title, content: body })
    await expect(page.getByText('Published successfully!')).toBeVisible()

    // The server wrote the row: author from the session, line break kept,
    // language detected. None of these happened on a direct browser insert.
    await expect
      .poll(async () => {
        const res = await request.get(
          `${FAKE_SUPABASE_URL}/rest/v1/posts?title=eq.${encodeURIComponent(title)}`
        )
        return (await res.json()) as StoredPost[]
      })
      .toHaveLength(1)
    const res = await request.get(
      `${FAKE_SUPABASE_URL}/rest/v1/posts?title=eq.${encodeURIComponent(title)}`
    )
    const [stored] = (await res.json()) as StoredPost[]
    expect(stored).toMatchObject({
      title,
      content: body,
      author_handle: 'e2e_user',
      visibility: 'public',
      language: 'en',
    })
    expect(stored.author_id).toBeTruthy()
  })
})
