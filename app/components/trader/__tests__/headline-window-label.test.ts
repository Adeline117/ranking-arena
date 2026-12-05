import en from '@/lib/i18n/en'
import zh from '@/lib/i18n/zh'
import { headlineWindowLabel } from '../headline-window-label'

const from = (dictionary: unknown) => (key: string) =>
  (dictionary as Record<string, string>)[key] ?? key

describe('headlineWindowLabel (#954)', () => {
  it('reads in the visitor language', () => {
    expect(headlineWindowLabel('90d', from(zh))).toBe('90天')
    expect(headlineWindowLabel('7D', from(zh))).toBe('7天')
    expect(headlineWindowLabel('30d', from(en))).toBe('30D')
  })

  it('defaults to the 90-day window', () => {
    expect(headlineWindowLabel(undefined, from(zh))).toBe('90天')
  })

  it('never prints a dictionary key', () => {
    expect(headlineWindowLabel('90d', (key) => key)).toBe('90D')
    expect(headlineWindowLabel('inception', from(zh))).toBe('INCEPTION')
  })
})
