import { render, screen } from '@testing-library/react'

jest.mock('wagmi', () => ({
  useAccount: () => ({ address: undefined, isConnected: false }),
}))
jest.mock('@rainbow-me/rainbowkit', () => ({
  ConnectButton: { Custom: () => null },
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

const mockUseSiweAuth = jest.fn()
jest.mock('@/lib/web3/useSiweAuth', () => ({
  useSiweAuth: () => mockUseSiweAuth(),
}))

import { WalletSection } from '../WalletSection'

function siweState(error: string | null, errorCode: string | null) {
  return { linkWallet: jest.fn(), isLoading: false, error, errorCode, clearError: jest.fn() }
}

describe('WalletSection link conflict guidance (#955 D-08)', () => {
  it.each(['wallet_owned_by_wallet_account', 'wallet_owned_by_other_account'])(
    'points to the Help Center when the wallet belongs to another account (%s)',
    (code) => {
      mockUseSiweAuth.mockReturnValue(siweState('conflict explanation', code))
      render(<WalletSection onToast={jest.fn()} onConfirm={jest.fn()} />)

      expect(screen.getByRole('alert')).toHaveTextContent('conflict explanation')
      expect(screen.getByRole('link', { name: 'siweConflictHelpLink' })).toHaveAttribute(
        'href',
        '/help'
      )
    }
  )

  it('shows no support link for errors the user can fix alone', () => {
    mockUseSiweAuth.mockReturnValue(siweState('unlink first', 'account_has_other_wallet'))
    render(<WalletSection onToast={jest.fn()} onConfirm={jest.fn()} />)

    expect(screen.getByRole('alert')).toHaveTextContent('unlink first')
    expect(screen.queryByRole('link', { name: 'siweConflictHelpLink' })).not.toBeInTheDocument()
  })
})
