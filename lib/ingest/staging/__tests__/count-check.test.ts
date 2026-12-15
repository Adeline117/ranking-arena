jest.mock('../../db', () => ({ getIngestPool: jest.fn() }))

import { getIngestPool } from '../../db'
import {
  COUNT_POPULATION_PROOF_META_KEY,
  COUNT_POPULATION_PROOF_REPORTED_TOTAL,
  COUNT_REPORTED_TOTAL_CORROBORATED_META_KEY,
  SHIFT_QUORUM_MAX_AGE_DAYS,
  median,
  evaluateCount,
  getCountBaseline,
} from '../count-check'

const mockQuery = jest.fn()
const mockGetIngestPool = jest.mocked(getIngestPool)

beforeEach(() => {
  mockQuery.mockReset()
  mockGetIngestPool.mockClear()
  mockGetIngestPool.mockReturnValue({ query: mockQuery } as never)
})

describe('median', () => {
  it('空数组 → null', () => {
    expect(median([])).toBeNull()
  })

  it('奇数长度 → 中位', () => {
    expect(median([3, 1, 2])).toBe(2)
    expect(median([5])).toBe(5)
  })

  it('偶数长度 → 两中位均值', () => {
    expect(median([1, 2, 3, 4])).toBe(2.5)
    expect(median([10, 20])).toBe(15)
  })

  it('不修改入参（拷贝后排序）', () => {
    const input = [3, 1, 2]
    median(input)
    expect(input).toEqual([3, 1, 2]) // 原数组顺序不变
  })

  it('负数/混合正确排序', () => {
    expect(median([-5, 0, 5])).toBe(0)
    expect(median([-10, -20, -30])).toBe(-20)
  })
})

describe('evaluateCount — 发布门', () => {
  it('baseline=null → pass（无基线可比，放行）', () => {
    const v = evaluateCount(100, null)
    expect(v.passed).toBe(true)
    expect(v.deviationPct).toBeNull()
    expect(v.baselineUsed).toBeNull()
  })

  it('0 行快照永不通过（含 baseline=null 的新源自举期）', () => {
    expect(evaluateCount(0, null).passed).toBe(false)
    expect(evaluateCount(0, 0).passed).toBe(false)
    expect(evaluateCount(0, null, 30).passed).toBe(false)
    const v = evaluateCount(0, 40)
    expect(v.passed).toBe(false)
    expect(v.deviationPct).toBe(100)
    expect(evaluateCount(Number.NaN, null).passed).toBe(false)
  })

  it('baseline<=0 → pass（无效基线，放行）', () => {
    expect(evaluateCount(100, 0).passed).toBe(true)
    expect(evaluateCount(100, -5).passed).toBe(true)
  })

  it('actual 与 baseline 一致 → pass，偏差 0', () => {
    const v = evaluateCount(1000, 1000)
    expect(v.passed).toBe(true)
    expect(v.deviationPct).toBe(0)
  })

  it('偏差在 ±10% 内 → pass', () => {
    expect(evaluateCount(1050, 1000).passed).toBe(true) // 5%
    expect(evaluateCount(950, 1000).passed).toBe(true) // 5%
  })

  it('偏差恰好 10% → pass（<= 边界含等号）', () => {
    const v = evaluateCount(1100, 1000)
    expect(v.deviationPct).toBe(10)
    expect(v.passed).toBe(true)
  })

  it('偏差 >10% → fail（截断爬取不发布）', () => {
    const v = evaluateCount(1200, 1000)
    expect(v.deviationPct).toBeCloseTo(20)
    expect(v.passed).toBe(false)
  })

  it.each([
    [5, 8, true],
    [5, 9, false],
    [5, 10, false],
    [6, 8, true],
    [6, 9, true],
    [6, 10, false],
    [8, 10, true],
    [25, 28, true],
    [26, 29, false],
  ])('小榜向上扩张 baseline=%i actual=%i → passed=%s', (baseline, actual, passed) => {
    expect(evaluateCount(actual, baseline).passed).toBe(passed)
  })

  it.each([
    [20, 26],
    [21, 26],
  ])('小榜相对增长 baseline=%i actual=%i 放行', (baseline, actual) => {
    expect(evaluateCount(actual, baseline).passed).toBe(true)
  })

  it('小榜放宽不外溢到大榜', () => {
    expect(evaluateCount(1200, 1000).passed).toBe(false)
    expect(evaluateCount(34, 26).passed).toBe(false)
  })

  it('骤降（爬取只拿到一半）→ fail', () => {
    const v = evaluateCount(500, 1000)
    expect(v.passed).toBe(false)
    expect(v.baselineUsed).toBe(1000)
  })

  it.each([
    [6, 2],
    [20, 10],
    [21, 15],
  ])('小榜真实截断 baseline=%i actual=%i 仍拒绝', (baseline, actual) => {
    expect(evaluateCount(actual, baseline).passed).toBe(false)
  })

  it('自定义 maxDeviationPct 生效', () => {
    expect(evaluateCount(1200, 1000, 30).passed).toBe(true) // 20% < 30%
    expect(evaluateCount(1400, 1000, 30).passed).toBe(false) // 40% > 30%
  })
})

