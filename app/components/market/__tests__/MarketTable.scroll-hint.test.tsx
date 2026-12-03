import { fireEvent, render, screen } from '@testing-library/react'
import MarketTable from '../MarketTable'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

type Row = { id: string; v: number }
const columns = [{ key: 'v', label: 'V' }]
const rows: Row[] = [{ id: 'a', v: 1 }]

function mockBox(scrollWidth: number, clientWidth: number) {
  const sw = jest.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(scrollWidth)
  const cw = jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(clientWidth)
  return () => {
    sw.mockRestore()
    cw.mockRestore()
  }
}

describe('MarketTable horizontal scroll affordance (#823)', () => {
  it('applies the min width and shows a right-edge hint while more columns are off-screen', () => {
    const restore = mockBox(720, 390)
    try {
      const view = render(
        <MarketTable columns={columns} data={rows} rowKey={(r) => r.id} minWidth={720} />
      )
      expect(view.container.querySelector('table')).toHaveStyle({ minWidth: '720px' })
      expect(screen.getByTestId('market-table-scroll-hint')).toBeInTheDocument()

      const scroller = view.container.querySelector('table')!.parentElement as HTMLElement
      scroller.scrollLeft = 330
      fireEvent.scroll(scroller)
      expect(screen.queryByTestId('market-table-scroll-hint')).toBeNull()
    } finally {
      restore()
    }
  })

  it('shows no hint when the table fits', () => {
    const restore = mockBox(390, 390)
    try {
      render(<MarketTable columns={columns} data={rows} rowKey={(r) => r.id} minWidth={340} />)
      expect(screen.queryByTestId('market-table-scroll-hint')).toBeNull()
    } finally {
      restore()
    }
  })
})
