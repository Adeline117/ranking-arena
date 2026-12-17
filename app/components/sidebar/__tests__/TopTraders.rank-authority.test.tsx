import { render, screen } from '@testing-library/react'
import { tokens } from '@/lib/design-tokens'
import TopTraders from '../TopTraders'

const mockUseQuery = jest.fn()

jest.mock('@tanstack/react-query', () => ({
  useQuery: (options: unknown) => mockUseQuery(options),
}))

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    t: (key: string) =>
      ({ sidebarTopTraders: 'Top Traders', sidebarLoadFailed: 'Failed', retry: 'Retry' })[key] ??
      key,
  }),
}))

jest.mock('../SidebarCard', () => ({
  __esModule: true,
  default: ({ title, children }: { title: string; children: React.ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}))

describe('TopTraders rank authority', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockUseQuery.mockReturnValue({
      data: {
        traders: [
          {
            source: 'binance_futures',
            source_trader_id: 'one',
            handle: 'One',
            avatar_url: null,
            roi: 10,
            arena_score: 99,
            rank: 1,
          },
          {
            source: 'okx_futures',
            source_trader_id: 'twelve',
            handle: 'Twelve',
            avatar_url: null,
            roi: 8,
            arena_score: 95,
            rank: 12,
          },
          {
            source: 'binance_futures',
            source_trader_id: 'two',
            handle: 'Two',
            avatar_url: null,
            roi: 7,
            arena_score: 90,
            rank: 2,
          },
        ],
      },
      error: null,
      isLoading: false,
      refetch: jest.fn(),
    })
  })

  it('renders persisted ranks instead of diversified response positions', () => {
    render(<TopTraders />)

    expect(screen.getByText('#1')).toBeInTheDocument()
    expect(screen.getByText('#12')).toBeInTheDocument()
    expect(screen.getByText('#2')).toBeInTheDocument()
    expect(screen.queryByText('#3')).not.toBeInTheDocument()

    // Medal colour follows the persisted rank. It is a theme variable, not a
    // fixed hex: the fixed gold/silver read 1.27–1.65:1 on the light sidebar (#1274).
    expect(screen.getByText('#1').style.color).toBe('var(--color-rank-gold-text)')
    expect(screen.getByText('#2').style.color).toBe('var(--color-rank-silver-text)')
    expect(screen.getByText('#12').style.color).toBe(tokens.colors.text.tertiary)
  })

  it('uses the leaderboard avatar component, with an initial when there is no picture', () => {
    const { container } = render(<TopTraders />)

    const avatars = container.querySelectorAll('.trader-avatar')
    expect(avatars).toHaveLength(3)
    expect(avatars[0]).toHaveTextContent('O')
    expect(avatars[1]).toHaveTextContent('T')
    expect(container.querySelector('img')).not.toBeInTheDocument()
  })

  it('shows masked e-mails and bare numeric ids as exchange and id tail (#1512)', () => {
    mockUseQuery.mockReturnValue({
      data: {
        traders: [
          {
            source: 'mexc',
            source_trader_id: '1528301581889822722_160287535335',
            handle: 'gt***2@gmail.com',
            avatar_url: null,
            roi: 10,
            arena_score: 99,
            rank: 1,
          },
          {
            source: 'binance_futures',
            source_trader_id: '4410277123',
            handle: null,
            avatar_url: null,
            roi: 8,
            arena_score: 95,
            rank: 2,
          },
        ],
      },
      error: null,
      isLoading: false,
      refetch: jest.fn(),
    })

    render(<TopTraders />)

    expect(screen.getByText('MEXC #535335')).toBeInTheDocument()
    expect(screen.getByText('Binance #277123')).toBeInTheDocument()
    expect(screen.queryByText('gt***2@gmail.com')).not.toBeInTheDocument()
  })
})
