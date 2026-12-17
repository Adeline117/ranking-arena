const mockMaybeSingle = jest.fn()

jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: mockMaybeSingle }) }),
    }),
  }),
}))

import { generateMetadata } from '../layout'

describe('group layout metadata', () => {
  it('names a missing group with the same suffix as real group pages', async () => {
    mockMaybeSingle.mockResolvedValue({ data: null, error: null })

    const meta = await generateMetadata({ params: Promise.resolve({ id: 'missing' }) })

    expect(meta.title).toBe('Group Not Found · Arena')
    expect(meta.robots).toEqual({ index: false, follow: false })
  })

  it('titles a real group "<name> · Arena"', async () => {
    mockMaybeSingle.mockResolvedValue({
      data: { name: 'Swing Club', description: null, member_count: 3 },
      error: null,
    })

    const meta = await generateMetadata({ params: Promise.resolve({ id: 'g1' }) })

    expect(meta.title).toBe('Swing Club · Arena')
  })
})
