import { oldestProfiledFirst } from '../tier-b-order'

interface Row {
  id: number
  profile_cursor_updated_at?: string | null
}

describe('oldestProfiledFirst (#894)', () => {
  afterEach(() => jest.restoreAllMocks())

  it('crawls never-profiled traders first, then the oldest marker', () => {
    const rows: Row[] = [
      { id: 1, profile_cursor_updated_at: '2026-12-03 10:00:00+00' },
      { id: 2, profile_cursor_updated_at: '2026-12-01 08:00:00+00' },
      { id: 3, profile_cursor_updated_at: null },
      { id: 4, profile_cursor_updated_at: '2026-12-02 09:30:00.123456+00' },
      { id: 5 },
    ]
    for (let run = 0; run < 20; run += 1) {
      const order = oldestProfiledFirst(rows).map((row) => row.id)
      expect(order.slice(0, 2).sort()).toEqual([3, 5])
      expect(order.slice(2)).toEqual([2, 4, 1])
    }
  })

  it('treats an unreadable marker time as never profiled', () => {
    const order = oldestProfiledFirst<Row>([
      { id: 1, profile_cursor_updated_at: '2026-12-01T00:00:00Z' },
      { id: 2, profile_cursor_updated_at: 'not a time' },
    ]).map((row) => row.id)
    expect(order).toEqual([2, 1])
  })

  it('keeps the order of equally old traders random', () => {
    const rows: Row[] = Array.from({ length: 6 }, (_, index) => ({
      id: index + 1,
      profile_cursor_updated_at: '2026-12-01T00:00:00Z',
    }))
    const random = jest.spyOn(Math, 'random')
    random.mockReturnValue(0)
    const low = oldestProfiledFirst(rows).map((row) => row.id)
    random.mockReturnValue(0.999)
    const high = oldestProfiledFirst(rows).map((row) => row.id)
    expect([...low].sort()).toEqual([1, 2, 3, 4, 5, 6])
    expect(low).not.toEqual(high)
  })

  it('does not reorder the input array', () => {
    const rows: Row[] = [
      { id: 1, profile_cursor_updated_at: '2026-12-03T00:00:00Z' },
      { id: 2, profile_cursor_updated_at: '2026-12-01T00:00:00Z' },
    ]
    oldestProfiledFirst(rows)
    expect(rows.map((row) => row.id)).toEqual([1, 2])
  })
})
