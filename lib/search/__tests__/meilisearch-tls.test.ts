import { meilisearchFetchFromEnv, pinnedCaFetch } from '../meilisearch-tls'

const PEM = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n'

describe('meilisearch pinned CA fetch', () => {
  it('keeps the global fetch when MEILISEARCH_CA_FILE is unset or blank', () => {
    expect(meilisearchFetchFromEnv({})).toBeUndefined()
    expect(meilisearchFetchFromEnv({ MEILISEARCH_CA_FILE: '  ' })).toBeUndefined()
  })

  it('reads the named PEM file and returns a pinned fetch', () => {
    const read = jest.fn(() => PEM)
    const f = meilisearchFetchFromEnv({ MEILISEARCH_CA_FILE: '/x/ca.crt' }, read)
    expect(read).toHaveBeenCalledWith('/x/ca.crt')
    expect(typeof f).toBe('function')
  })

  it('refuses a file that is not a PEM certificate instead of silently disabling verification', () => {
    expect(() => pinnedCaFetch('not a cert')).toThrow(/PEM certificate/)
    expect(() =>
      meilisearchFetchFromEnv({ MEILISEARCH_CA_FILE: '/x/ca.crt' }, () => 'garbage')
    ).toThrow(/PEM certificate/)
  })
})
