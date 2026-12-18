/**
 * @jest-environment node
 */
import {
  AVATAR_MIRROR_ALLOWED_HOSTS,
  AVATAR_MIRROR_MAX_BYTES,
  classifyAvatarOrigin,
  isAllowedAvatarMirrorUrl,
  isExchangeDefaultAvatarUrl,
  selectAvatarMirrorBatch,
  validateAvatarContent,
  type AvatarMirrorCandidate,
} from '../avatar-mirror-policy'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3])
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1])

describe('avatar mirror host allowlist', () => {
  it.each([
    'https://public.bnbstatic.com/image/pgc/a.png',
    'https://s1.bycsi.com/app/avatar/1.jpg',
    'https://qrc.bgstatic.com/otc/images/1.png',
    'https://gavatar.staticimgs.com/x',
    'https://PUBLIC.BNBSTATIC.COM/a.png',
    'https://static.okx.com:443/cdn/a.png',
    'https://static.phemex.com/pubimg/prod/avatar/u-7102890/690de4e3.jpg',
  ])('allows %s', (raw) => expect(isAllowedAvatarMirrorUrl(new URL(raw))).toBe(true))

  it.each([
    ['plain http', 'http://public.bnbstatic.com/a.png'],
    ['suffix lookalike', 'https://public.bnbstatic.com.evil.test/a.png'],
    ['prefix lookalike', 'https://evilpublic.bnbstatic.com/a.png'],
    ['unlisted subdomain', 'https://other.bnbstatic.com/a.png'],
    ['registrable domain only', 'https://bnbstatic.com/a.png'],
    ['credentials', 'https://user:pass@public.bnbstatic.com/a.png'],
    ['non-default port', 'https://public.bnbstatic.com:8443/a.png'],
    ['our own storage', 'https://abc.supabase.co/storage/v1/object/public/trader-avatars/a.png'],
    ['loopback', 'https://127.0.0.1/a.png'],
    ['metadata address', 'https://169.254.169.254/latest/meta-data'],
    ['localhost', 'https://localhost/a.png'],
    ['data uri', 'data:image/png;base64,AAAA'],
    ['file', 'file:///etc/passwd'],
  ])('rejects %s', (_name, raw) => expect(isAllowedAvatarMirrorUrl(new URL(raw))).toBe(false))

  it('lists only exact lower-case hostnames', () => {
    for (const host of AVATAR_MIRROR_ALLOWED_HOSTS) {
      expect(host).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/)
    }
  })
})

describe('exchange default avatars', () => {
  it.each([
    'https://public.bnbstatic.com/static/images/avatar-default.png',
    'https://img.bgstatic.com/multiLang/default-avatar.png',
    'https://public.bnbstatic.com/image/square-default-avatar.svg',
    'https://qrc.bgstatic.com/avatar_default/3.png',
    'https://s1.bycsi.com/deadpool/image-9f2c.png',
    'https://img.bitunix.com/config/masert_avatar_4.png',
    'https://img.bgstatic.com/Default-Avatar.PNG',
  ])('skips %s', (raw) => {
    expect(isExchangeDefaultAvatarUrl(raw)).toBe(true)
    expect(classifyAvatarOrigin(raw)).toEqual({ eligible: false, reason: 'default_avatar' })
  })

  it('keeps a real avatar on the same host eligible', () => {
    const verdict = classifyAvatarOrigin('https://s1.bycsi.com/app/user/9f2c.png')
    expect(verdict.eligible).toBe(true)
  })

  it.each([null, undefined, '', '   ', 'not a url', '/icons/exchanges/bitget.png'])(
    'treats %p as an invalid origin',
    (raw) => expect(classifyAvatarOrigin(raw)).toEqual({ eligible: false, reason: 'invalid_url' })
  )

  it('reports a non-allowlisted host', () => {
    expect(classifyAvatarOrigin('https://cdn.unknown-exchange.test/a.png')).toEqual({
      eligible: false,
      reason: 'host_not_allowlisted',
    })
  })
})

