/**
 * 状态页的展示推导(#824)。只决定「怎么给用户看」,不改 /api/health 的监控计算。
 *
 * - 总体结论由页面上每一项的状态推导(取最差),不会出现顶部「正常」而下方某项
 *   红色「中断」的自相矛盾。
 * - 来源列表按 platform 去重,内部 slug(bitget_futures 等)换成交易所展示名;
 *   同名交易所的不同来源板(Bybit / Bybit MT5、Gate.io / Gate CFD)用各自的
 *   配置名区分,不会出现两行一模一样的「Bybit · 合约」。
 */
import { EXCHANGE_CONFIG, SOURCE_TYPE_MAP, type TraderSource } from '@/lib/constants/exchanges'
import { platformLabel } from '@/lib/constants/platform-labels'

export type Level = 'operational' | 'degraded' | 'down'

export type SourceStatus = 'fresh' | 'stale' | 'critical' | 'unknown' | 'quarantined'

export interface FreshnessSource {
  platform: string
  displayName: string
  lastUpdate: string | null
  ageHours: number | null
  status: SourceStatus
  recordCount: number
}

export interface FreshnessDetailsLike {
  coverage: { expectedSourceBoards: number; visibleSourceBoards: number }
  latestSuccessfulPublicationAt: string | null
  sources: FreshnessSource[]
}

const LEVEL_RANK: Record<Level, number> = { operational: 0, degraded: 1, down: 2 }

export function worstLevel(levels: readonly Level[], fallback: Level = 'operational'): Level {
  return levels.reduce<Level>((w, l) => (LEVEL_RANK[l] > LEVEL_RANK[w] ? l : w), fallback)
}

export function levelFor(raw: string): Level {
  if (raw === 'pass' || raw === 'healthy' || raw === 'ok') return 'operational'
  if (raw === 'fail' || raw === 'unhealthy' || raw === 'down') return 'down'
  return 'degraded'
}

export function levelForSource(raw: SourceStatus): Level {
  if (raw === 'fresh') return 'operational'
  if (raw === 'critical') return 'down'
  return 'degraded'
}

/**
 * 用户可见组件的等级。排行榜数据的 freshness 检查在来源延迟时返回 fail,
 * 但只要板块仍在榜展示,对用户来说是「数据延迟」而不是「中断」。
 */
export function componentLevel(
  name: string,
  checkStatus: string,
  details?: FreshnessDetailsLike | null
): Level {
  const level = levelFor(checkStatus)
  if (
    name === 'freshness' &&
    level === 'down' &&
    details &&
    details.coverage.visibleSourceBoards > 0
  )
    return 'degraded'
  return level
}

function looksLikeSlug(name: string, platform: string): boolean {
  return (
    !name ||
    name === platform ||
    /^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(name) ||
    name === name.toLowerCase()
  )
}

function configName(platform: string): string | undefined {
  return EXCHANGE_CONFIG[platform as TraderSource]?.name
}

/** 基础交易所名:优先接口给的展示名,接口回退成 slug 时换成配置/标签名。 */
export function sourceBaseName(platform: string, displayName: string): string {
  if (!looksLikeSlug(displayName, platform)) return displayName
  return configName(platform) ?? platformLabel(platform)
}

export interface SourceRow {
  platform: string
  label: string
  status: SourceStatus
  level: Level
  paused: boolean
  lastUpdate: string | null
}

const BOARD_TYPE_LABEL_KEY: Record<string, string> = {
  futures: 'categoryFutures',
  spot: 'categorySpot',
  web3: 'categoryWeb3',
}

function withBoardType(name: string, platform: string, t: (key: string) => string): string {
  const type = SOURCE_TYPE_MAP[platform]
  const key = type ? BOARD_TYPE_LABEL_KEY[type] : undefined
  if (!key || new RegExp(type, 'i').test(name)) return name
  return `${name} · ${t(key)}`
}

/** 去重、展示名、同名消歧、排序后的来源行。 */
export function buildSourceRows(
  sources: readonly FreshnessSource[],
  t: (key: string) => string
): SourceRow[] {
  const byPlatform = new Map<string, FreshnessSource>()
  for (const s of sources) if (!byPlatform.has(s.platform)) byPlatform.set(s.platform, s)
  const unique = [...byPlatform.values()]

  const names = unique.map((s) => sourceBaseName(s.platform, s.displayName))
  const labels = unique.map((s, i) => withBoardType(names[i], s.platform, t))

  // 同名消歧:标签撞车时,改用各自配置名(Bybit MT5 / Gate CFD …)。
  const counts = new Map<string, number>()
  for (const l of labels) counts.set(l, (counts.get(l) ?? 0) + 1)
  const resolved = unique.map((s, i) => {
    if ((counts.get(labels[i]) ?? 0) < 2) return labels[i]
    const alt = configName(s.platform)
    return alt && alt !== names[i] ? withBoardType(alt, s.platform, t) : labels[i]
  })
  // 仍然撞车(配置名也相同)时最后用 platform 标签兜底,保证每行可区分。
  const finalCounts = new Map<string, number>()
  for (const l of resolved) finalCounts.set(l, (finalCounts.get(l) ?? 0) + 1)

  return unique
    .map((s, i) => ({
      platform: s.platform,
      label:
        (finalCounts.get(resolved[i]) ?? 0) > 1
          ? `${resolved[i]} (${platformLabel(s.platform)})`
          : resolved[i],
      status: s.status,
      level: levelForSource(s.status),
      paused: s.status === 'quarantined',
      lastUpdate: s.lastUpdate,
    }))
    .sort((a, b) => a.label.localeCompare(b.label) || a.platform.localeCompare(b.platform))
}

export interface FreshnessView {
  active: number
  fresh: number
  paused: number
  allBoardsVisible: boolean
  coverageLevel: Level
  freshnessLevel: Level
  publicationLevel: Level
  /**
   * 延迟(非 fresh)在榜来源里最旧的一次数据更新时间;用于说明「榜单刚发布,
   * 但部分数据最久已是 X 前」。取最旧而不是最新,否则一个新鲜来源会掩盖延迟。
   */
  oldestDelayedSourceUpdate: string | null
}

export function deriveFreshnessView(details: FreshnessDetailsLike): FreshnessView {
  const unique = [...new Map(details.sources.map((s) => [s.platform, s])).values()]
  const active = unique.filter((s) => s.status !== 'quarantined')
  const fresh = active.filter((s) => s.status === 'fresh').length
  const allFresh = active.length > 0 && fresh === active.length
  const { expectedSourceBoards: expected, visibleSourceBoards: visible } = details.coverage
  const allBoardsVisible = expected > 0 && visible >= expected

  const oldestDelayed = active
    .filter((s) => s.status !== 'fresh')
    .map((s) => (s.lastUpdate ? Date.parse(s.lastUpdate) : NaN))
    .filter((n) => Number.isFinite(n))
    .reduce<number | null>((m, n) => (m == null || n < m ? n : m), null)

  return {
    active: active.length,
    fresh,
    paused: unique.length - active.length,
    allBoardsVisible,
    // 板块都在榜但数据延迟时不再显示绿色「正常展示」。
    coverageLevel: allBoardsVisible && allFresh ? 'operational' : 'degraded',
    freshnessLevel: allFresh ? 'operational' : 'degraded',
    publicationLevel:
      details.latestSuccessfulPublicationAt && allFresh ? 'operational' : 'degraded',
    oldestDelayedSourceUpdate: oldestDelayed == null ? null : new Date(oldestDelayed).toISOString(),
  }
}
