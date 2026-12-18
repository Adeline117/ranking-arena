import { render, screen } from '@testing-library/react'
import HomeFirstPaintShell from '../HomeFirstPaintShell'

jest.mock('@/lib/features', () => ({ features: { social: false } }))

describe('HomeFirstPaintShell with social features off', () => {
  it('reserves the same two columns the interactive layout renders', () => {
    const { container } = render(
      <HomeFirstPaintShell>
        <div>Server rankings</div>
      </HomeFirstPaintShell>
    )

    const layout = container.querySelector('#ssr-ranking-table')
    expect(layout).toHaveClass('three-col-layout', 'three-col-no-left')
    expect(layout).not.toHaveClass('three-col-no-right')
    expect(screen.queryByTestId('first-paint-left')).not.toBeInTheDocument()
    expect(screen.getByTestId('first-paint-center')).toBeInTheDocument()
    expect(screen.getByTestId('first-paint-right')).toBeInTheDocument()
  })
})
