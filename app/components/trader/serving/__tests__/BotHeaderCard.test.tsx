import React from 'react'
import { render, screen } from '@testing-library/react'
import BotHeaderCard from '../BotHeaderCard'
import type { BotHeader } from '@/lib/data/serving/bot-header'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))

function bot(direction: string | null): BotHeader {
  return {
    botId: '1407441340463329280',
    pair: 'ETHUSDT',
    productType: 'futures',
    botStrategy: 'grid',
    direction,
    runtimeDays: 286,
    profitShareRate: 0,
    createdAtOrigin: '2026-02-17T00:34:45.288Z',
    status: '2',
    ownerNickname: null,
    ownerTraderKey: null,
    ownerPlatform: null,
  }
}

describe('BotHeaderCard direction chip', () => {
  it.each([
    ['long', 'botDirectionLong'],
    ['short', 'botDirectionShort'],
    // Bitget futures neutral grid (upstream direction 3, #691).
    ['neutral', 'botDirectionNeutral'],
  ])('labels %s through i18n', (direction, key) => {
    render(<BotHeaderCard bot={bot(direction)} />)
    expect(screen.getByText(key)).toBeTruthy()
  })

  it('renders no direction chip when the direction is absent', () => {
    render(<BotHeaderCard bot={bot(null)} />)
    expect(screen.queryByText(/^botDirection/)).toBeNull()
  })
})

describe('BotHeaderCard runtime (#1384)', () => {
  it('prints the runtime with the translated day unit, not a hard-coded "d"', () => {
    render(<BotHeaderCard bot={bot('long')} />)
    // The mock translation returns the key, so the unit must come from i18n.
    expect(screen.getByText('286activeDaysUnit')).toBeTruthy()
    expect(screen.queryByText('286d')).toBeNull()
  })
})
