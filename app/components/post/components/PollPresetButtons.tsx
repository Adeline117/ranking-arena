'use client'

import { tokens } from '@/lib/design-tokens'
import { buildSentimentPollOptions, type PresetPollOption } from '@/lib/posts/poll-presets'

interface PollPresetButtonsProps {
  setPollOptions: (options: PresetPollOption[]) => void
  setPollType: (type: 'single' | 'multiple') => void
  t: (key: string) => string
}

/**
 * 投票编辑器里的预设模板按钮。点「看涨/看跌/观望」用当前语言预填三个选项并设为单选，
 * 作者之后仍可改文字或增删选项。
 */
export function PollPresetButtons({ setPollOptions, setPollType, t }: PollPresetButtonsProps) {
  return (
    <button
      type="button"
      onClick={() => {
        setPollOptions(buildSentimentPollOptions(t))
        setPollType('single')
      }}
      style={{
        alignSelf: 'flex-start',
        padding: `${tokens.spacing[1]} ${tokens.spacing[3]}`,
        border: '1px solid ' + tokens.colors.border.primary,
        background: tokens.colors.bg.primary,
        color: tokens.colors.text.secondary,
        borderRadius: tokens.radius.md,
        cursor: 'pointer',
        fontSize: tokens.typography.fontSize.xs,
        marginBottom: tokens.spacing[2],
      }}
    >
      {t('pollPresetSentiment')}
    </button>
  )
}
