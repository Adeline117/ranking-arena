#!/usr/bin/env node
// Read-only health check of the Mac host that runs the ingest and scoring
// workers (#1426). It changes nothing: no restart, no cleanup, no network
// beyond the local Redis ping. Exit 0 = all checks pass, 1 = at least one
// alert. The incidents it would have caught:
//   * 12-16: the PM2 God Daemon started 12-03 stayed in a login session that
//     ended at 12-16 10:02; every browser source then failed to start
//     Chromium (bootstrap_check_in) until PM2 was rebuilt by hand.
//   * 12-16: free disk under the ingest deploy floor (10 GiB) for ~20 hours.
//   * 12-01: Redis stopped with the login session.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

export const DEFAULT_MIN_FREE_GIB = 15
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Free GiB of the volume holding `path`, from `df -k` output. */
export function parseDfFreeGib(dfOutput) {
  const line = dfOutput.trim().split('\n').pop() ?? ''
  const available = Number(line.trim().split(/\s+/)[3])
  return Number.isFinite(available) ? available / 1024 / 1024 : null
}

/**
 * Start of the newest console login from `last console` output. `last` omits
 * the year, so the date is placed in the year that keeps it at or before now.
 */
export function parseLatestConsoleLogin(lastOutput, now) {
  for (const line of lastOutput.split('\n')) {
    const match = line.match(/\bconsole\s+\w{3}\s+(\w{3})\s+(\d{1,2})\s+(\d{2}):(\d{2})/)
    if (!match) continue
    const month = MONTHS.indexOf(match[1])
    if (month < 0) continue
    const at = new Date(now)
    at.setMonth(month, Number(match[2]))
    at.setHours(Number(match[3]), Number(match[4]), 0, 0)
    if (at.getTime() > now.getTime()) at.setFullYear(at.getFullYear() - 1)
    return at
  }
  return null
}

/** Start time of a process from `ps -o lstart=` output (local time, with year). */
export function parseProcessStart(psOutput) {
  const parsed = Date.parse(psOutput.trim())
  return Number.isFinite(parsed) ? new Date(parsed) : null
}

/** pid of the PM2 God Daemon from `ps -axo pid=,command=` output. */
export function findPm2DaemonPid(psOutput) {
  for (const line of psOutput.split('\n')) {
    const match = line.match(/^\s*(\d+)\s+PM2 v[\d.]+: God Daemon/)
    if (match) return Number(match[1])
  }
  return null
}

/** Names of PM2 processes that are not online, from `pm2 jlist` JSON. */
export function offlinePm2Processes(jlistOutput) {
  // PM2 can print notices before the JSON, some starting with a bracket
  // ("[PM2][WARN] ..."); the JSON array is always the last line.
  const line = jlistOutput
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('[{') || l === '[]')
    .pop()
  if (line === undefined) throw new Error('pm2 jlist printed no JSON array')
  const list = JSON.parse(line)
  return list.filter((p) => p?.pm2_env?.status !== 'online').map((p) => p.name)
}

// launchd and cron start jobs with a PATH that lacks Homebrew, where pm2 and
// redis-cli live.
const RUN_PATH = ['/opt/homebrew/bin', '/usr/local/bin', process.env.PATH ?? '/usr/bin:/bin'].join(
  ':'
)

function defaultRun(command, args) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    timeout: 10_000,
    env: { ...process.env, PATH: RUN_PATH },
  })
}

export function runHostCheck({
  run = defaultRun,
  now = new Date(),
  minFreeGib = DEFAULT_MIN_FREE_GIB,
  home = process.env.HOME ?? '/',
} = {}) {
  const results = []
  const check = (name, fn) => {
    try {
      const { ok, detail } = fn()
      results.push({ name, ok, detail })
    } catch (error) {
      results.push({ name, ok: false, detail: `check failed: ${error.message}` })
    }
  }

  check('disk', () => {
    const free = parseDfFreeGib(run('df', ['-k', home]))
    if (free === null) return { ok: false, detail: 'could not read free space' }
    return {
      ok: free >= minFreeGib,
      detail: `${free.toFixed(1)} GiB free (floor ${minFreeGib} GiB)`,
    }
  })

  // Read once: pm2-processes below must not run `pm2 jlist` when no daemon
  // exists, because that command starts one (and the check is read-only).
  let daemonPid = null
  check('pm2-session', () => {
    const pid = findPm2DaemonPid(run('ps', ['-axo', 'pid=,command=']))
    daemonPid = pid
    if (pid === null) return { ok: false, detail: 'PM2 God Daemon not running' }
    const started = parseProcessStart(run('ps', ['-o', 'lstart=', '-p', String(pid)]))
    const login = parseLatestConsoleLogin(run('last', ['-20', 'console']), now)
    if (started === null) return { ok: false, detail: `cannot read start time of pid ${pid}` }
    if (login === null) {
      return { ok: false, detail: `pid ${pid}; cannot read the current console login to compare` }
    }
    return {
      ok: started.getTime() >= login.getTime(),
      detail:
        started.getTime() >= login.getTime()
          ? `pid ${pid} started after the current console login`
          : `pid ${pid} started ${started.toISOString()}, before the console login at ${login.toISOString()}; rebuild PM2 from a local Terminal (pm2 kill && pm2 resurrect && pm2 save)`,
    }
  })

  check('redis', () => {
    const reply = run('redis-cli', ['-h', '127.0.0.1', '-p', '6379', 'ping']).trim()
    return { ok: reply === 'PONG', detail: `redis-cli ping -> ${reply || '(empty)'}` }
  })

  check('pm2-processes', () => {
    if (daemonPid === null) {
      return { ok: false, detail: 'skipped: no PM2 daemon (pm2 jlist would start one)' }
    }
    const offline = offlinePm2Processes(run('pm2', ['jlist']))
    return {
      ok: offline.length === 0,
      detail: offline.length === 0 ? 'all online' : `not online: ${offline.join(', ')}`,
    }
  })

  return { ok: results.every((r) => r.ok), results }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const minFree = Number(process.env.HOST_CHECK_MIN_FREE_GIB ?? DEFAULT_MIN_FREE_GIB)
  const report = runHostCheck({ minFreeGib: minFree })
  for (const r of report.results) console.log(`${r.ok ? 'OK   ' : 'ALERT'} ${r.name}: ${r.detail}`)
  process.exit(report.ok ? 0 : 1)
}
