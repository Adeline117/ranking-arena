/**
 * Multi-Chain Configuration
 *
 * Supports multiple EVM chains for Web3 features:
 * - Base (primary)
 * - Arbitrum
 * - Optimism
 * - Polygon
 *
 * Each chain may have different contract deployments.
 */

import { type Chain } from 'viem'
import { base, baseSepolia, arbitrum, optimism, polygon } from 'viem/chains'
import { COPY_TRADING_ADDRESSES } from './copy-trading'

// ── Chain IDs ──

export const CHAIN_IDS = {
  BASE: 8453,
  BASE_SEPOLIA: 84532,
  ARBITRUM: 42161,
  OPTIMISM: 10,
  POLYGON: 137,
} as const

export type SupportedChainId = (typeof CHAIN_IDS)[keyof typeof CHAIN_IDS]

// ── Chain Configurations ──

export interface ChainConfig {
  id: SupportedChainId
  name: string
  shortName: string
  chain: Chain
  rpcUrl: string
  explorerUrl: string
  nativeCurrency: { name: string; symbol: string; decimals: number }
  isTestnet: boolean
  isSupported: boolean // Whether Arena features are deployed
  contracts: {
    membershipNFT?: `0x${string}`
    copyTrading?: `0x${string}`
  }
}

const isProduction = process.env.NODE_ENV === 'production'

export const CHAIN_CONFIGS: Record<SupportedChainId, ChainConfig> = {
  [CHAIN_IDS.BASE]: {
    id: CHAIN_IDS.BASE,
    name: 'Base',
    shortName: 'base',
    chain: base,
    rpcUrl: process.env.BASE_RPC_URL || 'https://mainnet.base.org',
    explorerUrl: 'https://basescan.org',
    nativeCurrency: { name: 'Ethereum', symbol: 'ETH', decimals: 18 },
    isTestnet: false,
    isSupported: true,
    contracts: {
      membershipNFT: process.env.NEXT_PUBLIC_MEMBERSHIP_NFT_ADDRESS as `0x${string}` | undefined,
      copyTrading: COPY_TRADING_ADDRESSES[CHAIN_IDS.BASE],
    },
  },
  [CHAIN_IDS.BASE_SEPOLIA]: {
    id: CHAIN_IDS.BASE_SEPOLIA,
    name: 'Base Sepolia',
    shortName: 'base-sepolia',
    chain: baseSepolia,
    rpcUrl: process.env.BASE_SEPOLIA_RPC_URL || 'https://sepolia.base.org',
    explorerUrl: 'https://sepolia.basescan.org',
    nativeCurrency: { name: 'Ethereum', symbol: 'ETH', decimals: 18 },
    isTestnet: true,
    isSupported: !isProduction,
    contracts: {
      membershipNFT: process.env.NEXT_PUBLIC_MEMBERSHIP_NFT_ADDRESS as `0x${string}` | undefined,
      copyTrading: COPY_TRADING_ADDRESSES[CHAIN_IDS.BASE_SEPOLIA],
    },
  },
  [CHAIN_IDS.ARBITRUM]: {
    id: CHAIN_IDS.ARBITRUM,
    name: 'Arbitrum One',
    shortName: 'arb',
    chain: arbitrum,
    rpcUrl: process.env.ARBITRUM_RPC_URL || 'https://arb1.arbitrum.io/rpc',
    explorerUrl: 'https://arbiscan.io',
    nativeCurrency: { name: 'Ethereum', symbol: 'ETH', decimals: 18 },
    isTestnet: false,
    isSupported: false, // Not deployed yet
    contracts: {
      copyTrading: COPY_TRADING_ADDRESSES[CHAIN_IDS.ARBITRUM],
    },
  },
  [CHAIN_IDS.OPTIMISM]: {
    id: CHAIN_IDS.OPTIMISM,
    name: 'Optimism',
    shortName: 'op',
    chain: optimism,
    rpcUrl: process.env.OPTIMISM_RPC_URL || 'https://mainnet.optimism.io',
    explorerUrl: 'https://optimistic.etherscan.io',
    nativeCurrency: { name: 'Ethereum', symbol: 'ETH', decimals: 18 },
    isTestnet: false,
    isSupported: false, // Not deployed yet
    contracts: {
      copyTrading: COPY_TRADING_ADDRESSES[CHAIN_IDS.OPTIMISM],
    },
  },
  [CHAIN_IDS.POLYGON]: {
    id: CHAIN_IDS.POLYGON,
    name: 'Polygon',
    shortName: 'matic',
    chain: polygon,
    rpcUrl: process.env.POLYGON_RPC_URL || 'https://polygon-rpc.com',
    explorerUrl: 'https://polygonscan.com',
    nativeCurrency: { name: 'MATIC', symbol: 'MATIC', decimals: 18 },
    isTestnet: false,
    isSupported: false, // Not deployed yet
    contracts: {},
  },
}

/**
 * Get explorer URL for a transaction.
 */
export function getTxExplorerUrl(chainId: SupportedChainId, txHash: string): string {
  const config = CHAIN_CONFIGS[chainId]
  return `${config?.explorerUrl || 'https://basescan.org'}/tx/${txHash}`
}
