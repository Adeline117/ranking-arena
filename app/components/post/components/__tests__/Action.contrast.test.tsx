import { fireEvent, render, screen } from '@testing-library/react'
import { Action } from '../Action'

// #1587: an idle action follows the theme's tertiary text colour (AA on the
// card in both themes), not a one-off hex read once at call time.
describe('Action colours', () => {
  it('uses theme text variables when idle and on hover', () => {
    render(<Action text="Reply" onClick={jest.fn()} />)
    const button = screen.getByRole('button', { name: /Reply/ })

    expect(button.style.color).toBe('var(--color-text-tertiary)')
    fireEvent.mouseEnter(button)
    expect(button.style.color).toBe('var(--color-text-primary)')
    fireEvent.mouseLeave(button)
    expect(button.style.color).toBe('var(--color-text-tertiary)')
  })
})
