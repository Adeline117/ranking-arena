import { render, screen } from '@testing-library/react'
import VerifiedPnlMetric from '../VerifiedPnlMetric'

describe('VerifiedPnlMetric (#802)', () => {
  it('shows a verified PnL with its unit', () => {
    const { container } = render(
      <VerifiedPnlMetric pnl={82_200} currency="USDT" unverifiedLabel="unverified" size="sm" />
    )
    expect(container.textContent).toBe('+82.2K USDT')
    expect(screen.queryByRole('img', { name: 'unverified' })).toBeNull()
  })

  it('withholds a PnL without a verified unit and says why', () => {
    const { container } = render(
      <VerifiedPnlMetric pnl={82_200} currency={null} unverifiedLabel="unverified" size="sm" />
    )
    expect(container.textContent).toBe('—')
    expect(container.textContent).not.toContain('$')
    expect(screen.getByRole('img', { name: 'unverified' })).toHaveAttribute('title', 'unverified')
  })

  it('shows a plain "—" when there is no PnL at all', () => {
    const { container } = render(
      <VerifiedPnlMetric pnl={null} currency="USDT" unverifiedLabel="unverified" size="sm" />
    )
    expect(container.textContent).toBe('—')
    expect(screen.queryByRole('img', { name: 'unverified' })).toBeNull()
  })
})
