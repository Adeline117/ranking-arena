/**
 * Reasons a wallet cannot be linked (HTTP 409 from /api/auth/siwe/link).
 * Shared by the route and the settings UI so a conflict tells the person what
 * to do next instead of a bare "already linked" (#955 D-08).
 */
export const WALLET_LINK_CONFLICT_CODES = [
  // The wallet belongs to an account Arena auto-created on an earlier
  // wallet sign-in (<address>@wallet.arena). Point to support; no merge flow.
  'wallet_owned_by_wallet_account',
  // The wallet belongs to some other (email/social) account.
  'wallet_owned_by_other_account',
  // The signed-in account already has a different wallet linked.
  'account_has_other_wallet',
] as const

export type WalletLinkConflictCode = (typeof WALLET_LINK_CONFLICT_CODES)[number]

export function isWalletLinkConflictCode(value: unknown): value is WalletLinkConflictCode {
  return (
    typeof value === 'string' && (WALLET_LINK_CONFLICT_CODES as readonly string[]).includes(value)
  )
}