describe('avatar content validation', () => {
  it('accepts a PNG and takes type and extension from the bytes', () => {
    expect(validateAvatarContent('image/jpeg; charset=binary', PNG)).toEqual({
      ok: true,
      mime: 'image/png',
      extension: 'png',
    })
    expect(validateAvatarContent('IMAGE/JPEG', JPEG)).toEqual({
      ok: true,
      mime: 'image/jpeg',
      extension: 'jpg',
    })
  })

  it.each(['application/octet-stream', 'Binary/Octet-Stream; charset=binary'])(
    'lets the bytes decide for the generic binary type %p (#951)',
    (type) => {
      expect(validateAvatarContent(type, PNG)).toEqual({
        ok: true,
        mime: 'image/png',
        extension: 'png',
      })
      const html = new TextEncoder().encode('<!DOCTYPE html><html></html>')
      expect(validateAvatarContent(type, html)).toEqual({
        ok: false,
        reason: 'not_a_raster_image',
      })
    }
  )

  it.each(['text/html', 'application/json', 'text/plain', '', null, undefined])(
    'rejects declared content type %p even when the bytes are an image',
    (type) =>
      expect(validateAvatarContent(type, PNG)).toEqual({
        ok: false,
        reason: 'not_image_content_type',
      })
  )

  it('rejects an empty body', () => {
    expect(validateAvatarContent('image/png', new Uint8Array(0))).toEqual({
      ok: false,
      reason: 'empty',
    })
  })

  it('rejects a body over the size cap', () => {
    const big = new Uint8Array(AVATAR_MIRROR_MAX_BYTES + 1)
    big.set(PNG)
    expect(validateAvatarContent('image/png', big)).toEqual({ ok: false, reason: 'too_large' })
  })

  it('rejects HTML and SVG served as an image', () => {
    const html = new TextEncoder().encode('<!DOCTYPE html><html><script>alert(1)</script></html>')
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')
    expect(validateAvatarContent('image/png', html)).toEqual({
      ok: false,
      reason: 'not_a_raster_image',
    })
    expect(validateAvatarContent('image/svg+xml', svg)).toEqual({
      ok: false,
      reason: 'not_a_raster_image',
    })
  })
})

describe('bounded batch selection', () => {
  const row = (id: number, bestRank: number, url: string): AvatarMirrorCandidate => ({
    id,
    source_slug: 'bybit',
    exchange_trader_id: `t${id}`,
    avatar_url_origin: url,
    best_rank: bestRank,
  })
  const real = (id: number, bestRank: number) =>
    row(id, bestRank, `https://s1.bycsi.com/app/user/${id}.png`)

  it('never selects more than the batch size and takes the best ranks first', () => {
    const candidates = [real(5, 50), real(1, 3), real(4, 40), real(2, 1), real(3, 2)]
    const selection = selectAvatarMirrorBatch(candidates, 3)
    expect(selection.batch.map((entry) => entry.row.id)).toEqual([2, 3, 1])
    expect(selection.deferred).toBe(2)
  })

  it('passes over default avatars and unknown hosts without using up the batch', () => {
    const candidates = [
      row(1, 1, 'https://s1.bycsi.com/deadpool/image-1.png'),
      row(2, 2, 'https://cdn.unknown-exchange.test/2.png'),
      row(3, 3, 'https://cdn.unknown-exchange.test/3.png'),
      row(4, 4, 'nope'),
      real(5, 5),
      real(6, 6),
    ]
    const selection = selectAvatarMirrorBatch(candidates, 2)
    expect(selection.batch.map((entry) => entry.row.id)).toEqual([5, 6])
    expect(selection.skippedDefault).toBe(1)
    expect(selection.skippedInvalidUrl).toBe(1)
    expect(selection.skippedHosts).toEqual({ 'cdn.unknown-exchange.test': 2 })
    expect(selection.deferred).toBe(0)
  })

  it('selects a trader once even when the candidate list repeats it', () => {
    const selection = selectAvatarMirrorBatch([real(1, 1), real(1, 9)], 10)
    expect(selection.batch).toHaveLength(1)
  })

  it('returns an empty batch for no candidates', () => {
    expect(selectAvatarMirrorBatch([], 10).batch).toEqual([])
  })
})

describe('hosts and defaults seen on the first production run (#951)', () => {
  it('allows the five hosts the job reported as skipped for published traders', () => {
    for (const url of [
      'https://public-1306379396.file.myqcloud.com/image/avatar/202508/048c88ced75527ca8b5ec431a12bf05c.jpg',
      'https://static.bscdnweb.com/static/images/profile/avatar_01.png',
      'https://s2.blofin.com/static/user/img/profile/157d793aaef345f4acdad4e33a52f7af.png',
      'https://www.lbank.com/static-old-backend/imageRepository/SystemProfilePhoto/avatar_252.png',
      'https://img.gatenft.io/resized-image/7359fb38f57fc06d93152870d61179c3.jpg',
    ]) {
      expect(isAllowedAvatarMirrorUrl(new URL(url))).toBe(true)
    }
    // Still exact-host: neither a sibling subdomain nor a suffix trick passes.
    expect(isAllowedAvatarMirrorUrl(new URL('https://lbank.com/a.png'))).toBe(false)
    expect(isAllowedAvatarMirrorUrl(new URL('https://s2.blofin.com.evil.test/a.png'))).toBe(false)
  })

  it('treats the Blofin default portrait as a default, not a profile picture', () => {
    expect(isExchangeDefaultAvatarUrl('https://s2.blofin.com/static/user/img/default3.png')).toBe(
      true
    )
    expect(
      isExchangeDefaultAvatarUrl(
        'https://s2.blofin.com/static/user/img/profile/157d793aaef345f4acdad4e33a52f7af.png'
      )
    ).toBe(false)
  })
})
