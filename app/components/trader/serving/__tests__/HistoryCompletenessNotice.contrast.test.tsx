import { render, screen } from '@testing-library/react'
import HistoryCompletenessNotice from '../HistoryCompletenessNotice'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

// #1647: the amber title is mixed with the body colour so it clears AA on its
// own amber tint in the light theme, and stays light in the dark theme.
describe('HistoryCompletenessNotice title colour', () => {
  it.each(['unknown', 'partial'] as const)('mixes body colour into the %s title', (state) => {
    render(
      <HistoryCompletenessNotice
        completeness={{ state, reason: 'history_evidence_not_bound' } as never}
      />
    )
    const title = screen.getByText(
      state === 'partial' ? 'historyCompletenessPartialTitle' : 'historyCompletenessUnknownTitle'
    )
    expect(title.style.color).toContain('color-mix')
    expect(title.style.color).toContain('var(--color-accent-warning')
    expect(title.style.color).toContain('var(--color-text-primary)')
  })
})
