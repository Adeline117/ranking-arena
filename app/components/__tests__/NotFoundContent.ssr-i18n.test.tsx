/**
 * @jest-environment node
 */
import { renderToString } from 'react-dom/server'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    language: 'zh',
    t: (key: string) => jest.requireActual('@/lib/i18n/zh').default[key] ?? key,
  }),
}))

import NotFoundContent from '../NotFoundContent'

describe('NotFoundContent first paint (#1572)', () => {
  it('renders the pre-hydration fallback in the reader language', () => {
    const html = renderToString(<NotFoundContent />)

    expect(html).toContain('页面不存在')
    expect(html).not.toContain('Page not found')
  })
})
