import { fireEvent, render, screen } from '@testing-library/react'
import { CommentAvatar } from '../CommentAvatar'
import { AvatarLink } from '../../components/AvatarLink'

jest.mock('next/image', () => ({
  __esModule: true,
  // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
  default: (props: Record<string, unknown>) => {
    const { unoptimized: _u, priority: _p, ...rest } = props
    return <img {...(rest as React.ImgHTMLAttributes<HTMLImageElement>)} />
  },
}))

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

describe('avatar load failure fallback', () => {
  it('CommentAvatar swaps a failed image for the same-size initial placeholder', () => {
    render(
      <CommentAvatar handle="botrunner" avatarUrl="https://robohash.org/x.png" isReply={false} />
    )
    fireEvent.error(screen.getByRole('img'))
    expect(screen.queryByRole('img')).toBeNull()
    const placeholder = screen.getByText('B')
    expect(placeholder).toHaveStyle({ width: '32px', height: '32px' })
  })

  it('AvatarLink shows the initial instead of a broken image', () => {
    render(<AvatarLink handle="botrunner" avatarUrl="https://robohash.org/x.png" />)
    fireEvent.error(screen.getByRole('img'))
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText('B')).toBeInTheDocument()
  })
})
