/**
 * @jest-environment node
 */
import { checkProbeRuns, PROBE_MAX_SILENCE_HOURS } from '../probe-run-watch'

const NOW = Date.parse('2026-11-29T12:00:00Z')
const HOUR = 3.6e6

function respond(body: unknown, status = 200) {
  return async () => ({ ok: status >= 200 && status < 300, status, json: async () => body })
}

function runAt(ms: number) {
  const iso = new Date(ms).toISOString()
  return { workflow_runs: [{ created_at: iso, updated_at: iso }] }
}

describe('探针停跑监视', () => {
  it('最近一次运行在阈值内：不告警', async () => {
    const fetchImpl = respond(runAt(NOW - (PROBE_MAX_SILENCE_HOURS - 1) * HOUR))
    expect(await checkProbeRuns({ fetchImpl, now: NOW })).toBeNull()
  })

  it('最近一次运行早于阈值：告警并说明多久没跑', async () => {
    const fetchImpl = respond(runAt(NOW - 50 * HOUR))
    expect(await checkProbeRuns({ fetchImpl, now: NOW })).toContain('已 50 小时没有运行')
  })

  it('接口返回非 2xx：告警无法确认', async () => {
    const message = await checkProbeRuns({ fetchImpl: respond({}, 403), now: NOW })
    expect(message).toContain('无法确认')
    expect(message).toContain('403')
  })

  it('请求抛错：告警无法确认而不是抛出', async () => {
    const fetchImpl = async () => {
      throw new Error('network down')
    }
    const message = await checkProbeRuns({ fetchImpl, now: NOW })
    expect(message).toContain('无法确认')
    expect(message).toContain('network down')
  })

  it('没有任何已完成的运行：告警无法确认', async () => {
    const message = await checkProbeRuns({ fetchImpl: respond({ workflow_runs: [] }), now: NOW })
    expect(message).toContain('无法确认')
  })

  it('响应不是预期形状：告警无法确认', async () => {
    const message = await checkProbeRuns({ fetchImpl: respond('<html>'), now: NOW })
    expect(message).toContain('无法确认')
  })

  it('查询的是配置的仓库的探针工作流', async () => {
    const urls: string[] = []
    const fetchImpl = async (url: string) => {
      urls.push(url)
      return respond(runAt(NOW))()
    }
    await checkProbeRuns({ fetchImpl, now: NOW, repo: 'someone/fork' })
    expect(urls[0]).toContain('/repos/someone/fork/actions/workflows/public-freshness-probe.yml/')
  })
})
