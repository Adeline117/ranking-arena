import {
  BlockedUpstreamError,
  PacedGate,
  isBlockedStatus,
  resetSharedPacedGatesForTest,
  sharedPacedGate,
} from '../rate-limiter'

describe('PacedGate', () => {
  it('enforces the budget gap between request starts', async () => {
    const gate = new PacedGate({ budgetMs: 50, jitterMs: 1 })
    const t0 = Date.now()
    await gate.run(async () => 'a')
    await gate.run(async () => 'b')
    const elapsed = Date.now() - t0
    expect(elapsed).toBeGreaterThanOrEqual(45) // second call waited ~budget
  })

  it('resets consecutive blocks on success', async () => {
    const gate = new PacedGate({ budgetMs: 1, jitterMs: 1, backoffBaseMs: 1 })
    await expect(
      gate.run(async () => {
        throw new BlockedUpstreamError(429, 'http://x')
      })
    ).rejects.toThrow(BlockedUpstreamError)
    expect(gate.blocks).toBe(1)
    await gate.run(async () => 'ok')
    expect(gate.blocks).toBe(0)
  })

  it('backs off exponentially on consecutive blocks', async () => {
    const gate = new PacedGate({ budgetMs: 1, jitterMs: 1, backoffBaseMs: 40, backoffMaxMs: 1000 })
    const blocked = async () => {
      throw new BlockedUpstreamError(403, 'http://x')
    }
    await expect(gate.run(blocked)).rejects.toThrow() // backoff 40ms
    const t0 = Date.now()
    await expect(gate.run(blocked)).rejects.toThrow() // waited >=40, backoff 80
    expect(Date.now() - t0).toBeGreaterThanOrEqual(35)
    expect(gate.blocks).toBe(2)
  })

  it('does not back off for non-block errors', async () => {
    const gate = new PacedGate({ budgetMs: 1, jitterMs: 1 })
    await expect(
      gate.run(async () => {
        throw new Error('parse error')
      })
    ).rejects.toThrow('parse error')
    expect(gate.blocks).toBe(0)
  })
})

describe('isBlockedStatus', () => {
  it('classifies 401/403/429 as blocks', () => {
    expect(isBlockedStatus(403)).toBe(true)
    expect(isBlockedStatus(429)).toBe(true)
    expect(isBlockedStatus(401)).toBe(true)
    expect(isBlockedStatus(500)).toBe(false)
    expect(isBlockedStatus(200)).toBe(false)
  })
})

describe('shared PacedGate', () => {
  afterEach(() => resetSharedPacedGatesForTest())

  it('returns one gate per key and raises, never lowers, its budget', () => {
    const a = sharedPacedGate('bitget:tier-d', 100)
    const b = sharedPacedGate('bitget:tier-d', 50)
    const c = sharedPacedGate('bitget:tier-a', 100)
    expect(b).toBe(a)
    expect(c).not.toBe(a)
  })

  it('queues concurrent callers behind each other instead of firing together', async () => {
    const gate = new PacedGate({ budgetMs: 40, jitterMs: 1 })
    const starts: number[] = []
    const t0 = Date.now()
    await Promise.all([0, 1, 2].map(() => gate.run(async () => void starts.push(Date.now() - t0))))
    starts.sort((x, y) => x - y)
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(35)
    expect(starts[2] - starts[1]).toBeGreaterThanOrEqual(35)
  })

  it('holds callers already queued when another caller hits a block', async () => {
    const gate = new PacedGate({ budgetMs: 5, jitterMs: 1, backoffBaseMs: 120 })
    const t0 = Date.now()
    const first = gate
      .run(async () => {
        throw new BlockedUpstreamError(429, 'http://x')
      })
      .catch(() => 'blocked')
    let secondStart = -1
    const second = gate.run(async () => {
      secondStart = Date.now() - t0
    })
    await Promise.all([first, second])
    expect(secondStart).toBeGreaterThanOrEqual(110)
  })
})
