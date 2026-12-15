import { fireEvent, render, screen } from '@testing-library/react'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({
    href,
    onClick,
    children,
    ...rest
  }: {
    href: string
    onClick?: () => void
    children: React.ReactNode
  }) => (
    <a
      href={href}
      onClick={(event) => {
        event.preventDefault()
        onClick?.()
      }}
      {...rest}
    >
      {children}
    </a>
  ),
}))

const mockUseOneClickSiwe = jest.fn()
jest.mock('@/lib/web3/useOneClickSiwe', () => ({
  useOneClickSiwe: (...args: unknown[]) => mockUseOneClickSiwe(...args),
}))
jest.mock('@rainbow-me/rainbowkit', () => ({
  useAccountModal: () => ({ openAccountModal: jest.fn() }),
}))
jest.mock('@/lib/web3/provider', () => ({
  useWeb3Ready: () => true,
}))

import { WalletUnboundChoice, WALLET_BIND_LOGIN_HREF } from '../WalletUnboundChoice'
import { OneClickWalletButton } from '../OneClickWalletButton'

const ADDRESS = '0x1234567890abcdef1234567890abcdef12345678'

describe('WalletUnboundChoice (#955 D-08)', () => {
  it('offers both paths and creates nothing until the explicit create button', () => {
    const onCreateAccount = jest.fn()
    const onCancel = jest.fn()
    render(
      <WalletUnboundChoice
        address={ADDRESS}
        creating={false}
        onCreateAccount={onCreateAccount}
        onCancel={onCancel}
      />
    )

    expect(screen.getByRole('heading', { name: 'siweUnboundTitle' })).toHaveFocus()
    expect(screen.getByText('siweUnboundHaveAccountBody')).toBeInTheDocument()
    expect(screen.getByText('siweUnboundCreateBody')).toBeInTheDocument()
    expect(screen.getByText(/0x1234\.\.\.5678/)).toBeInTheDocument()
    expect(onCreateAccount).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'siweUnboundCreateButton' }))
    expect(onCreateAccount).toHaveBeenCalledTimes(1)
  })

  it('sends existing-account users to log in and return to the wallet settings section', () => {
    const onCancel = jest.fn()
    const onLoginInstead = jest.fn()
    render(
      <WalletUnboundChoice
        address={ADDRESS}
        creating={false}
        onCreateAccount={jest.fn()}
        onCancel={onCancel}
        onLoginInstead={onLoginInstead}
      />
    )

    const link = screen.getByRole('link', { name: 'siweUnboundLoginAndLink' })
    expect(link).toHaveAttribute('href', WALLET_BIND_LOGIN_HREF)
    expect(WALLET_BIND_LOGIN_HREF).toBe('/login?returnUrl=%2Fsettings%3Fsection%3Dwallet')

    fireEvent.click(link)
    expect(onLoginInstead).toHaveBeenCalledTimes(1)
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('disables the create button while a creation is in flight', () => {
    render(
      <WalletUnboundChoice
        address={ADDRESS}
        creating
        onCreateAccount={jest.fn()}
        onCancel={jest.fn()}
      />
    )

    expect(screen.getByRole('button', { name: 'siweUnboundCreateButton' })).toBeDisabled()
  })
})

describe('OneClickWalletButton unbound state', () => {
  function hookState(overrides: Record<string, unknown> = {}) {
    return {
      signIn: jest.fn(),
      createAccount: jest.fn(),
      status: 'idle',
      isLoading: false,
      error: null,
      reset: jest.fn(),
      address: ADDRESS,
      isConnected: true,
      ...overrides,
    }
  }

  it('shows the choice instead of the sign-in button and wires each action', () => {
    const state = hookState({ status: 'unbound' })
    mockUseOneClickSiwe.mockReturnValue(state)
    const onNavigateAway = jest.fn()
    render(<OneClickWalletButton onNavigateAway={onNavigateAway} />)

    expect(screen.getByTestId('wallet-unbound-choice')).toBeInTheDocument()
    expect(screen.queryByText('siweOneClickSignIn', { exact: false })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'siweUnboundCreateButton' }))
    expect(state.createAccount).toHaveBeenCalledTimes(1)
    expect(state.signIn).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'cancel' }))
    expect(state.reset).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('link', { name: 'siweUnboundLoginAndLink' }))
    expect(onNavigateAway).toHaveBeenCalledTimes(1)
  })

  it('keeps the normal sign-in button outside the unbound state', () => {
    mockUseOneClickSiwe.mockReturnValue(hookState())
    render(<OneClickWalletButton />)

    expect(screen.queryByTestId('wallet-unbound-choice')).not.toBeInTheDocument()
    expect(screen.getByText(/siweOneClickSignIn/)).toBeInTheDocument()
  })
})
