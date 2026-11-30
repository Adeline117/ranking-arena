/**
 * 探针停跑监视（#581）：「Public Data Freshness Probe」失败会开 issue，但它
 * 「不再运行」（工作流被停用、Actions 计费卡死）没人知道 —— 2026-08-08 全部
 * 工作流被手动停用就无人察觉。worker 与 GitHub 不在同一处，由它读 GitHub
 * 公开接口里探针最近一次完成的运行时间，是真正的跨主机检查。
 * 仓库公开，请求不带任何凭据。
 */

const DEFAULT_REPO = 'Adeline117/ranking-arena'
const WORKFLOW_FILE = 'public-freshness-probe.yml'
const REQUEST_TIMEOUT_MS = 10_000

/**
 * 停跑阈值。探针排程是每 30 分钟，但 GitHub 对定时任务限流，2026-11-20~29
 * 实测相邻两次运行间隔 5–11 小时；阈值取实测最大间隔的两倍，否则每天误报。
 */
export const PROBE_MAX_SILENCE_HOURS = 24

type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal }
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

/** 最近一次完成运行的时间（毫秒）；响应里没有可用的运行则为 null。 */
function latestRunAt(body: unknown): number | null {
  const runs = (body as { workflow_runs?: unknown } | null)?.workflow_runs
  if (!Array.isArray(runs)) return null
  const run = runs[0] as { updated_at?: unknown; created_at?: unknown } | undefined
  const stamp = run?.updated_at ?? run?.created_at
  const at = typeof stamp === 'string' ? Date.parse(stamp) : NaN
  return Number.isFinite(at) ? at : null
}

/**
 * 探针在跑返回 null；否则返回要写进摘要的消息。请求失败、非 2xx、响应解析
 * 不了也返回消息（「无法确认」），绝不抛出 —— 调用方不会因此丢掉整份摘要。
 */
export async function checkProbeRuns({
  fetchImpl = fetch,
  now = Date.now(),
  repo = process.env.PROBE_WATCH_GITHUB_REPO || DEFAULT_REPO,
}: { fetchImpl?: FetchLike; now?: number; repo?: string } = {}): Promise<string | null> {
  const url = `https://api.github.com/repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?per_page=1&status=completed`
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS)
  let lastRunAt: number | null
  try {
    const resp = await fetchImpl(url, {
      headers: { 'User-Agent': 'arena-worker', Accept: 'application/vnd.github+json' },
      signal: abort.signal,
    })
    if (!resp.ok) return `无法确认新鲜度探针是否在跑：GitHub 接口返回 HTTP ${resp.status}`
    lastRunAt = latestRunAt(await resp.json())
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    return `无法确认新鲜度探针是否在跑：请求 GitHub 接口失败（${reason}）`
  } finally {
    clearTimeout(timer)
  }
  if (lastRunAt === null) return '无法确认新鲜度探针是否在跑：GitHub 接口没有返回任何已完成的运行'
  const silentHours = (now - lastRunAt) / 3.6e6
  if (silentHours <= PROBE_MAX_SILENCE_HOURS) return null
  return `新鲜度探针已 ${silentHours.toFixed(0)} 小时没有运行（阈值 ${PROBE_MAX_SILENCE_HOURS} 小时）—— 检查工作流是否被停用、Actions 是否计费卡死`
}
