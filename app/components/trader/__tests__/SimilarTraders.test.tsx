import React from 'react'
import { render } from '@testing-library/react'
import SimilarTraders from '../SimilarTraders'

jest.mock('next/image', () => ({
  __esModule: true,
  default: ({ src, alt, unoptimized }: { src: string; alt: string; unoptimized?: boolean }) => (
    <img src={src} alt={alt} data-unoptimized={String(Boolean(unoptimized))} />
  ),
}))

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

describe('SimilarTraders avatars', () => {
  it('bypasses the Next image optimizer for DiceBear SVG avatars', () => {
    const { container } = render(
      <SimilarTraders
        traders={[
          {
            id: '0x95465e180697879cdd127b210c4830a16e3f96e4',
            handle: 'GMX trader',
            source: 'gmx',
            avatar_url:
              'https://api.dicebear.com/7.x/identicon/svg?seed=gmx_0x95465e180697879cdd127b210c4830a16e3f96e4',
          },
        ]}
      />
    )

    expect(container.querySelector('img[data-unoptimized]')).toHaveAttribute(
      'data-unoptimized',
      'true'
    )
  })

  it('keeps bitmap avatars on the optimizer path', () => {
    const { container } = render(
      <SimilarTraders
        traders={[
          {
            id: 'bitmap-trader',
            handle: 'Bitmap trader',
            source: 'gmx',
            avatar_url: 'https://i.pravatar.cc/80?u=bitmap-trader',
          },
        ]}
      />
    )

    expect(container.querySelector('img[data-unoptimized]')).toHaveAttribute(
      'data-unoptimized',
      'false'
    )
  })
})

describe('SimilarTraders count badge', () => {
  it('counts only the traders the card actually lists', () => {
    const traders = Array.from({ length: 8 }, (_, index) => ({
      id: `trader-${index}`,
      handle: `Trader ${index}`,
      source: 'binance_futures',
      avatar_url: null,
    }))
    const { container, getByText, queryByText } = render(<SimilarTraders traders={traders} />)

    expect(container.querySelectorAll('a[href^="/trader/"]')).toHaveLength(6)
    expect(getByText('6')).toBeInTheDocument()
    expect(queryByText('8')).not.toBeInTheDocument()
  })
})

describe('SimilarTraders metrics (#825)', () => {
  it('labels the Arena Score instead of printing a bare number', () => {
    const { getByText } = render(
      <SimilarTraders
        traders={[
          {
            id: 'scored-trader',
            handle: 'Scored trader',
            source: 'binance_futures',
            roi_90d: 195.6,
            arena_score: 42.4,
          },
        ]}
      />
    )

    expect(getByText('arenaScore 42')).toBeInTheDocument()
  })

  it('tells masked accounts apart by their id tail (#1475)', () => {
    const { getByText } = render(
      <SimilarTraders
        traders={[
          { id: '1020034', handle: 'ama***@gmail.com', source: 'binance_futures' },
          { id: '1014523', handle: 'mar***@proton.me', source: 'binance_futures' },
        ]}
      />
    )

    expect(getByText('Binance #020034')).toBeInTheDocument()
    expect(getByText('Binance #014523')).toBeInTheDocument()
  })
})
