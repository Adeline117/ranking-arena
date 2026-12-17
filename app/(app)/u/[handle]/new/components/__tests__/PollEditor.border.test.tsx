/**
 * @jest-environment jsdom
 */
import { render } from '@testing-library/react'
import { tokens } from '@/lib/design-tokens'
import { PollEditor } from '../PollEditor'

function renderEditor(pollEnabled: boolean) {
  const { container } = render(
    <PollEditor
      pollEnabled={pollEnabled}
      setPollEnabled={jest.fn()}
      pollOptions={[]}
      setPollOptions={jest.fn()}
      pollType="single"
      setPollType={jest.fn()}
      pollDuration={1}
      setPollDuration={jest.fn()}
      durationOptions={[]}
      t={(key) => key}
    />
  )
  return container.firstElementChild as HTMLElement
}

describe('PollEditor toggle border', () => {
  it('draws a brand-coloured border while the poll is enabled', () => {
    const toggle = renderEditor(true)
    expect(toggle.style.border).toBe(`1px solid ${tokens.colors.accent.brand}`)
  })

  it('draws the neutral border while the poll is off', () => {
    const toggle = renderEditor(false)
    expect(toggle.style.border).toBe(`1px solid ${tokens.colors.border.primary}`)
  })
})
