import {
  HEAVY_PUBLICATION_ROWS,
  HeavyPublicationGate,
  heavyPublicationCapacity,
} from '../heavy-publication-gate'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const flush = () => new Promise((r) => setTimeout(r, 0))
const HEAVY = HEAVY_PUBLICATION_ROWS

describe('HeavyPublicationGate (#1698)', () => {
  it('runs large publications one at a time at capacity 1', async () => {
    const gate = new HeavyPublicationGate(1)
    const first = deferred()
    const order: string[] = []
    const a = gate.run(HEAVY, [], async () => {
      order.push('a:start')
      await first.promise
      order.push('a:end')
    })
    const b = gate.run(HEAVY + 1, [], async () => {
      order.push('b:start')
    })
    await flush()
    expect(order).toEqual(['a:start'])
    expect(gate.inFlight).toBe(1)
    expect(gate.queued).toBe(1)
    first.resolve()
    await Promise.all([a, b])
    expect(order).toEqual(['a:start', 'a:end', 'b:start'])
    expect(gate.inFlight).toBe(0)
    expect(gate.queued).toBe(0)
  })

  it('never queues a small publication behind a large one', async () => {
    const gate = new HeavyPublicationGate(1)
    const hold = deferred()
    const big = gate.run(HEAVY, [], () => hold.promise)
    await flush()
    await expect(gate.run(HEAVY - 1, [], async () => 'small')).resolves.toBe('small')
    hold.resolve()
    await big
  })

  it('allows up to capacity large publications at once', async () => {
    const gate = new HeavyPublicationGate(2)
    const hold = deferred()
    const started: number[] = []
    const runs = [1, 2, 3].map((n) =>
      gate.run(HEAVY, [], async () => {
        started.push(n)
        await hold.promise
      })
    )
    await flush()
    expect(started).toEqual([1, 2])
    hold.resolve()
    await Promise.all(runs)
    expect(started).toEqual([1, 2, 3])
  })

  it('releases the slot when a publication throws', async () => {
    const gate = new HeavyPublicationGate(1)
    await expect(
      gate.run(HEAVY, [], async () => {
        throw new Error('boom')
      })
    ).rejects.toThrow('boom')
    expect(gate.inFlight).toBe(0)
    await expect(gate.run(HEAVY, [], async () => 'next')).resolves.toBe('next')
  })

  it('cancels a queued wait without running it or leaking the slot', async () => {
    const gate = new HeavyPublicationGate(1)
    const hold = deferred()
    const big = gate.run(HEAVY, [], () => hold.promise)
    const controller = new AbortController()
    const work = jest.fn(async () => 'never')
    const waiting = gate.run(HEAVY, [undefined, controller.signal], work)
    await flush()
    expect(gate.queued).toBe(1)
    controller.abort(new Error('claim lost'))
    await expect(waiting).rejects.toThrow('claim lost')
    expect(work).not.toHaveBeenCalled()
    expect(gate.queued).toBe(0)
    hold.resolve()
    await big
    expect(gate.inFlight).toBe(0)
  })

  it('rejects at once when a signal is already aborted', async () => {
    const gate = new HeavyPublicationGate(1)
    const controller = new AbortController()
    controller.abort()
    const work = jest.fn(async () => 'never')
    await expect(gate.run(HEAVY, [controller.signal], work)).rejects.toThrow(/aborted/)
    expect(work).not.toHaveBeenCalled()
    expect(gate.inFlight).toBe(0)
  })

  it('reads capacity from the environment value with a safe default and ceiling', () => {
    expect(heavyPublicationCapacity(undefined)).toBe(1)
    expect(heavyPublicationCapacity('0')).toBe(1)
    expect(heavyPublicationCapacity('abc')).toBe(1)
    expect(heavyPublicationCapacity('2')).toBe(2)
    expect(heavyPublicationCapacity('99')).toBe(4)
  })
})
