import { fireEvent, render, screen } from '@testing-library/react'
import en from '@/lib/i18n/en'
import zh from '@/lib/i18n/zh'
import ja from '@/lib/i18n/ja'
import ko from '@/lib/i18n/ko'
import { PollPresetButtons } from '../PollPresetButtons'
import { buildSentimentPollOptions } from '@/lib/posts/poll-presets'

const dictionaries = { en, zh, ja, ko } as const
const translator = (dict: Record<string, string>) => (key: string) => dict[key] ?? key

describe('看涨/看跌/观望 投票预设', () => {
  it.each(Object.entries(dictionaries))(
    '%s：点预设按钮后预填三个本地化选项并设为单选',
    (_lang, dict) => {
      const t = translator(dict as Record<string, string>)
      const setPollOptions = jest.fn()
      const setPollType = jest.fn()
      render(<PollPresetButtons setPollOptions={setPollOptions} setPollType={setPollType} t={t} />)

      fireEvent.click(screen.getByRole('button', { name: t('pollPresetSentiment') }))

      expect(setPollType).toHaveBeenCalledWith('single')
      expect(setPollOptions).toHaveBeenCalledTimes(1)
      const options = setPollOptions.mock.calls[0][0] as { text: string; votes: number }[]
      expect(options).toEqual([
        { text: t('bullish'), votes: 0 },
        { text: t('bearish'), votes: 0 },
        { text: t('wait'), votes: 0 },
      ])
      // 四种语言都有真实文案，不会把键名当成选项显示
      for (const option of options) {
        expect(['bullish', 'bearish', 'wait']).not.toContain(option.text)
        expect(option.text.trim()).not.toBe('')
      }
      expect(t('pollPresetSentiment')).not.toBe('pollPresetSentiment')
    }
  )

  it('每次返回新对象，编辑预填选项不会改到下一次预设', () => {
    const t = translator(zh as Record<string, string>)
    const first = buildSentimentPollOptions(t)
    first[0].text = '自己改的'
    const second = buildSentimentPollOptions(t)
    expect(second[0].text).toBe('看多')
  })
})
