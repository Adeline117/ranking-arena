import { render, screen } from '@testing-library/react'

jest.mock('wagmi', () => ({
  useAccount: () => ({ address: undefined, isConnected: false }),
}))
jest.mock('@rainbow-me/rainbowkit', () => ({
  ConnectButton: {
    Custom: ({ children }: { children: (p: { openConnectModal: () => void }) => unknown }) =>
      children({ openConnectModal: jest.fn() }),
  },
}))
jest.mock('@/app/components/web3/ChainIndicator', () => ({ ChainIndicator: () => null }))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))
jest.mock('@/lib/premium/hooks', () => ({ usePremium: () => ({ tier: 'free' }) }))
jest.mock('@/lib/web3/useWallet', () => ({
  useWallet: () => ({
    linkedAddress: null,
    hasNFT: false,
    isLoading: false,
    viewerScopeKey: 'viewer',
    captureWalletOperation: jest.fn(),
    isWalletOperationCurrent: jest.fn(),
    unlinkWallet: jest.fn(),
    refresh: jest.fn(),
  }),
}))
jest.mock('@/lib/web3/useSiweAuth', () => ({
  useSiweAuth: () => ({
    linkWallet: jest.fn(),
    isLoading: false,
    error: null,
    errorCode: null,
    clearError: jest.fn(),
  }),
}))

import { WalletSection } from '../WalletSection'

describe('WalletSection connect button', () => {
  it('uses the brand text color so it does not look disabled (#1699)', () => {
    render(<WalletSection onToast={jest.fn()} onConfirm={jest.fn()} />)

    const button = screen.getByRole('button', { name: 'walletConnectButton' })
    expect(button.style.color).toBe('var(--color-brand-text)')
  })
})
