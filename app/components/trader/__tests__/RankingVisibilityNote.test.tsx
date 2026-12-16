import { render, screen } from '@testing-library/react'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => `t:${key}` }),
}))

import RankingVisibilityNote, { rankingVisibilityNoteKey } from '../RankingVisibilityNote'

describe('RankingVisibilityNote', () => {
  it.each([
    ['source_not_publicly_rankable', 'rankingVisibilitySourceNotRankable'],
    ['public_cohort_unavailable', 'rankingVisibilityReadFailed'],
    ['public_rank_unavailable', 'rankingVisibilityNotRanked'],
    ['public_cohort_unverified', 'rankingVisibilityUnmatched'],
  ])('shows a distinct note for %s', (reason, key) => {
    render(<RankingVisibilityNote reason={reason} />)
    expect(screen.getByText(`t:${key}`)).toBeInTheDocument()
  })

  it('renders nothing for a ranked account or an unknown reason', () => {
    const { container } = render(
      <>
        <RankingVisibilityNote reason={null} />
        <RankingVisibilityNote reason="" />
        <RankingVisibilityNote reason="toString" />
      </>
    )
    expect(container).toBeEmptyDOMElement()
    expect(rankingVisibilityNoteKey('constructor')).toBeNull()
  })
})
