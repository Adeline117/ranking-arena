import { render, screen } from '@testing-library/react'
import { ScoreBreakdownSection } from '../ScoreBreakdownSection'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

function section(overrides: Partial<React.ComponentProps<typeof ScoreBreakdownSection>> = {}) {
  return (
    <ScoreBreakdownSection
      periodArenaScore={undefined}
      periodProfitabilityScore={undefined}
      periodRiskControlScore={undefined}
      arenaScoreV3={undefined}
      scoreConfidence={null}
      isVisible
      {...overrides}
    />
  )
}

describe('ScoreBreakdownSection trusted score states', () => {
  it('renders a risk-only measured zero without fabricating profitability', () => {
    render(section({ periodRiskControlScore: 0 }))

    expect(screen.getByRole('progressbar', { name: 'scoreRisk' })).toHaveAttribute(
      'aria-valuenow',
      '0'
    )
    // #847: the unknown dimension is left out, not drawn as an empty bar.
    expect(screen.queryByRole('progressbar', { name: 'scoreProfit' })).not.toBeInTheDocument()
  })

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -0.01, 100.01])(
    'hides an otherwise empty section for invalid score %p',
    (score) => {
      const { container } = render(section({ periodProfitabilityScore: score }))

      expect(container).toBeEmptyDOMElement()
    }
  )

  it('shows the section for a valid current-period total even when the compatibility score is 0', () => {
    render(section({ arenaScoreV3: 0, periodArenaScore: 55 }))

    expect(screen.queryByText('V3')).not.toBeInTheDocument()
    expect(screen.getByText('scoreBreakdown')).toBeInTheDocument()
  })

  it('uses a trusted compatibility zero only when the current-period total is missing', () => {
    render(section({ arenaScoreV3: 0, periodArenaScore: undefined }))

    expect(screen.getByText('scoreBreakdown')).toBeInTheDocument()
  })

  it('draws no two-axis radar next to the two bars (#847)', () => {
    const { container } = render(
      section({ periodArenaScore: 55, periodProfitabilityScore: 50, periodRiskControlScore: 30 })
    )

    expect(screen.getAllByRole('progressbar')).toHaveLength(2)
    // Only the decorative section icon remains; the radar was an svg[role=img].
    expect(container.querySelectorAll('svg[role="img"]')).toHaveLength(0)
  })

  it('does not repeat the Arena Score total the headline already shows (#847)', () => {
    render(section({ periodArenaScore: 55, periodProfitabilityScore: 40 }))

    expect(screen.queryByText('arenaScore')).not.toBeInTheDocument()
    expect(screen.queryByText('55')).not.toBeInTheDocument()
  })

  it('does not mask an invalid current-period total with the compatibility score', () => {
    const { container } = render(section({ arenaScoreV3: 55, periodArenaScore: Number.NaN }))

    expect(container).toBeEmptyDOMElement()
  })

  it.each([
    ['partial', 'confidencePartial'],
    ['minimal', 'confidenceMinimal'],
    ['insufficient', 'confidenceInsufficient'],
    [null, 'confidenceUnknown'],
  ] as const)('discloses %p confidence for the rendered period', (confidence, message) => {
    render(section({ periodArenaScore: 50, scoreConfidence: confidence }))

    expect(screen.getByRole('status')).toHaveTextContent(message)
  })

  it('does not show a confidence warning for full inputs', () => {
    render(section({ periodArenaScore: 50, scoreConfidence: 'full' }))

    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('exposes the score guide to keyboard and assistive-technology users', () => {
    render(section({ periodArenaScore: 50, periodProfitabilityScore: 40, scoreConfidence: 'full' }))

    const trigger = screen.getByRole('button', { name: 'scoreGuide' })
    const tooltip = screen.getByRole('tooltip', { hidden: true })
    expect(trigger).toHaveAttribute('aria-describedby', tooltip.id)
    expect(tooltip).toHaveTextContent('scoreGuideDetail')
  })

  it('is not a bare title when there is neither a dimension nor a warning (#847)', () => {
    const { container } = render(section({ periodArenaScore: 50, scoreConfidence: 'full' }))

    expect(container).toBeEmptyDOMElement()
  })
})
