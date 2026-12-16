/**
 * Injected EIP-1193 wallet provider (MetaMask and compatible). Used by the
 * claim page's wallet-signature step. This global type used to come from the
 * Privy SDK; Privy is no longer a dependency.
 */
interface Window {
  ethereum?: {
    request(args: { method: string; params?: unknown[] }): Promise<unknown>
  }
}
