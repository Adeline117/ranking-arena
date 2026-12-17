/**
 * 发帖投票编辑器的预设模板。
 *
 * 帖子只有一套投票（自定义投票：polls + poll_votes，台账 C-12）。原先单独的
 * 「看涨/看跌/观望」固定投票改成这里的一个预设：点一下按界面语言预填三个选项，
 * 作者之后仍可改文字、增删选项。
 */

export interface PresetPollOption {
  text: string
  votes: number
}

/** 预设选项的文案键，顺序即选项顺序。 */
export const SENTIMENT_POLL_PRESET_KEYS = ['bullish', 'bearish', 'wait'] as const

/** 用当前语言的翻译函数生成「看涨/看跌/观望」三个选项（每次返回新数组，可直接编辑）。 */
export function buildSentimentPollOptions(t: (key: string) => string): PresetPollOption[] {
  return SENTIMENT_POLL_PRESET_KEYS.map((key) => ({ text: t(key), votes: 0 }))
}
