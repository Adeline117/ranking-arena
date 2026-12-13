import { readSavedFilter, readSavedFilterList } from '../saved-filters-response'

const row = { id: 'f1', name: 'n', filter_config: { roi_min: 1 } }

describe('saved-filters response readers', () => {
  it('reads the POST row from the withAuth envelope', () => {
    expect(readSavedFilter({ success: true, data: { filter: row, created: true } })).toEqual(row)
  })

  it('returns null for the unwrapped shape the old client assumed', () => {
    expect(readSavedFilter({ filter: row })).toBeNull()
  })

  it('returns null for a missing or malformed row', () => {
    expect(readSavedFilter({ success: true, data: {} })).toBeNull()
    expect(readSavedFilter({ success: true, data: { filter: { id: 'x' } } })).toBeNull()
    expect(readSavedFilter(null)).toBeNull()
  })

  it('reads the GET list and drops malformed rows', () => {
    expect(
      readSavedFilterList({ success: true, data: { filters: [row, null, { id: 1 }] } })
    ).toEqual([row])
  })

  it('returns an empty list when the envelope carries no list', () => {
    expect(readSavedFilterList({ success: true, data: {} })).toEqual([])
    expect(readSavedFilterList(undefined)).toEqual([])
  })
})
