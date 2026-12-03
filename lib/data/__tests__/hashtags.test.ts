/**
 * hashtags — 标签提取/同步/热门/按标签取帖。
 * 回归锁:HASHTAG_REGEX 曾是 \w(ASCII-only),#比特币 等 CJK 标签被静默丢弃
 * (与 search-sanitize CJK 盲区同款 footgun)。现为 \p{L}\p{N}_ Unicode-aware。
 */

jest.mock('@/lib/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }))

import {
  extractHashtags,
  getTrendingHashtags,
  getPostsByHashtag,
  probePublicHashtag,
} from '../hashtags'
import type { SupabaseClient } from '@supabase/supabase-js'

describe('extractHashtags', () => {
  it('英文标签提取 + 小写归一 + 去重', () => {
    expect(extractHashtags('Buy #BTC now! #btc #ETH')).toEqual(['btc', 'eth'])
  })

  it('CJK 标签(回归锁:修复前 \\w 提取不到)', () => {
    expect(extractHashtags('看好 #比特币 和 #以太坊')).toEqual(['比特币', '以太坊'])
    expect(extractHashtags('#ビットコイン いいね')).toEqual(['ビットコイン'])
    expect(extractHashtags('#비트코인 좋아요')).toEqual(['비트코인'])
  })

  it('混合中英数字下划线', () => {
    expect(extractHashtags('#BTC合约 #alpha_2026')).toEqual(['btc合约', 'alpha_2026'])
  })

  it('空文本/无标签 → []', () => {
    expect(extractHashtags('')).toEqual([])
    expect(extractHashtags('no tags here')).toEqual([])
  })

  it('超 30 字符截断在 30(regex 上限)', () => {
    const long = 'x'.repeat(35)
    const [tag] = extractHashtags(`#${long}`)
    expect(tag).toHaveLength(30)
  })

  it('# 后跟标点/空格 → 不是标签', () => {
    expect(extractHashtags('# not-a-tag #!bang')).toEqual([])
  })

  it('纯数字 #1 / #261 是名次不是话题;含字母的 #1inch 仍是标签', () => {
    expect(extractHashtags('the #1 trader, 排名 #261 #_1')).toEqual([])
    expect(extractHashtags('#1inch #2026牛市')).toEqual(['1inch', '2026牛市'])
  })
})

/** 队列式 mock(路由按表名) */
function queueClient(
  queues: Record<string, Array<{ data?: unknown; error?: unknown; count?: number }>>
) {
  const rpc = jest.fn((functionName: string) =>
    Promise.resolve({
      data: functionName === 'can_service_actor_read_post' ? true : null,
      error: null,
    })
  )
  const from = jest.fn((table: string) => {
    const q = queues[table] ?? []
    const resp = q.length > 1 ? q.shift()! : (q[0] ?? { data: [] })
    const p = Promise.resolve({
      data: resp.data ?? null,
      error: resp.error ?? null,
      count: resp.count,
    })
    const obj: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'in', 'gt', 'order', 'upsert', 'range']) obj[m] = () => obj
    obj.limit = () => p
    obj.maybeSingle = () => p
    obj.then = (...args: Parameters<Promise<unknown>['then']>) => p.then(...args)
    return obj
  })
  return { client: { from, rpc } as unknown as SupabaseClient, from, rpc }
}

describe('getTrendingHashtags', () => {
  it('返回数据;error → []', async () => {
    const ok = queueClient({ hashtags: [{ data: [{ id: '1', tag: 'btc', post_count: 5 }] }] })
    expect(await getTrendingHashtags(ok.client)).toHaveLength(1)
    const bad = queueClient({ hashtags: [{ data: null, error: { message: 'x' } }] })
    expect(await getTrendingHashtags(bad.client)).toEqual([])
  })
})

