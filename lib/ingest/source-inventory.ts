/**
 * 来源总表（总计划 docs/DATA_CLASSIFICATION_PLAN_2026-11-30.md 第 1 阶段第 1 步）。
 *
 * 把 arena.sources 的每一行按总计划 2.1 节的口径归入 S1–S6，并用一句话写出
 * "卡在哪一步"。本模块只做纯推导与排版，不读数据库：查询在
 * source-inventory-query.ts（worker 侧），每日摘要和将来的健康端点共用这里的规则。
 *
 * 判定顺序（先命中先归类）：
 *   S6  规格要求但 arena.sources 里没有这一行
 *   S4  status ≠ active（停用 / 等基础设施 / 已下线）
 *   S5  status = active 但没有登记采集契约（Tier-A 在建会话前抛错，实际不采集）
 *   S3  契约在，serving_mode ≠ serving（设计上只抓不公开）
 *   ── 以下都是 active + serving + 有契约 ──
 *   S1  在服务头里有公开行，且 24 小时内有通过人数门的快照
 *   S2  有公开行但 24 小时内没有通过的快照；或没有公开行但被隔离；
 *       或在公开期望集里、7 天内有通过的快照、只是还没进服务头
 *   S5  没有公开行、没有隔离，且 7 天内没有通过的快照（名义启用、实际停摆），
 *       或被期望集排除（代码层隔离 / legacy_platform 占位）且 7 天内没有通过的快照
 */

export type SourceClass = 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6'
export type InventorySeason = '7D' | '30D' | '90D'

export const INVENTORY_SEASONS: readonly InventorySeason[] = ['7D', '30D', '90D']

export const SOURCE_CLASS_LABELS: Record<SourceClass, string> = {
  S1: '公开且健康',
  S2: '已接入未公开',
  S3: '只抓不公开（shadow）',
  S4: '停用 / 等基础设施',
  S5: '名义启用实际停摆',
  S6: '规格有、仓库无',
}

/** S1 要求的"最近一次通过人数门"的时限。 */
export const HEALTHY_PASS_HOURS = 24
/** 没有公开行时，超过这个天数没有通过的快照即判为停摆（S5）。 */
export const STALLED_PASS_DAYS = 7

export interface SourceSnapshotPass {
  timeframe: number
  /** 派生榜（MEXC/BTCC/OKX 派生周期）的快照；原生周期为 false。 */
  derived: boolean
  /** 该周期最近一次 count_check_passed 快照的时间；从未通过为 null。 */
  scrapedAt: string | null
  count: number | null
}

export interface SourceAttempt {
  timeframe: number
  /** 'complete' | 'partial' | 'unknown' | 'processing_failed' | 'abandoned' | 'in_progress' */
  terminalState: string
  reasonCode: string | null
  startedAt: string
}

export interface SourceInventoryInput {
  slug: string
  /** legacy_platform（去空白后非空）否则 slug：公开榜与隔离表用的名字。 */
  publicName: string
  status: string
  servingMode: string
  traderKindScope: string
  contractRegistered: boolean
  /** meta.legacy_platform 是字符串 "null"：历史占位，期望集会排除它。 */
  legacyPlatformNullSentinel: boolean
  nativeTimeframes: readonly number[]
  derivedTimeframes: readonly number[]
  latestPasses: readonly SourceSnapshotPass[]
  latestAttempts: readonly SourceAttempt[]
  /** 当前服务头里每季公开行数（published_rank_count）；不在服务头的季缺省。 */
  published: Partial<Record<InventorySeason, number>>
  /** 当前隔离原因（leaderboard_publication_source_isolations.reasons）。 */
  isolations: Partial<Record<InventorySeason, readonly string[]>>
  /** 该来源出现在公开期望集（arena_freshness_expected_sources）里的季。 */
  expectedSeasons: readonly InventorySeason[]
}

export interface SourceInventoryEntry {
  slug: string
  publicName: string
  class: SourceClass
  stuckAt: string
  /** 判定用的最近一次通过时间（优先原生周期）。 */
  lastPassAt: string | null
  publishedTotal: number
  /** S6 没有数据库行。 */
  row: SourceInventoryInput | null
}