describe('getCountBaseline — 独立观测周期', () => {
  const passingBaseline = [
    { actual_count: 100, cycle_id: 'pass-c' },
    { actual_count: 100, cycle_id: 'pass-b' },
    { actual_count: 100, cycle_id: 'pass-a' },
  ]

  it('第三个独立周期把当前观测计入 level-shift 证据', async () => {
    mockQuery.mockResolvedValueOnce({ rows: passingBaseline }).mockResolvedValueOnce({
      rows: [
        { actual_count: 130, cycle_id: 'shift-b', explicit_cycle: true },
        { actual_count: 130, cycle_id: 'shift-a', explicit_cycle: true },
      ],
    })

    await expect(
      getCountBaseline(19, 30, 100, { actualCount: 130, cycleId: 'shift-c' })
    ).resolves.toEqual({ baseline: 130, isBootstrap: false, shifted: true })

    expect(mockQuery.mock.calls[1][1]).toEqual([19, 30, 2, false, 'shift-c', null])
  })

  it('传入事务 executor 时 baseline 与 shift 查询都只走该 executor', async () => {
    const transactionQuery = jest
      .fn()
      .mockResolvedValueOnce({ rows: passingBaseline })
      .mockResolvedValueOnce({
        rows: [
          { actual_count: 130, cycle_id: 'shift-b', explicit_cycle: true },
          { actual_count: 130, cycle_id: 'shift-a', explicit_cycle: true },
        ],
      })

    await expect(
      getCountBaseline(19, 30, 100, { actualCount: 130, cycleId: 'shift-c' }, {
        query: transactionQuery,
      } as never)
    ).resolves.toEqual({ baseline: 130, isBootstrap: false, shifted: true })

    expect(mockGetIngestPool).not.toHaveBeenCalled()
    expect(mockQuery).not.toHaveBeenCalled()
    expect(transactionQuery).toHaveBeenCalledTimes(2)
    expect(transactionQuery.mock.calls[0][1]).toEqual([19, 30, 7, true, 'shift-c', null])
    expect(transactionQuery.mock.calls[1][1]).toEqual([19, 30, 2, false, 'shift-c', null])
  })

  it('同一 BullMQ cycle 的 retry 被排除，不能凑 level-shift quorum', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: passingBaseline })
      // The SQL returns at most one row per other cycle. Prior attempts carrying
      // the current cycle id are excluded before LIMIT.
      .mockResolvedValueOnce({
        rows: [{ actual_count: 130, cycle_id: 'shift-prior', explicit_cycle: true }],
      })

    await expect(
      getCountBaseline(19, 30, 100, { actualCount: 130, cycleId: 'same-job' })
    ).resolves.toEqual({ baseline: 100, isBootstrap: false })

    const sql = String(mockQuery.mock.calls[1][0])
    expect(sql).toContain('DISTINCT ON (cycle_id)')
    expect(sql).toContain('cycle_id <> $5')
    expect(mockQuery.mock.calls[1][1]).toEqual([19, 30, 2, false, 'same-job', null])
  })

  it('quorum 只取最近 SHIFT_QUORUM_MAX_AGE_DAYS 天的观测；通过基线不受此限', async () => {
    mockQuery.mockResolvedValueOnce({ rows: passingBaseline }).mockResolvedValueOnce({ rows: [] })

    await expect(
      getCountBaseline(26, 30, null, { actualCount: 224, cycleId: 'phemex-now' })
    ).resolves.toEqual({ baseline: 100, isBootstrap: false })

    const window = `scraped_at >= statement_timestamp() - interval '${SHIFT_QUORUM_MAX_AGE_DAYS} days'`
    // One statement serves both reads; $4 (passedOnly) switches the window off
    // for the passing baseline and on for the quorum.
    for (const call of mockQuery.mock.calls) {
      expect(String(call[0])).toContain(`($4::boolean\n               OR ${window})`)
    }
    expect(mockQuery.mock.calls[0][1][3]).toBe(true)
    expect(mockQuery.mock.calls[1][1][3]).toBe(false)
    expect(SHIFT_QUORUM_MAX_AGE_DAYS).toBe(7)
  })

  it('没有稳定 cycle id 时 fail closed，不启用 level-shift', async () => {
    mockQuery.mockResolvedValueOnce({ rows: passingBaseline })

    await expect(
      getCountBaseline(19, 30, 100, { actualCount: 130, cycleId: null })
    ).resolves.toEqual({ baseline: 100, isBootstrap: false })
    expect(mockQuery).toHaveBeenCalledTimes(1)
  })

  it('最新证据中夹有 legacy 观测时 fail closed，不回看更老 explicit 行', async () => {
    mockQuery.mockResolvedValueOnce({ rows: passingBaseline }).mockResolvedValueOnce({
      rows: [
        { actual_count: 130, cycle_id: 'shift-new', explicit_cycle: true },
        { actual_count: 50, cycle_id: 'legacy:42', explicit_cycle: false },
      ],
    })

    await expect(
      getCountBaseline(19, 30, 100, { actualCount: 130, cycleId: 'shift-current' })
    ).resolves.toEqual({ baseline: 100, isBootstrap: false })
  })

  it('passing baseline 也按 cycle 去重，避免部分成功窗口的 retry 污染 median', async () => {
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          { actual_count: 95, cycle_id: 'older-cycle-b' },
          { actual_count: 95, cycle_id: 'older-cycle-a' },
        ],
      })
      .mockResolvedValueOnce({ rows: [] })

    await expect(
      getCountBaseline(19, 30, 100, { actualCount: 95, cycleId: 'current' })
    ).resolves.toEqual({ baseline: 100, isBootstrap: true })

    const sql = String(mockQuery.mock.calls[0][0])
    expect(sql).toContain('DISTINCT ON (cycle_id)')
    expect(sql).toContain('cycle_id <> $5')
    expect(mockQuery.mock.calls[0][1]).toEqual([19, 30, 7, true, 'current', null])
  })

  describe('下行 level-shift 下限保护', () => {
    const truncated = [
      { actual_count: 60, cycle_id: 'trunc-b', explicit_cycle: true },
      { actual_count: 60, cycle_id: 'trunc-a', explicit_cycle: true },
    ]

    it('连续 3 次截断到历史中位数 70% 以下：不自动采纳，按旧基线判并标记待确认', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: passingBaseline })
        .mockResolvedValueOnce({ rows: truncated })
        .mockResolvedValueOnce({ rows: [{ ack: null }] })

      const result = await getCountBaseline(19, 30, 100, { actualCount: 60, cycleId: 'trunc-c' })
      expect(result).toEqual({
        baseline: 100,
        isBootstrap: false,
        shiftPendingConfirmation: { proposedBaseline: 60, currentBaseline: 100 },
      })
      expect(evaluateCount(60, result.baseline).passed).toBe(false)
      expect(String(mockQuery.mock.calls[2][0])).toContain("meta->'count_shift_ack'")
      expect(mockQuery.mock.calls[2][1]).toEqual([19, 30])
    })

    it('运维确认（count_shift_ack 与观测水位一致）后才采纳下行新基线', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: passingBaseline })
        .mockResolvedValueOnce({ rows: truncated })
        .mockResolvedValueOnce({ rows: [{ ack: '61' }] })

      await expect(
        getCountBaseline(19, 30, 100, { actualCount: 60, cycleId: 'trunc-c' })
      ).resolves.toEqual({
        baseline: 60,
        isBootstrap: false,
        shifted: true,
        shiftAcknowledged: true,
      })
    })

    it('确认值与观测水位不符时仍然不采纳', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: passingBaseline })
        .mockResolvedValueOnce({ rows: truncated })
        .mockResolvedValueOnce({ rows: [{ ack: 40 }] })

      await expect(
        getCountBaseline(19, 30, 100, { actualCount: 60, cycleId: 'trunc-c' })
      ).resolves.toMatchObject({
        baseline: 100,
        shiftPendingConfirmation: { proposedBaseline: 60 },
      })
    })

    it('10%–30% 的持续下降（如丢一页）同样不自动采纳，需运维确认', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: passingBaseline })
        .mockResolvedValueOnce({
          rows: [
            { actual_count: 80, cycle_id: 'drop-b', explicit_cycle: true },
            { actual_count: 80, cycle_id: 'drop-a', explicit_cycle: true },
          ],
        })
        .mockResolvedValueOnce({ rows: [{ ack: null }] })
      const result = await getCountBaseline(19, 30, 100, { actualCount: 80, cycleId: 'drop-c' })
      expect(result).toEqual({
        baseline: 100,
        isBootstrap: false,
        shiftPendingConfirmation: { proposedBaseline: 80, currentBaseline: 100 },
      })
      expect(evaluateCount(80, result.baseline).passed).toBe(false)
    })

    it('确认 10%–30% 的下降后采纳', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: passingBaseline })
        .mockResolvedValueOnce({
          rows: [
            { actual_count: 80, cycle_id: 'drop-b', explicit_cycle: true },
            { actual_count: 80, cycle_id: 'drop-a', explicit_cycle: true },
          ],
        })
        .mockResolvedValueOnce({ rows: [{ ack: 80 }] })
      await expect(
        getCountBaseline(19, 30, 100, { actualCount: 80, cycleId: 'drop-c' })
      ).resolves.toEqual({
        baseline: 80,
        isBootstrap: false,
        shifted: true,
        shiftAcknowledged: true,
      })
    })
  })

  describe('交易所自报人数已核对的 level-shift：两轮确认 (#893, #938)', () => {
    const corroborated = (actual_count: number, cycle_id: string, overrides = {}) => ({
      actual_count,
      cycle_id,
      explicit_cycle: true,
      population_proof: 'exhausted',
      reported_total_corroborated: true,
      ...overrides,
    })
    const current = {
      actualCount: 80,
      cycleId: 'drop-b',
      populationProof: 'exhausted' as const,
      reportedTotalCorroborated: true,
    }
    const pending = {
      baseline: 100,
      isBootstrap: false,
    }

    it('当前轮与最近一个独立 cycle 都穷尽且有自报总数佐证：第二轮即采纳，不读运维确认', async () => {
      mockQuery.mockResolvedValueOnce({ rows: passingBaseline }).mockResolvedValueOnce({
        // 再往前一轮还是旧水平：三轮 quorum 的离散度过不了。
        rows: [corroborated(81, 'drop-a'), corroborated(100, 'old')],
      })

      const result = await getCountBaseline(19, 7, 100, current)

      expect(result).toEqual({
        baseline: 81,
        isBootstrap: false,
        shifted: true,
        shiftProvenExhausted: true,
        shiftCorroboratedQuorum: true,
      })
      expect(evaluateCount(80, result.baseline).passed).toBe(true)
      expect(mockQuery).toHaveBeenCalledTimes(2)
      expect(String(mockQuery.mock.calls[1][0])).toContain(
        `(meta->'${COUNT_REPORTED_TOTAL_CORROBORATED_META_KEY}' = 'true'::jsonb)`
      )
    })

    it('只有当前这一轮（没有别的独立 cycle）：不采纳', async () => {
      mockQuery.mockResolvedValueOnce({ rows: passingBaseline }).mockResolvedValueOnce({ rows: [] })

      await expect(getCountBaseline(19, 7, 100, current)).resolves.toEqual(pending)
    })

    it.each([
      [
        '上一轮没有佐证',
        [corroborated(80, 'drop-a', { reported_total_corroborated: null })],
        current,
      ],
      ['上一轮没有证明', [corroborated(80, 'drop-a', { population_proof: null })], current],
      [
        '上一轮只有穷尽、没有自报总数佐证',
        [corroborated(80, 'drop-a', { reported_total_corroborated: false })],
        current,
      ],
      ['上一轮没有显式 cycle', [corroborated(80, 'drop-a', { explicit_cycle: false })], current],
      [
        '当前轮没有佐证',
        [corroborated(80, 'drop-a')],
        { ...current, reportedTotalCorroborated: false },
      ],
      ['当前轮没有证明', [corroborated(80, 'drop-a')], { ...current, populationProof: null }],
      ['两轮相差超过离散度上限', [corroborated(60, 'drop-a')], current],
      // 最近的独立 cycle 仍是旧水平，更早的一轮不能顶替它。
      ['最近一轮仍是旧水平', [corroborated(100, 'old'), corroborated(80, 'drop-a')], current],
    ])('%s：仍按三轮规则，不提前采纳', async (_label, rows, observation) => {
      mockQuery
        .mockResolvedValueOnce({ rows: passingBaseline })
        .mockResolvedValueOnce({ rows })
        .mockResolvedValueOnce({ rows: [{ ack: null }] })

      const result = await getCountBaseline(19, 7, 100, observation)

      expect(result.shifted).toBeUndefined()
      expect(result.baseline).toBe(100)
      expect(evaluateCount(observation.actualCount, result.baseline).passed).toBe(false)
    })

    it('上行：两轮都核对过自报人数，第二轮即采纳，不带下行标记', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: passingBaseline })
        .mockResolvedValueOnce({ rows: [corroborated(121, 'up-a'), corroborated(100, 'old')] })

      const result = await getCountBaseline(19, 7, 100, { ...current, actualCount: 120 })

      expect(result).toEqual({
        baseline: 121,
        isBootstrap: false,
        shifted: true,
        shiftCorroboratedQuorum: true,
      })
      expect(evaluateCount(120, result.baseline).passed).toBe(true)
      expect(mockQuery).toHaveBeenCalledTimes(2)
    })

    it('上行：上一轮没有佐证时仍等三轮', async () => {
      mockQuery.mockResolvedValueOnce({ rows: passingBaseline }).mockResolvedValueOnce({
        rows: [corroborated(121, 'up-a', { reported_total_corroborated: null })],
      })

      await expect(getCountBaseline(19, 7, 100, { ...current, actualCount: 120 })).resolves.toEqual(
        pending
      )
    })

    const reported = (actual_count: number, cycle_id: string) =>
      corroborated(actual_count, cycle_id, {
        population_proof: 'reported_population_verified',
        reported_total_corroborated: null,
      })
    const currentReported = {
      cycleId: 'now',
      populationProof: 'reported_population_verified' as const,
    }

    it('自报总数证明（reported_population_verified）下行：两轮采纳，标记为自报人数证明', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: passingBaseline })
        .mockResolvedValueOnce({ rows: [reported(81, 'drop-a'), reported(100, 'old')] })

      await expect(
        getCountBaseline(19, 7, 100, { ...currentReported, actualCount: 80 })
      ).resolves.toEqual({
        baseline: 81,
        isBootstrap: false,
        shifted: true,
        shiftCorroboratedQuorum: true,
        shiftProvenReportedPopulation: true,
      })
      expect(mockQuery).toHaveBeenCalledTimes(2)
    })

    it('自报总数证明上行：两轮采纳', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: passingBaseline })
        .mockResolvedValueOnce({ rows: [reported(119, 'up-a')] })

      await expect(
        getCountBaseline(19, 7, 100, { ...currentReported, actualCount: 121 })
      ).resolves.toEqual({
        baseline: 120,
        isBootstrap: false,
        shifted: true,
        shiftCorroboratedQuorum: true,
      })
    })

    describe('移动中的榜（#1183）：三轮都被自报人数钉住、同向越界但互不一致', () => {
      it('下行 104 → 84 → 70（基线 100 的同比例：79 → 64 → 53）：采纳当前这轮', async () => {
        mockQuery
          .mockResolvedValueOnce({ rows: passingBaseline })
          .mockResolvedValueOnce({ rows: [reported(64, 'drop-b'), reported(79, 'drop-a')] })

        const result = await getCountBaseline(19, 7, 100, { ...currentReported, actualCount: 53 })

        expect(result).toEqual({
          baseline: 53,
          isBootstrap: false,
          shifted: true,
          shiftMovingBoard: true,
          shiftProvenReportedPopulation: true,
        })
        expect(evaluateCount(53, result.baseline).passed).toBe(true)
      })

      it('上行 130 → 160 → 200：采纳当前这轮，不带下行证明标记', async () => {
        mockQuery
          .mockResolvedValueOnce({ rows: passingBaseline })
          .mockResolvedValueOnce({ rows: [reported(160, 'up-b'), reported(130, 'up-a')] })

        await expect(
          getCountBaseline(19, 7, 100, { ...currentReported, actualCount: 200 })
        ).resolves.toEqual({
          baseline: 200,
          isBootstrap: false,
          shifted: true,
          shiftMovingBoard: true,
        })
      })

      it('只有两轮越界（更早一轮还在容差内）：不采纳', async () => {
        mockQuery
          .mockResolvedValueOnce({ rows: passingBaseline })
          .mockResolvedValueOnce({ rows: [reported(79, 'drop-a'), reported(95, 'ok')] })

        const result = await getCountBaseline(19, 7, 100, { ...currentReported, actualCount: 60 })

        expect(result.shifted).toBeUndefined()
        expect(evaluateCount(60, result.baseline).passed).toBe(false)
      })

      it('三轮分处基线两侧（来回跳）：不采纳', async () => {
        mockQuery
          .mockResolvedValueOnce({ rows: passingBaseline })
          .mockResolvedValueOnce({ rows: [reported(130, 'up'), reported(70, 'down')] })

        const result = await getCountBaseline(19, 7, 100, { ...currentReported, actualCount: 50 })

        expect(result.shifted).toBeUndefined()
      })

      it('其中一轮没有人数证明：不采纳', async () => {
        mockQuery.mockResolvedValueOnce({ rows: passingBaseline }).mockResolvedValueOnce({
          rows: [
            reported(64, 'drop-b'),
            corroborated(79, 'drop-a', {
              population_proof: null,
              reported_total_corroborated: null,
            }),
          ],
        })

        const result = await getCountBaseline(19, 7, 100, { ...currentReported, actualCount: 53 })

        expect(result.shifted).toBeUndefined()
      })

      it('当前这轮没有人数证明：不采纳', async () => {
        mockQuery
          .mockResolvedValueOnce({ rows: passingBaseline })
          .mockResolvedValueOnce({ rows: [reported(64, 'drop-b'), reported(79, 'drop-a')] })

        const result = await getCountBaseline(19, 7, 100, { cycleId: 'now', actualCount: 53 })

        expect(result.shifted).toBeUndefined()
      })

      it('其中一轮没有独立周期 id（旧快照）：不采纳', async () => {
        mockQuery.mockResolvedValueOnce({ rows: passingBaseline }).mockResolvedValueOnce({
          rows: [reported(64, 'drop-b'), { ...reported(79, 'drop-a'), explicit_cycle: false }],
        })

        const result = await getCountBaseline(19, 7, 100, { ...currentReported, actualCount: 53 })

        expect(result.shifted).toBeUndefined()
      })

      it('只穷尽、没有交易所总数佐证的三轮：不走这条规则', async () => {
        const exhaustedOnly = (actual_count: number, cycle_id: string) =>
          corroborated(actual_count, cycle_id, { reported_total_corroborated: null })
        mockQuery
          .mockResolvedValueOnce({ rows: passingBaseline })
          .mockResolvedValueOnce({ rows: [exhaustedOnly(64, 'b'), exhaustedOnly(79, 'a')] })

        const result = await getCountBaseline(19, 7, 100, {
          cycleId: 'now',
          populationProof: 'exhausted',
          actualCount: 53,
        })

        expect(result.shiftMovingBoard).toBeUndefined()
      })
    })

    it('一轮穷尽带佐证、一轮自报总数证明：下行两轮采纳，不标记为全穷尽', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: passingBaseline })
        .mockResolvedValueOnce({ rows: [reported(80, 'drop-a')] })

      const result = await getCountBaseline(19, 7, 100, current)

      expect(result.shiftProvenExhausted).toBeUndefined()
      expect(result).toMatchObject({
        baseline: 80,
        shifted: true,
        shiftCorroboratedQuorum: true,
        shiftProvenReportedPopulation: true,
      })
    })

    it('偏差没超过容差时不动基线', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: passingBaseline })
        .mockResolvedValueOnce({ rows: [corroborated(95, 'a')] })

      await expect(getCountBaseline(19, 7, 100, { ...current, actualCount: 95 })).resolves.toEqual(
        pending
      )
    })
  })

  describe('穷尽证明的下行 level-shift', () => {
    const provenDrop = [
      { actual_count: 60, cycle_id: 'drop-b', explicit_cycle: true, population_proof: 'exhausted' },
      { actual_count: 60, cycle_id: 'drop-a', explicit_cycle: true, population_proof: 'exhausted' },
    ]

    it('当前与 quorum 内其余爬取都有穷尽证明：无需运维确认，自动采纳并标记 shiftProvenExhausted', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: passingBaseline })
        .mockResolvedValueOnce({ rows: provenDrop })
        .mockResolvedValueOnce({ rows: [{ ack: null }] })

      const result = await getCountBaseline(19, 7, 100, {
        actualCount: 60,
        cycleId: 'drop-c',
        populationProof: 'exhausted',
      })
      expect(result).toEqual({
        baseline: 60,
        isBootstrap: false,
        shifted: true,
        shiftProvenExhausted: true,
      })
      expect(evaluateCount(60, result.baseline).passed).toBe(true)
      // The quorum read exposes each snapshot's recorded proof.
      expect(String(mockQuery.mock.calls[1][0])).toContain(
        `meta->>'${COUNT_POPULATION_PROOF_META_KEY}' AS population_proof`
      )
    })

    it('同样的计数但当前爬取没有证明：仍待运维确认', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: passingBaseline })
        .mockResolvedValueOnce({ rows: provenDrop })
        .mockResolvedValueOnce({ rows: [{ ack: null }] })

      await expect(
        getCountBaseline(19, 7, 100, { actualCount: 60, cycleId: 'drop-c' })
      ).resolves.toEqual({
        baseline: 100,
        isBootstrap: false,
        shiftPendingConfirmation: { proposedBaseline: 60, currentBaseline: 100 },
      })
    })

    it('quorum 中有一次爬取未证明（或 proof 值不认识）：仍待运维确认', async () => {
      for (const unproven of [null, undefined, 'reported_total']) {
        mockQuery.mockReset()
        mockQuery
          .mockResolvedValueOnce({ rows: passingBaseline })
          .mockResolvedValueOnce({
            rows: [provenDrop[0], { ...provenDrop[1], population_proof: unproven }],
          })
          .mockResolvedValueOnce({ rows: [{ ack: null }] })

        await expect(
          getCountBaseline(19, 7, 100, {
            actualCount: 60,
            cycleId: 'drop-c',
            populationProof: 'exhausted',
          })
        ).resolves.toEqual({
          baseline: 100,
          isBootstrap: false,
          shiftPendingConfirmation: { proposedBaseline: 60, currentBaseline: 100 },
        })
      }
    })

    it('有证明也仍需 3 次 quorum 与离散度上限', async () => {
      mockQuery.mockResolvedValueOnce({ rows: passingBaseline }).mockResolvedValueOnce({
        rows: [
          { ...provenDrop[0], actual_count: 75 },
          { ...provenDrop[1], actual_count: 60 },
        ],
      })
      await expect(
        getCountBaseline(19, 7, 100, {
          actualCount: 60,
          cycleId: 'drop-c',
          populationProof: 'exhausted',
        })
      ).resolves.toEqual({ baseline: 100, isBootstrap: false })

      mockQuery.mockReset()
      mockQuery
        .mockResolvedValueOnce({ rows: passingBaseline })
        .mockResolvedValueOnce({ rows: [provenDrop[0]] })
      await expect(
        getCountBaseline(19, 7, 100, {
          actualCount: 60,
          cycleId: 'drop-c',
          populationProof: 'exhausted',
        })
      ).resolves.toEqual({ baseline: 100, isBootstrap: false })
    })

    it('匹配的运维确认仍走原确认路径（shiftAcknowledged），证明不改变它', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: passingBaseline })
        .mockResolvedValueOnce({ rows: provenDrop })
        .mockResolvedValueOnce({ rows: [{ ack: 60 }] })

      await expect(
        getCountBaseline(19, 7, 100, {
          actualCount: 60,
          cycleId: 'drop-c',
          populationProof: 'exhausted',
        })
      ).resolves.toEqual({
        baseline: 60,
        isBootstrap: false,
        shifted: true,
        shiftAcknowledged: true,
      })
    })

    it('上行 shift 不受证明影响：照旧自动采纳，不带 shiftProvenExhausted', async () => {
      for (const populationProof of ['exhausted', null] as const) {
        mockQuery.mockReset()
        mockQuery.mockResolvedValueOnce({ rows: passingBaseline }).mockResolvedValueOnce({
          rows: [
            { actual_count: 130, cycle_id: 'up-b', explicit_cycle: true, population_proof: null },
            { actual_count: 130, cycle_id: 'up-a', explicit_cycle: true, population_proof: null },
          ],
        })
        await expect(
          getCountBaseline(19, 7, 100, { actualCount: 130, cycleId: 'up-c', populationProof })
        ).resolves.toEqual({ baseline: 130, isBootstrap: false, shifted: true })
        expect(mockQuery).toHaveBeenCalledTimes(2)
      }
    })
  })

  describe('交易所报总数证明的下行 level-shift（生产真实形状 2026-11-30）', () => {
    const REPORTED = COUNT_POPULATION_PROOF_REPORTED_TOTAL
    const observation = (actual_count: number, cycle_id: string, population_proof: unknown) => ({
      actual_count,
      cycle_id,
      explicit_cycle: true,
      population_proof,
    })
    const pendingAt = (proposedBaseline: number, currentBaseline: number) => ({
      baseline: currentBaseline,
      isBootstrap: false,
      shiftPendingConfirmation: { proposedBaseline, currentBaseline },
    })

    // phemex_futures 30D: the last seven passing cycles are 2026-08-15/16
    // (311-313, median 312); crawling resumed 2026-11-30 at 224, the total the
    // exchange reported on every page (complete / verified ledger outcome).
    const phemexPassing = [312, 312, 311, 313, 311, 312, 312].map((actual_count, index) => ({
      actual_count,
      cycle_id: `phemex-aug-${index}`,
    }))

    it('phemex 恢复后第一周期：8 月的观测在 quorum 窗口外，按 312 判失败，不提前采纳', async () => {
      mockQuery.mockResolvedValueOnce({ rows: phemexPassing }).mockResolvedValueOnce({ rows: [] })

      const result = await getCountBaseline(26, 30, null, {
        actualCount: 224,
        cycleId: 'phemex-nov-1',
        populationProof: REPORTED,
      })
      expect(result).toEqual({ baseline: 312, isBootstrap: false })
      expect(evaluateCount(224, result.baseline).passed).toBe(false)
    })

    it('phemex 当前与最近一个周期都有报总数证明且一致：自动采纳 224，无需 ack (#938)', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: phemexPassing })
        .mockResolvedValueOnce({
          rows: [
            observation(224, 'phemex-nov-2', REPORTED),
            observation(224, 'phemex-nov-1', REPORTED),
          ],
        })
        .mockResolvedValueOnce({ rows: [{ ack: null }] })

      const result = await getCountBaseline(26, 30, null, {
        actualCount: 224,
        cycleId: 'phemex-nov-3',
        populationProof: REPORTED,
      })
      expect(result).toEqual({
        baseline: 224,
        isBootstrap: false,
        shifted: true,
        shiftCorroboratedQuorum: true,
        shiftProvenReportedPopulation: true,
      })
      expect(evaluateCount(224, result.baseline).passed).toBe(true)
    })

    it('phemex 同样三次 224 但当前爬取没有完整性证明（丢页截断的形状）：仍待 ack', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: phemexPassing })
        .mockResolvedValueOnce({
          rows: [
            observation(224, 'phemex-nov-2', REPORTED),
            observation(224, 'phemex-nov-1', REPORTED),
          ],
        })
        .mockResolvedValueOnce({ rows: [{ ack: null }] })

      await expect(
        getCountBaseline(26, 30, null, { actualCount: 224, cycleId: 'phemex-nov-3' })
      ).resolves.toEqual(pendingAt(224, 312))
    })

    // kucoin_futures 30D: passing at ~203 through 11:07, then the exchange's
    // totalNum fell to 93 (16:16) and 58 (18:20). Snapshots written before
    // this change carry no proof key.
    const kucoinPassing = [204, 203, 203, 214, 190, 196, 195].map((actual_count, index) => ({
      actual_count,
      cycle_id: `kucoin-pass-${index}`,
    }))

    it('kucoin 204 → 93 → 58 逐级下滑：水平不一致或上一轮无证明时判失败，不采纳', async () => {
      for (const [current, quorum] of [
        [93, [observation(204, 'k-11:07', null), observation(203, 'k-06:07', null)]],
        [58, [observation(93, 'k-16:16', REPORTED), observation(204, 'k-11:07', null)]],
      ] as const) {
        mockQuery.mockReset()
        mockQuery
          .mockResolvedValueOnce({ rows: kucoinPassing })
          .mockResolvedValueOnce({ rows: quorum })
        const result = await getCountBaseline(25, 30, 713, {
          actualCount: current,
          cycleId: 'k-now',
          populationProof: REPORTED,
        })
        expect(result).toEqual({ baseline: 203, isBootstrap: false })
        expect(evaluateCount(current, result.baseline).passed).toBe(false)
      }
    })

    it('kucoin 连续两个周期都是交易所报的 58：自动采纳 58 (#938)', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: kucoinPassing })
        .mockResolvedValueOnce({
          rows: [observation(58, 'k-c2', REPORTED), observation(58, 'k-c1', REPORTED)],
        })
        .mockResolvedValueOnce({ rows: [{ ack: null }] })

      const result = await getCountBaseline(25, 30, 713, {
        actualCount: 58,
        cycleId: 'k-c3',
        populationProof: REPORTED,
      })
      expect(result).toEqual({
        baseline: 58,
        isBootstrap: false,
        shifted: true,
        shiftCorroboratedQuorum: true,
        shiftProvenReportedPopulation: true,
      })
      expect(evaluateCount(58, result.baseline).passed).toBe(true)
    })

    it('kucoin 最近一个周期是部署前快照（无证明）或未知证明值：不走两轮，三轮 quorum 仍待 ack', async () => {
      for (const unproven of [null, undefined, 'reported_total', 'verified']) {
        mockQuery.mockReset()
        mockQuery
          .mockResolvedValueOnce({ rows: kucoinPassing })
          .mockResolvedValueOnce({
            rows: [observation(58, 'k-c2', unproven), observation(58, 'k-c1', REPORTED)],
          })
          .mockResolvedValueOnce({ rows: [{ ack: null }] })

        await expect(
          getCountBaseline(25, 30, 713, {
            actualCount: 58,
            cycleId: 'k-c3',
            populationProof: REPORTED,
          })
        ).resolves.toEqual(pendingAt(58, 203))
      }
    })

    it('穷尽与报总数两种证明混合的 quorum 也采纳，标记为报总数', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: kucoinPassing })
        .mockResolvedValueOnce({
          rows: [observation(58, 'k-c2', 'exhausted'), observation(58, 'k-c1', REPORTED)],
        })
        .mockResolvedValueOnce({ rows: [{ ack: null }] })

      await expect(
        getCountBaseline(25, 30, 713, {
          actualCount: 58,
          cycleId: 'k-c3',
          populationProof: 'exhausted',
        })
      ).resolves.toEqual({
        baseline: 58,
        isBootstrap: false,
        shifted: true,
        shiftProvenReportedPopulation: true,
      })
    })

    it('有报总数证明仍需两个独立周期与 10% 离散度', async () => {
      for (const quorum of [[], [observation(93, 'k-c1', REPORTED)]]) {
        mockQuery.mockReset()
        mockQuery.mockResolvedValueOnce({ rows: kucoinPassing }).mockResolvedValueOnce({
          rows: quorum,
        })
        await expect(
          getCountBaseline(25, 30, 713, {
            actualCount: 58,
            cycleId: 'k-c2',
            populationProof: REPORTED,
          })
        ).resolves.toEqual({ baseline: 203, isBootstrap: false })
      }
    })
  })

  it('new baseline generation excludes incompatible historical observations', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] })

    await expect(
      getCountBaseline(19, 30, 300, {
        actualCount: 270,
        cycleId: 'derived-cycle',
        baselineGeneration: 'derived-native-eligibility-v1',
      })
    ).resolves.toEqual({ baseline: 300, isBootstrap: true })

    const sql = String(mockQuery.mock.calls[0][0])
    expect(sql).toContain("meta->>'count_baseline_generation'")
    expect(mockQuery.mock.calls[0][1]).toEqual([
      19,
      30,
      7,
      true,
      'derived-cycle',
      'derived-native-eligibility-v1',
    ])
    expect(mockQuery.mock.calls[1][1]).toEqual([
      19,
      30,
      2,
      false,
      'derived-cycle',
      'derived-native-eligibility-v1',
    ])
  })

  describe('adopted level-shift anchors the baseline', () => {
    it('fewer than three passing cycles since the shift: the adopted level is the baseline', async () => {
      mockQuery
        .mockResolvedValueOnce({
          rows: [{ actual_count: 342, cycle_id: 'c', explicit_cycle: true, anchor_level: '341' }],
        })
        .mockResolvedValueOnce({ rows: [] })

      await expect(
        getCountBaseline(19, 30, 781, { actualCount: 333, cycleId: 'd' })
      ).resolves.toEqual({ baseline: 341, isBootstrap: false })
    })

    it('no passing cycle since the shift: the anchor-only row still carries its level', async () => {
      mockQuery
        .mockResolvedValueOnce({
          rows: [{ actual_count: null, cycle_id: null, explicit_cycle: null, anchor_level: '341' }],
        })
        .mockResolvedValueOnce({ rows: [] })

      await expect(
        getCountBaseline(19, 30, 781, { actualCount: 342, cycleId: 'c' })
      ).resolves.toEqual({ baseline: 341, isBootstrap: false })
    })

    it('three or more passing cycles since the shift: their median, not the anchor', async () => {
      mockQuery
        .mockResolvedValueOnce({
          rows: [
            { actual_count: 334, cycle_id: 'e', explicit_cycle: true, anchor_level: '341' },
            { actual_count: 333, cycle_id: 'd', explicit_cycle: true, anchor_level: '341' },
            { actual_count: 342, cycle_id: 'c', explicit_cycle: true, anchor_level: '341' },
          ],
        })
        .mockResolvedValueOnce({ rows: [] })

      await expect(
        getCountBaseline(19, 30, 781, { actualCount: 330, cycleId: 'f' })
      ).resolves.toEqual({ baseline: 334, isBootstrap: false })
    })
  })
})