describe('getPostsByHashtag', () => {
  it('标签不存在 → 空结果', async () => {
    const { client } = queueClient({ hashtags: [{ data: null }] })
    expect(await getPostsByHashtag(client, 'ghost')).toEqual({ posts: [], total: 0 })
  })

  it('输入标签被 lowercase 后查询(与提取归一一致)', async () => {
    const { client } = queueClient({
      hashtags: [{ data: { id: 'h1' } }],
      post_hashtags: [{ data: [{ post_id: 'p1' }], count: 1 }],
      posts: [{ data: [{ id: 'p1', author_id: 'u1', title: 't' }] }],
      user_profiles: [{ data: [{ id: 'u1', handle: 'alice', avatar_url: null }] }],
    })
    const r = await getPostsByHashtag(client, 'BTC')
    expect(r.total).toBe(1)
    expect((r.posts[0] as { author: { handle: string } }).author.handle).toBe('alice')
  })

  it('作者 profile 缺失 → author null 不崩', async () => {
    const { client } = queueClient({
      hashtags: [{ data: { id: 'h1' } }],
      post_hashtags: [{ data: [{ post_id: 'p1' }], count: 1 }],
      posts: [{ data: [{ id: 'p1', author_id: 'u-ghost' }] }],
      user_profiles: [{ data: [] }],
    })
    const r = await getPostsByHashtag(client, 'btc')
    expect((r.posts[0] as { author: unknown }).author).toBeNull()
  })

  it('service audience 拒绝时不返回帖子或查询作者资料', async () => {
    const queued = queueClient({
      hashtags: [{ data: { id: 'h1' } }],
      post_hashtags: [{ data: [{ post_id: 'private-post' }], count: 1 }],
      posts: [{ data: [{ id: 'private-post', author_id: 'private-author' }] }],
    })
    queued.rpc.mockResolvedValue({ data: false, error: null })

    const result = await getPostsByHashtag(queued.client, 'btc')

    expect(result.posts).toEqual([])
    expect(queued.from).not.toHaveBeenCalledWith('user_profiles')
    expect(queued.rpc).toHaveBeenCalledWith('can_service_actor_read_post', {
      p_post_id: 'private-post',
      p_actor_id: null,
    })
  })
})

describe('probePublicHashtag', () => {
  it('没有这个话题 / 话题下没有帖子 → missing', async () => {
    const noTag = queueClient({ hashtags: [{ data: null }] })
    expect(await probePublicHashtag(noTag.client, 'ghost')).toBe('missing')

    const noPosts = queueClient({
      hashtags: [{ data: { id: 'h1' } }],
      post_hashtags: [{ data: [] }],
    })
    expect(await probePublicHashtag(noPosts.client, 'btc')).toBe('missing')
  })

  it('至少一条公开可读帖子 → exists', async () => {
    const { client } = queueClient({
      hashtags: [{ data: { id: 'h1' } }],
      post_hashtags: [{ data: [{ post_id: 'p1' }] }],
      posts: [{ data: [{ id: 'p1', author_id: 'u1', group_id: null }] }],
    })
    expect(await probePublicHashtag(client, 'BTC')).toBe('exists')
  })

  it('帖子都不对公众可读 → missing(与不存在的话题同一结论,不泄露私有帖子的存在)', async () => {
    const queued = queueClient({
      hashtags: [{ data: { id: 'h1' } }],
      post_hashtags: [{ data: [{ post_id: 'private-post' }] }],
      posts: [{ data: [{ id: 'private-post', author_id: 'u1', group_id: 'g1' }] }],
    })
    queued.rpc.mockResolvedValue({ data: false, error: null })
    expect(await probePublicHashtag(queued.client, 'btc')).toBe('missing')
  })

  it.each(['hashtags', 'post_hashtags', 'posts'])(
    '%s 查询出错 → unknown,绝不当成 missing(否则数据库抖动会把真实话题 404)',
    async (failingTable) => {
      const queues: Record<string, Array<{ data?: unknown; error?: unknown }>> = {
        hashtags: [{ data: { id: 'h1' } }],
        post_hashtags: [{ data: [{ post_id: 'p1' }] }],
        posts: [{ data: [{ id: 'p1', author_id: 'u1', group_id: null }] }],
      }
      queues[failingTable] = [{ data: null, error: { message: 'boom' } }]
      const { client } = queueClient(queues)
      expect(await probePublicHashtag(client, 'btc')).toBe('unknown')
    }
  )

  it('客户端抛异常 → unknown', async () => {
    const client = {
      from: () => {
        throw new Error('connection reset')
      },
    } as unknown as SupabaseClient
    expect(await probePublicHashtag(client, 'btc')).toBe('unknown')
  })
})
