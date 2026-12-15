/**
 * Copy Trading Contract Integration
 *
 * Types and utilities for interacting with on-chain copy trading contracts.
 * This provides the interface layer - actual contract deployment is separate.
 *
 * Key features:
 * - Subscribe to trader strategies
 * - Set allocation limits
 * - Emergency exit positions
 */

import { getAddress, isAddress, zeroAddress, type Address } from 'viem'

// ── Contract Addresses (per chain) ──
// Copy trading is quarantined by default. An address alone MUST NOT make the
// product available: activation requires the exact public flag plus a valid,
// non-placeholder, non-quarantined deployment address.

const COPY_TRADING_ENABLED = process.env.NEXT_PUBLIC_COPY_TRADING_ENABLED === 'true'

const QUARANTINED_DEPLOYMENTS = new Set([
  // Base v1 — permanently quarantined. See docs/COPY_TRADING_QUARANTINE.md.
  '0x84afc435af5a2d4c8535f8aa677dc1501b0a9195',
])

const KNOWN_PLACEHOLDER_ADDRESSES = new Set<string>([
  zeroAddress,
  '0x000000000000000000000000000000000000dead',
  '0x1234567890123456789012345678901234567890',
  '0xdead000000000000000000000000000000000000',
  '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
])

function getEnabledCopyTradingAddress(rawAddress: string | undefined): Address | undefined {
  if (!COPY_TRADING_ENABLED) return undefined

  const candidate = rawAddress?.trim()
  if (!candidate || !isAddress(candidate, { strict: true })) return undefined

  const normalized = getAddress(candidate)
  const lowerAddress = normalized.toLowerCase()
  const addressBody = lowerAddress.slice(2)
  const isRepeatedPlaceholder =
    /^([0-9a-f])\1{39}$/.test(addressBody) || /^([0-9a-f]{2})\1{19}$/.test(addressBody)
  // Precompile/reserved low addresses are never valid Arena deployments and
  // are commonly used as test placeholders.
  const isReservedLowAddress = /^0{36}[0-9a-f]{4}$/.test(addressBody)

  if (
    QUARANTINED_DEPLOYMENTS.has(lowerAddress) ||
    KNOWN_PLACEHOLDER_ADDRESSES.has(lowerAddress) ||
    isRepeatedPlaceholder ||
    isReservedLowAddress
  ) {
    return undefined
  }

  return normalized
}

export const COPY_TRADING_ADDRESSES: Record<number, Address | undefined> = {
  8453: getEnabledCopyTradingAddress(process.env.NEXT_PUBLIC_COPY_TRADING_BASE), // Base mainnet
  84532: getEnabledCopyTradingAddress(process.env.NEXT_PUBLIC_COPY_TRADING_BASE_SEPOLIA), // Base Sepolia
  42161: getEnabledCopyTradingAddress(process.env.NEXT_PUBLIC_COPY_TRADING_ARBITRUM), // Arbitrum
  10: getEnabledCopyTradingAddress(process.env.NEXT_PUBLIC_COPY_TRADING_OPTIMISM), // Optimism
}

// ── Utility Functions ──

/**
 * Check if copy trading is available on a given chain.
 */
export function isCopyTradingAvailable(chainId: number): boolean {
  return !!COPY_TRADING_ADDRESSES[chainId]
}

/**
 * Get the copy trading contract address for a chain.
 */
export function getCopyTradingAddress(chainId: number): Address | null {
  return COPY_TRADING_ADDRESSES[chainId] ?? null
}
