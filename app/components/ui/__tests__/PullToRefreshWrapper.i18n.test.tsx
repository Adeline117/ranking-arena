import { render, screen } from '@testing-library/react'

jest.mock('@/lib/hooks/useMobileGestures', () => ({
  usePullToRefresh: () => ({ containerRef: { current: null }, state: 'ready', pullDistance: 80 }),
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    language: 'zh',
    t: (key: string) => jest.requireActual('@/lib/i18n/zh').default[key] ?? key,
  }),
}))

import PullToRefreshWrapper from '../PullToRefreshWrapper'

describe('PullToRefreshWrapper release hint (#1572)', () => {
  it('tells the reader to release in their language', () => {
    render(
      <PullToRefreshWrapper onRefresh={async () => {}}>
        <div />
      </PullToRefreshWrapper>
    )

    expect(screen.getByText('释放刷新')).toBeInTheDocument()
    expect(screen.queryByText('Release to refresh')).toBeNull()
  })
})
