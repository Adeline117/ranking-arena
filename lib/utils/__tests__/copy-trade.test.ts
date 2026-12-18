import { ALL_SOURCES } from '@/lib/constants/exchanges'
import {
  getCopyTradeUrl,
  getDexUrl,
  hasProfileUrlTemplate,
  SOURCES_WITHOUT_PROFILE_PAGE,
} from '../copy-trade'

/**
 * arena.sources as read on 2026-12-17 (read-only): registry slug and, where
 * it differs, the public name rankings are published under
 * (meta.legacy_platform). The trader page passes the registry slug; list
 * pages and stored follows pass the public name. Add a row here when a source
 * is added to the registry.
 */
const REGISTRY_SOURCES: ReadonlyArray<readonly [slug: string, publicName: string | null]> = [
  ['binance_futures', null],
  ['binance_spot', null],
  ['binance_web3_bsc', 'binance_web3'],
  ['bingx_futures', 'bingx'],
  ['bingx_spot', null],
  ['bitfinex', null],
  ['bitget_bots_futures', null],
  ['bitget_bots_spot', null],
  ['bitget_cfd', null],
  ['bitget_futures', null],
  ['bitget_spot', null],
  ['bitmart_futures', null],
  ['bitunix_futures', 'bitunix'],
  ['blofin_futures', 'blofin'],
  ['blofin_spot', null],
  ['btcc_futures', 'btcc'],
  ['bybit_copytrade', 'bybit'],
  ['bybit_mt5', null],
  ['coinex_futures', 'coinex'],
  ['gate_cfd', null],
  ['gate_futures', 'gateio'],
  ['gmx', null],
  ['gtrade', null],
  ['htx_futures', null],
  ['htx_spot', null],
  ['hyperliquid', null],
  ['kucoin_futures', 'kucoin'],
  ['lbank_futures', 'lbank'],
  ['mexc_futures', 'mexc'],
  ['okx_futures', null],
  ['okx_spot', null],
  ['okx_web3_solana', null],
  ['phemex_futures', 'phemex'],
  ['toobit_futures', null],
  ['xt_futures', 'xt'],
  ['xt_spot', null],
]

const url = (source: string, id: string, handle?: string) =>
  getCopyTradeUrl(source, id, handle) ?? getDexUrl(source, id)

describe('every source either links to the trader page or says why not (#1635)', () => {
  const names = new Set<string>(ALL_SOURCES)
  for (const [slug, publicName] of REGISTRY_SOURCES) {
    names.add(slug)
    if (publicName) names.add(publicName)
  }

  it.each([...names].sort())('%s has a template or a recorded reason, not both', (name) => {
    const hasTemplate = hasProfileUrlTemplate(name)
    const reason = SOURCES_WITHOUT_PROFILE_PAGE[name]
    expect({ name, hasTemplate, hasReason: reason !== undefined }).toEqual({
      name,
      hasTemplate: reason === undefined,
      hasReason: !hasTemplate,
    })
    if (reason !== undefined) {
      expect(reason.trim().length).toBeGreaterThan(20)
      expect(url(name, '4321')).toBeNull()
    }
  })

  it.each(REGISTRY_SOURCES.filter(([, publicName]) => publicName !== null))(
    '%s and its public name %s build the same address',
    (slug, publicName) => {
      // bingx needs an account id; every other source takes any id.
      const id = slug.startsWith('bingx') ? '111_222' : '4321'
      expect(url(slug, id)).toBe(url(publicName as string, id))
    }
  )

  it('every template address changes with the trader', () => {
    for (const name of names) {
      if (!hasProfileUrlTemplate(name)) continue
      expect(url(name, '111_222')).not.toBe(url(name, '333_444'))
    }
  })

  it('lists no name that is unknown to the registry and the public source list', () => {
    for (const name of Object.keys(SOURCES_WITHOUT_PROFILE_PAGE)) {
      expect(names.has(name)).toBe(true)
    }
  })
})

