import React from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'

jest.mock('next/dynamic', () => () => () => null)
jest.mock('@/lib/supabase/client', () => ({
  supabase: { auth: { getUser: async () => ({ data: { user: null } }) } },
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    language: 'en',
    t: (key: string) => ({ copyHandle: 'Copy', copiedToClipboard: 'Copied' })[key] ?? key,
  }),
}))
jest.mock('@/app/components/ui/Toast', () => ({ useToast: () => ({ showToast: jest.fn() }) }))
jest.mock('../TraderHeaderBadges', () => ({ TraderHeaderBadges: () => null }))
const avatarHandles: string[] = []
jest.mock('../TraderHeaderAvatar', () => ({
  TraderHeaderAvatar: ({ handle }: { handle: string }) => {
    avatarHandles.push(handle)
    return null
  },
}))
jest.mock('../TraderHeaderActions', () => ({ TraderHeaderActions: () => null }))

import TraderHeader from '../TraderHeader'

describe('TraderHeader copy button (#1541)', () => {
  const writeText = jest.fn().mockResolvedValue(undefined)

  beforeEach(() => {
    writeText.mockClear()
    Object.assign(navigator, { clipboard: { writeText } })
  })

  it('copies the trader id when the exchange masked the name', async () => {
    render(<TraderHeader handle="ama***@gmail.com" traderId="1020034" source="kucoin" />)

    const button = screen.getByRole('button', { name: 'Copy: 1020034' })
    await act(async () => {
      fireEvent.click(button)
    })

    expect(writeText).toHaveBeenCalledWith('1020034')
    expect(screen.queryByRole('button', { name: /ama\*\*\*/ })).toBeNull()
  })

  it('copies a real nickname as before', async () => {
    render(<TraderHeader handle="Whale" traderId="w1" source="bybit" />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy: Whale' }))
    })

    expect(writeText).toHaveBeenCalledWith('Whale')
  })

  it('gives the avatar the shown name, not the masked one (#1562)', () => {
    avatarHandles.length = 0
    render(<TraderHeader handle="ama***@gmail.com" traderId="1020034" source="kucoin" />)

    expect(avatarHandles.length).toBeGreaterThan(0)
    expect(avatarHandles.every((h) => !h.includes('*'))).toBe(true)
    expect(avatarHandles.at(-1)).toMatch(/^KuCoin #/)
  })
})
