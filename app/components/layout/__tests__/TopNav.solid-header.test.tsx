import { readFileSync } from 'fs'
import path from 'path'
import { render } from '@testing-library/react'
import TopNav from '../TopNav'

jest.mock('../NavLinks', () => ({ __esModule: true, default: () => null }))
jest.mock('../TopNavClient', () => ({ __esModule: true, default: () => null }))

describe('TopNav sticky header background (#696)', () => {
  it('paints a solid theme background, not the translucent glass fill', () => {
    const { container } = render(<TopNav />)
    const header = container.querySelector('header.top-nav-header') as HTMLElement
    expect(header.style.background).toBe('var(--color-bg-primary)')
    expect(header).not.toHaveClass('glass')
  })

  it('the global header rule carries no backdrop blur', () => {
    const css = readFileSync(path.join(process.cwd(), 'app/globals.css'), 'utf8')
    const rule = css.slice(css.indexOf('.top-nav-header {'))
    const body = rule.slice(0, rule.indexOf('}'))
    expect(body).toContain('background: var(--color-bg-primary)')
    expect(body).not.toContain('backdrop-filter')
  })
})