describe('per-trader templates, by the id each adapter stores', () => {
  // Ids are from the adapters' recorded fixtures.
  it.each([
    ['btcc_futures', '4014355', 'https://www.btcc.com/en-US/copy-trading/4014355'],
    [
      'bitunix_futures',
      '348686117',
      'https://www.bitunix.com/zh-tw/copy-trading/profile/348686117',
    ],
    ['kucoin_futures', '1007359', 'https://www.kucoin.com/copytrading/trader-profile/1007359'],
    [
      'bitmart_futures',
      'UvNP-Ns4SE-wTpXeHzhlxA',
      'https://www.bitmart.com/en-US/ai/copy-trading/master-detail/UvNP-Ns4SE-wTpXeHzhlxA',
    ],
    ['lbank_futures', 'LBA1I18319', 'https://www.lbank.com/copy-trading/lead-trader/LBA1I18319'],
    ['phemex_futures', '9175175', 'https://phemex.com/copy-trading/follower-view/home?id=9175175'],
    [
      'blofin_futures',
      '27374913988',
      'https://blofin.com/copy-trade/details/27374913988?module=futures',
    ],
    ['blofin_spot', '4187422152', 'https://blofin.com/copy-trade/details/4187422152?module=spot'],
    [
      'bingx_futures',
      '1316650541126967299_1413302534032539651',
      'https://bingx.com/en/CopyTrading/1316650541126967299?accountEnum=BINGX_SWAP_FUTURES&apiIdentity=1413302534032539651',
    ],
    [
      'bingx_spot',
      '1316650541126967299_1413302534032539651',
      'https://bingx.com/en/CopyTrading/1316650541126967299?accountEnum=BINGX_SPOT&apiIdentity=1413302534032539651',
    ],
    [
      'binance_futures',
      '5237550357789132545',
      'https://www.binance.com/en/copy-trading/lead-details/5237550357789132545?type=um',
    ],
    [
      'binance_spot',
      '5237550357789132545',
      'https://www.binance.com/en/copy-trading/lead-details/5237550357789132545',
    ],
    ['okx_futures', 'F7A439D682904E33', 'https://www.okx.com/copy-trading/trader/F7A439D682904E33'],
    [
      'xt_futures',
      '4612442474598781734',
      'https://www.xt.com/en/copy-trading/trader/4612442474598781734',
    ],
  ])('%s', (source, id, expected) => {
    expect(getCopyTradeUrl(source, id)).toBe(expected)
  })

  it('URL-encodes a base64 bybit leaderMark', () => {
    expect(getCopyTradeUrl('bybit_copytrade', 'e+EN9Wug6XaphxcisER1Vg==')).toBe(
      'https://www.bybit.com/copyTrade/trade-center/detail?leaderMark=e%2BEN9Wug6XaphxcisER1Vg%3D%3D'
    )
  })

  it('builds no bingx address from a bare uid or a damaged account id', () => {
    expect(getCopyTradeUrl('bingx_futures', '1316650541126967299')).toBeNull()
    expect(getCopyTradeUrl('bingx_futures', '1_2_3')).toBeNull()
    expect(getCopyTradeUrl('bingx', 'abc_123')).toBeNull()
  })

  it('no longer answers with a listing or home page', () => {
    for (const source of ['toobit', 'toobit_futures', 'bitfinex']) {
      expect(getCopyTradeUrl(source, '4321')).toBeNull()
    }
  })
})

describe('getCopyTradeUrl（CEX）', () => {
  it('source 或 traderId 缺失 → null', () => {
    expect(getCopyTradeUrl(undefined, 't1')).toBeNull()
    expect(getCopyTradeUrl('', 't1')).toBeNull()
    expect(getCopyTradeUrl('binance_futures', '')).toBeNull()
  })

  it('大小写不敏感（内部 toLowerCase）', () => {
    expect(getCopyTradeUrl('BINANCE_FUTURES', 'ABC')).toBe(
      getCopyTradeUrl('binance_futures', 'ABC')
    )
    expect(getCopyTradeUrl('Bybit', 'X')).toBe(getCopyTradeUrl('bybit', 'X'))
  })

  it('etoro 用 traderHandle 优先，缺失时回退 traderId', () => {
    expect(getCopyTradeUrl('etoro', 'id1', 'coolTrader')).toBe(
      'https://www.etoro.com/people/coolTrader/portfolio'
    )
    expect(getCopyTradeUrl('etoro', 'id1')).toBe('https://www.etoro.com/people/id1/portfolio')
  })

  it('未知交易所 → null，对象原型上的名字也不算', () => {
    expect(getCopyTradeUrl('nonexistent_exchange', 't1')).toBeNull()
    expect(getCopyTradeUrl('constructor', 't1')).toBeNull()
    expect(getCopyTradeUrl('toString', 't1')).toBeNull()
  })

  it('DEX 源传给 CEX 函数 → null（不混淆）', () => {
    expect(getCopyTradeUrl('hyperliquid', 't1')).toBeNull()
  })
})

describe('getDexUrl', () => {
  it('source 缺失 → null', () => {
    expect(getDexUrl(undefined, 'addr')).toBeNull()
  })

  it('已知 DEX → 正确 URL 且嵌入地址', () => {
    expect(getDexUrl('hyperliquid', '0xabc')).toBe(
      'https://app.hyperliquid.xyz/explorer/address/0xabc'
    )
    expect(getDexUrl('gmx', '0x1')).toBe('https://app.gmx.io/#/actions/v2/0x1')
  })

  it('大小写不敏感', () => {
    expect(getDexUrl('HYPERLIQUID', '0xA')).toBe(getDexUrl('hyperliquid', '0xA'))
  })

  it('CEX 源传给 DEX 函数 → null', () => {
    expect(getDexUrl('binance_futures', 't1')).toBeNull()
  })

  it('未知 → null', () => {
    expect(getDexUrl('unknown_dex', 'a')).toBeNull()
  })
})
