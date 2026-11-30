/**
 * @jest-environment node
 *
 * The freshness sentinel reports host free space and checks for a database
 * restart (#725) before its DB query, so a database outage cannot hide either.
 */
import type { Job } from 'bullmq'

const mockQuery = jest.fn()
const mockReportHostDisk = jest.fn()

jest.mock('../../../connection', () => ({
  getConnection: jest.fn(() => ({ hgetall: jest.fn(async () => ({})), hsetnx: jest.fn() })),
}))
jest.mock('@/lib/ingest/db', () => ({
  getIngestPool: () => ({ query: mockQuery }),
  probeDatabasePostmasterStart: jest.fn(async () => 1_796_000_000_000),
}))
jest.mock('../../database-liveness', () => ({
  checkPostmasterRestartOnce: jest.fn(async (_redis: unknown, probe: () => Promise<number>) => {
    await probe()
    return 'unchanged'
  }),
}))
jest.mock('@/lib/ingest/alerting', () => ({ alert: jest.fn(async () => undefined) }))
jest.mock('../../region-coverage', () => ({
  alertUncoveredRegions: jest.fn(async () => []),
  alertScoringSilence: jest.fn(async () => ({ down: false, stalled: [] })),
}))
jest.mock('../../host-disk', () => ({
  reportHostDisk: (...args: unknown[]) => mockReportHostDisk(...args),
}))

import { processFreshness } from '../freshness-sentinel'

describe('processFreshness host disk', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => jest.restoreAllMocks())

  it('returns the disk reading with the run result', async () => {
    mockReportHostDisk.mockResolvedValue({ level: 'warning', freeGiB: 12 })
    mockQuery.mockResolvedValue({ rows: [] })
    await expect(processFreshness({} as Job)).resolves.toMatchObject({
      hostDisk: { level: 'warning', freeGiB: 12 },
      databaseRestart: 'unchanged',
    })
  })

  it('checks the disk before touching the database', async () => {
    mockReportHostDisk.mockResolvedValue({ level: 'ok', freeGiB: 40 })
    mockQuery.mockRejectedValue(new Error('database unavailable'))
    await expect(processFreshness({} as Job)).rejects.toThrow('database unavailable')
    expect(mockReportHostDisk).toHaveBeenCalledTimes(1)
  })
})