export interface SourceInventoryOptions {
  now: Date
  /** 规格要求的来源 slug；不在 arena.sources 里的记为 S6。 */
  specSlugs?: readonly string[]
}

const HOUR_MS = 3_600_000

function parseTime(value: string | null): number | null {
  if (value === null) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

/** 最近一次通过人数门的时间：有原生周期时只看原生快照，否则看派生快照。 */
export function latestPassAt(input: SourceInventoryInput): string | null {
  const hasNative = input.latestPasses.some((pass) => !pass.derived)
  let best: { at: string; ms: number } | null = null
  for (const pass of input.latestPasses) {
    if (hasNative && pass.derived) continue
    const ms = parseTime(pass.scrapedAt)
    if (ms === null || pass.scrapedAt === null) continue
    if (best === null || ms > best.ms) best = { at: pass.scrapedAt, ms }
  }
  return best?.at ?? null
}

function publishedTotal(input: SourceInventoryInput): number {
  return INVENTORY_SEASONS.reduce((sum, season) => sum + (input.published[season] ?? 0), 0)
}

function isolatedSeasons(input: SourceInventoryInput): InventorySeason[] {
  return INVENTORY_SEASONS.filter((season) => (input.isolations[season]?.length ?? 0) > 0)
}

/** "7D awaiting_first_capture；30D/90D untrusted"：相同原因的季合并。 */
export function describeIsolations(input: SourceInventoryInput): string {
  const byReasons = new Map<string, InventorySeason[]>()
  for (const season of isolatedSeasons(input)) {
    const key = [...(input.isolations[season] ?? [])].join(',')
    const seasons = byReasons.get(key) ?? []
    seasons.push(season)
    byReasons.set(key, seasons)
  }
  return [...byReasons].map(([reasons, seasons]) => `${seasons.join('/')} ${reasons}`).join('；')
}

function formatUtc(value: string): string {
  const ms = parseTime(value)
  if (ms === null) return value
  return new Date(ms).toISOString().slice(5, 16).replace('T', ' ')
}

function describeLastPass(lastPass: string | null): string {
  return lastPass === null ? '从未通过人数门' : `最近通过 ${formatUtc(lastPass)}Z`
}

/** 最近一次尝试没有完整结束时，写出它的结论；完整或没有尝试时返回 null。 */
function describeLatestAttempt(input: SourceInventoryInput): string | null {
  let latest: SourceAttempt | null = null
  for (const attempt of input.latestAttempts) {
    if (latest === null || (parseTime(attempt.startedAt) ?? 0) > (parseTime(latest.startedAt) ?? 0))
      latest = attempt
  }
  if (latest === null) return '没有采集尝试记录'
  if (latest.terminalState === 'complete') return null
  const reason = latest.reasonCode ? `/${latest.reasonCode}` : ''
  return `最近尝试 ${latest.timeframe}D ${latest.terminalState}${reason}`
}

function joinParts(parts: ReadonlyArray<string | null>): string {
  return parts.filter((part): part is string => part !== null && part !== '').join('；')
}

const STATUS_TEXT: Record<string, string> = {
  inactive: '已停用（status=inactive）',
  blocked_pending_vps: '等基础设施（status=blocked_pending_vps）',
  dropped: '已下线（status=dropped）',
}

/** 按总计划 2.1 节推导一个来源的类别与卡点。纯函数。 */
export function classifySource(
  input: SourceInventoryInput,
  now: Date
): { class: SourceClass; stuckAt: string; lastPassAt: string | null; publishedTotal: number } {
  const lastPass = latestPassAt(input)
  const lastPassMs = parseTime(lastPass)
  const ageHours = lastPassMs === null ? null : (now.getTime() - lastPassMs) / HOUR_MS
  const fresh = ageHours !== null && ageHours <= HEALTHY_PASS_HOURS
  const recent = ageHours !== null && ageHours <= STALLED_PASS_DAYS * 24
  const total = publishedTotal(input)
  const result = (cls: SourceClass, stuckAt: string) => ({
    class: cls,
    stuckAt,
    lastPassAt: lastPass,
    publishedTotal: total,
  })
  const stillServing = total > 0 ? `服务头里仍有 ${total} 行公开` : null

  if (input.status !== 'active') {
    return result(
      'S4',
      joinParts([STATUS_TEXT[input.status] ?? `status=${input.status}`, stillServing])
    )
  }

  if (!input.contractRegistered) {
    return result(
      'S5',
      joinParts([
        'status=active 但未登记采集契约，Tier-A 建会话前即抛错，实际不采集',
        input.servingMode !== 'serving' ? `serving_mode=${input.servingMode}` : null,
        describeLastPass(lastPass),
        stillServing,
      ])
    )
  }

  if (input.servingMode !== 'serving') {
    return result(
      'S3',
      fresh
        ? `按设计只抓不公开（serving_mode=${input.servingMode}），采集正常`
        : joinParts([
            `按设计只抓不公开（serving_mode=${input.servingMode}），但采集停滞`,
            describeLastPass(lastPass),
            describeLatestAttempt(input),
          ])
    )
  }

  const isolationText = describeIsolations(input)

  if (total > 0) {
    if (fresh) {
      return result('S1', isolationText ? `已公开；被隔离的档：${isolationText}` : '正常')
    }
    return result(
      'S2',
      joinParts([
        `${stillServing}，但 ${HEALTHY_PASS_HOURS} 小时内没有通过人数门的快照`,
        describeLastPass(lastPass),
        describeLatestAttempt(input),
        isolationText ? `隔离：${isolationText}` : null,
      ])
    )
  }

  if (isolationText) {
    return result(
      'S2',
      joinParts([
        `被隔离：${isolationText}`,
        describeLastPass(lastPass),
        describeLatestAttempt(input),
      ])
    )
  }

  const excludedWhy = input.legacyPlatformNullSentinel
    ? 'legacy_platform 为 "null" 占位，被公开期望集排除'
    : input.expectedSeasons.length === 0
      ? '不在公开期望集里（代码层隔离）'
      : null

  if (recent) {
    return result(
      'S2',
      excludedWhy
        ? joinParts([`${excludedWhy}，采集正常`, describeLastPass(lastPass)])
        : joinParts([
            '在公开期望集里，采集正常，等下一次发布进入服务头',
            describeLastPass(lastPass),
          ])
    )
  }

  return result(
    'S5',
    joinParts([
      excludedWhy ?? `在公开期望集里，但 ${STALLED_PASS_DAYS} 天内没有通过人数门的快照（采集停摆）`,
      describeLastPass(lastPass),
      describeLatestAttempt(input),
    ])
  )
}

const CLASS_ORDER: readonly SourceClass[] = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6']

/** 每个来源一行，加上规格里有、仓库里没有的 S6 行；按类别、slug 排序。 */
export function buildSourceInventory(
  inputs: readonly SourceInventoryInput[],
  options: SourceInventoryOptions
): SourceInventoryEntry[] {
  const entries: SourceInventoryEntry[] = inputs.map((row) => ({
    slug: row.slug,
    publicName: row.publicName,
    ...classifySource(row, options.now),
    row,
  }))
  const known = new Set(inputs.map((row) => row.slug))
  for (const slug of new Set(options.specSlugs ?? [])) {
    if (known.has(slug)) continue
    entries.push({
      slug,
      publicName: slug,
      class: 'S6',
      stuckAt: '规格要求，但 arena.sources 里没有这一行',
      lastPassAt: null,
      publishedTotal: 0,
      row: null,
    })
  }
  return entries.sort(
    (a, b) =>
      CLASS_ORDER.indexOf(a.class) - CLASS_ORDER.indexOf(b.class) || a.slug.localeCompare(b.slug)
  )
}

export function countByClass(
  entries: readonly SourceInventoryEntry[]
): Record<SourceClass, number> {
  const counts: Record<SourceClass, number> = { S1: 0, S2: 0, S3: 0, S4: 0, S5: 0, S6: 0 }
  for (const entry of entries) counts[entry.class] += 1
  return counts
}

function formatCount(count: number | null): string {
  return count === null ? '?' : String(count)
}

function describePasses(row: SourceInventoryInput): string {
  const passes = [...row.latestPasses].sort(
    (a, b) => a.timeframe - b.timeframe || Number(a.derived) - Number(b.derived)
  )
  if (passes.length === 0) return '无周期'
  return passes
    .map((pass) => {
      const tf = `${pass.timeframe}D${pass.derived ? '派生' : ''}`
      return pass.scrapedAt === null
        ? `${tf} 从未`
        : `${tf} ${formatUtc(pass.scrapedAt)}/${formatCount(pass.count)}`
    })
    .join(' ')
}

function describeAttempts(row: SourceInventoryInput): string {
  const attempts = [...row.latestAttempts].sort((a, b) => a.timeframe - b.timeframe)
  if (attempts.length === 0) return '无'
  return attempts
    .map(
      (attempt) =>
        `${attempt.timeframe}D ${attempt.terminalState}${attempt.reasonCode ? `/${attempt.reasonCode}` : ''}`
    )
    .join(' ')
}

function describePublished(row: SourceInventoryInput): string {
  return INVENTORY_SEASONS.map((season) => {
    const count = row.published[season]
    return count === undefined ? '–' : String(count)
  }).join('/')
}

/** 一个来源两行：身份与状态一行，证据与卡点一行。 */
export function formatInventoryEntry(entry: SourceInventoryEntry): string[] {
  const row = entry.row
  if (row === null) return [`${entry.class} ${entry.slug}`, `  卡点：${entry.stuckAt}`]
  const name = row.publicName === row.slug ? row.slug : `${row.slug}（${row.publicName}）`
  const isolation = describeIsolations(row)
  return [
    `${entry.class} ${name} ${row.status}/${row.servingMode}/${row.traderKindScope} 契约${row.contractRegistered ? '✓' : '✗'}`,
    `  通过 ${describePasses(row)}｜尝试 ${describeAttempts(row)}｜公开 ${describePublished(row)}` +
      `${isolation ? `｜隔离 ${isolation}` : ''}｜卡点：${entry.stuckAt}`,
  ]
}

/** Telegram 单条上限 4096 字符，留余量。 */
export const INVENTORY_MESSAGE_MAX_CHARS = 3_900

/**
 * 排成若干条消息（按行切分，每条不超过 maxChars）。第一条带标题和各类计数；
 * 后续各条标注页码。单行超长时截断该行，不会丢掉别的行。
 */
export function formatSourceInventory(
  entries: readonly SourceInventoryEntry[],
  now: Date,
  maxChars: number = INVENTORY_MESSAGE_MAX_CHARS
): string[] {
  const counts = countByClass(entries)
  const summary = CLASS_ORDER.map((cls) => `${cls} ${counts[cls]}`).join(' · ')
  const header = [
    `🗂 来源总表 ${now.toISOString().slice(0, 16).replace('T', ' ')}Z — ${entries.length} 个来源`,
    summary,
    '时间为 UTC（月-日 时:分）；通过=各周期最近一次通过人数门的快照/人数；公开=7D/30D/90D 服务头行数',
  ]
  const lines: string[] = []
  let currentClass: SourceClass | null = null
  for (const entry of entries) {
    if (entry.class !== currentClass) {
      currentClass = entry.class
      lines.push('', `【${entry.class} ${SOURCE_CLASS_LABELS[entry.class]}】`)
    }
    lines.push(...formatInventoryEntry(entry))
  }

  const messages: string[][] = [[...header]]
  let size = header.join('\n').length
  for (const raw of lines) {
    const line = raw.length > maxChars - 40 ? `${raw.slice(0, maxChars - 41)}…` : raw
    if (size + 1 + line.length > maxChars - 20) {
      messages.push([])
      size = 0
    }
    messages[messages.length - 1].push(line)
    size += 1 + line.length
  }
  if (messages.length === 1) return [messages[0].join('\n')]
  return messages.map((message, index) =>
    index === 0
      ? `${message.join('\n')}\n（1/${messages.length}）`
      : `🗂 来源总表（${index + 1}/${messages.length}）\n${message.join('\n')}`
  )
}
