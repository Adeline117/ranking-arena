import { afterClearPredicate, countUnreadByConversation, totalUnread } from '../unread-messages'

describe('unread direct-message counting', () => {
  it('counts every unread row when nothing was cleared', () => {
    const counts = countUnreadByConversation(
      [
        { conversation_id: 'a', created_at: '2026-12-01T00:00:00Z' },
        { conversation_id: 'a', created_at: '2026-12-02T00:00:00Z' },
        { conversation_id: 'b', created_at: '2026-12-02T00:00:00Z' },
      ],
      []
    )
    expect(counts.get('a')).toBe(2)
    expect(counts.get('b')).toBe(1)
    expect(totalUnread(counts)).toBe(3)
  })

  it('drops messages at or before the clear point and keeps newer ones', () => {
    const counts = countUnreadByConversation(
      [
        { conversation_id: 'a', created_at: '2026-12-01T00:00:00Z' },
        { conversation_id: 'a', created_at: '2026-12-05T00:00:00Z' },
        { conversation_id: 'a', created_at: '2026-12-06T00:00:00Z' },
      ],
      [{ conversation_id: 'a', cleared_before: '2026-12-05T00:00:00Z' }]
    )
    expect(counts.get('a')).toBe(1)
  })

  it('applies a clear point only to its own conversation', () => {
    const counts = countUnreadByConversation(
      [
        { conversation_id: 'a', created_at: '2026-12-01T00:00:00Z' },
        { conversation_id: 'b', created_at: '2026-12-01T00:00:00Z' },
      ],
      [{ conversation_id: 'a', cleared_before: '2026-12-05T00:00:00Z' }]
    )
    expect(counts.has('a')).toBe(false)
    expect(counts.get('b')).toBe(1)
  })

  it('ignores a marker row with no clear point', () => {
    const isAfterClear = afterClearPredicate([{ conversation_id: 'a', cleared_before: null }])
    expect(isAfterClear('a', '2026-12-01T00:00:00Z')).toBe(true)
  })

  it('treats a missing timestamp as not after a clear point', () => {
    const isAfterClear = afterClearPredicate([
      { conversation_id: 'a', cleared_before: '2026-12-05T00:00:00Z' },
    ])
    expect(isAfterClear('a', null)).toBe(false)
    expect(isAfterClear('b', null)).toBe(true)
  })
})
