import type { Page } from '@playwright/test'
import { privateKeyToAccount } from 'viem/accounts'
import { test, expect } from './fixtures'
// Mirrors CLAIM_WALLET_TRADER in scripts/e2e/fake-supabase.mjs (that module
// starts a server at top level, so a spec cannot import it).
const CLAIM_WALLET_TRADER = {
  source: 'hyperliquid',
  address: '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266',
}

/**
 * Wallet claim, end to end: sign in, open the claim page for a Hyperliquid
 * wallet, let an injected EIP-1193 wallet sign the server-issued challenge with
 * a real key, and submit. The fake backend stores the challenge, so the real
 * route verifies the real signature before the claim RPC is called.
 *
 * Keys are the public Hardhat/Anvil test keys; they hold nothing anywhere.
 */
const OWNER_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
const OTHER_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'

async function signIn(page: Page) {
  await page.goto('/login')
  await page.getByRole('textbox', { name: 'you@email.com' }).fill('e2e@example.com')
  await page.getByRole('textbox', { name: 'Password' }).fill('e2e-password')
  await page.getByRole('button', { name: 'Login', exact: true }).last().click()
  await expect(page).not.toHaveURL(/\/login/)
}

async function injectWallet(page: Page, privateKey: `0x${string}`) {
  const account = privateKeyToAccount(privateKey)
  await page.exposeFunction('__e2eWalletSign', (message: string) =>
    account.signMessage({ message })
  )
  await page.addInitScript((address: string) => {
    ;(window as unknown as { ethereum: unknown }).ethereum = {
      isMetaMask: true,
      request: async ({ method, params }: { method: string; params?: unknown[] }) => {
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [address]
        if (method === 'personal_sign') {
          const sign = (window as unknown as { __e2eWalletSign: (m: string) => Promise<string> })
            .__e2eWalletSign
          return sign(String(params?.[0]))
        }
        throw new Error(`unsupported wallet method ${method}`)
      },
    }
  }, account.address)
}

function claimUrl() {
  return `/claim?trader=${CLAIM_WALLET_TRADER.address}&source=${CLAIM_WALLET_TRADER.source}&step=verify`
}

test.describe('wallet claim', () => {
  // Trader claim is outside the first public launch (lib/features.ts): the
  // build under test serves /claim and the claim APIs as 404 unless it was
  // built with NEXT_PUBLIC_FEATURE_CLAIM=true. The variable is read at build
  // time, so it has to match between the build step and this run.
  test.skip(
    process.env.NEXT_PUBLIC_FEATURE_CLAIM !== 'true',
    'trader claim is switched off in this build'
  )

  test('the wallet owner signs the challenge and the claim goes to review', async ({ page }) => {
    await injectWallet(page, OWNER_KEY)
    await signIn(page)
    await page.goto(claimUrl())

    const claimRequest = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/traders/claim') && response.request().method() === 'POST'
    )
    await page.getByRole('button', { name: /sign message|签名消息/i }).click()
    const response = await claimRequest

    expect(response.status()).toBe(200)
    const body = await response.json()
    expect(body.data.claim).toMatchObject({
      trader_id: CLAIM_WALLET_TRADER.address,
      source: CLAIM_WALLET_TRADER.source,
      status: 'reviewing',
    })
  })

  test('a different wallet is refused before anything is signed or submitted', async ({ page }) => {
    await injectWallet(page, OTHER_KEY)
    await signIn(page)
    await page.goto(claimUrl())

    let claimPosted = false
    page.on('request', (request) => {
      if (request.url().endsWith('/api/traders/claim') && request.method() === 'POST') {
        claimPosted = true
      }
    })
    await page.getByRole('button', { name: /sign message|签名消息/i }).click()

    await expect(page.getByText(/does not match|不匹配|mismatch/i).first()).toBeVisible()
    expect(claimPosted).toBe(false)
  })
})
