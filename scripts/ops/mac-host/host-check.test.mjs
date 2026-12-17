import assert from 'node:assert/strict'
import test from 'node:test'
import {
  findPm2DaemonPid,
  offlinePm2Processes,
  parseDfFreeGib,
  parseLatestConsoleLogin,
  runHostCheck,
} from './host-check.mjs'

const NOW = new Date(2026, 11, 16, 13, 13, 0)
const LAST = [
  'adelinewen console                         Wed Dec 16 10:02   still logged in',
  'adelinewen console                         Thu Dec  3 21:57 - 10:02 (12+12:04)',
].join('\n')

function fakeRun({
  dfFreeKb,
  pmStart,
  redis = 'PONG',
  jlist,
  daemon = true,
  last = LAST,
  calls = [],
}) {
  return (command, args) => {
    calls.push(command)
    if (command === 'df')
      return `Filesystem 1024-blocks Used Available\n/dev/disk3s5 1 1 ${dfFreeKb}\n`
    if (command === 'ps' && args[0] === '-axo')
      return daemon
        ? ' 2086 PM2 v7.0.1: God Daemon (/Users/x/.pm2)\n 99 node other\n'
        : ' 99 node other\n'
    if (command === 'ps') return `${pmStart}\n`
    if (command === 'last') return last
    if (command === 'redis-cli') return `${redis}\n`
    if (command === 'pm2')
      return JSON.stringify(
        jlist ?? [{ name: 'arena-ingest-worker', pm2_env: { status: 'online' } }]
      )
    throw new Error(`unexpected ${command}`)
  }
}

test('parsers read the real command formats', () => {
  assert.equal(parseDfFreeGib('h\n/dev/disk3s5 1 1 15728640 93% /'), 15)
  assert.equal(findPm2DaemonPid(' 2086 PM2 v7.0.1: God Daemon (/x)'), 2086)
  const login = parseLatestConsoleLogin(LAST, NOW)
  assert.equal(login.getMonth(), 11)
  assert.equal(login.getDate(), 16)
  assert.equal(login.getHours(), 10)
  // A December login seen in January belongs to the previous year.
  const jan = parseLatestConsoleLogin(LAST, new Date(2027, 0, 2))
  assert.equal(jan.getFullYear(), 2026)
})

test('passes on a healthy host', () => {
  const report = runHostCheck({
    now: NOW,
    run: fakeRun({ dfFreeKb: 16 * 1024 * 1024, pmStart: 'Wed Dec 16 12:34:22 2026' }),
  })
  assert.equal(report.ok, true, JSON.stringify(report.results))
})

test('alerts on a PM2 daemon older than the console login (12-16 incident)', () => {
  const report = runHostCheck({
    now: NOW,
    run: fakeRun({ dfFreeKb: 16 * 1024 * 1024, pmStart: 'Thu Dec  3 21:58:00 2026' }),
  })
  const session = report.results.find((r) => r.name === 'pm2-session')
  assert.equal(report.ok, false)
  assert.equal(session.ok, false)
  assert.match(session.detail, /pm2 kill && pm2 resurrect/)
})

test('alerts on low disk, dead Redis and offline processes, independently', () => {
  const report = runHostCheck({
    now: NOW,
    run: fakeRun({
      dfFreeKb: 8 * 1024 * 1024,
      pmStart: 'Wed Dec 16 12:34:22 2026',
      redis: 'Could not connect',
      jlist: [{ name: 'arena-worker', pm2_env: { status: 'stopped' } }],
    }),
  })
  const failed = report.results.filter((r) => !r.ok).map((r) => r.name)
  assert.deepEqual(failed, ['disk', 'redis', 'pm2-processes'])
})

test('a command that throws is an alert, not a crash', () => {
  const report = runHostCheck({
    now: NOW,
    run: () => {
      throw new Error('boom')
    },
  })
  assert.equal(report.ok, false)
  assert.ok(report.results.every((r) => !r.ok))
  // pm2-processes is skipped (no daemon pid), every other check reports the error.
  const errored = report.results.filter((r) => /check failed/.test(r.detail)).map((r) => r.name)
  assert.deepEqual(errored, ['disk', 'pm2-session', 'redis'])
})

test('never runs pm2 jlist when no daemon exists (it would start one)', () => {
  const calls = []
  const report = runHostCheck({
    now: NOW,
    run: fakeRun({ dfFreeKb: 16 * 1024 * 1024, pmStart: '', daemon: false, calls }),
  })
  assert.equal(calls.includes('pm2'), false)
  const failed = report.results.filter((r) => !r.ok).map((r) => r.name)
  assert.deepEqual(failed, ['pm2-session', 'pm2-processes'])
})

test('a missing console login is an alert, not a pass', () => {
  const report = runHostCheck({
    now: NOW,
    run: fakeRun({ dfFreeKb: 16 * 1024 * 1024, pmStart: 'Wed Dec 16 12:34:22 2026', last: '' }),
  })
  const session = report.results.find((r) => r.name === 'pm2-session')
  assert.equal(session.ok, false)
  assert.match(session.detail, /cannot read the current console login/)
})

test('pm2 jlist parsing skips a version-mismatch notice before the JSON', () => {
  const out =
    '>>>> In-memory PM2 is out-of-date, do:\n>>>> $ pm2 update\n' +
    JSON.stringify([{ name: 'arena-worker', pm2_env: { status: 'errored' } }])
  assert.deepEqual(offlinePm2Processes(out), ['arena-worker'])
  assert.throws(() => offlinePm2Processes('no json here'), /no JSON array/)
})

test('pm2 jlist parsing skips bracketed [PM2][WARN] notices and reads an empty list', () => {
  const rows = JSON.stringify([{ name: 'arena-ingest-worker', pm2_env: { status: 'stopped' } }])
  assert.deepEqual(
    offlinePm2Processes(`[PM2][WARN] Current process list is not synchronized\n${rows}\n`),
    ['arena-ingest-worker']
  )
  assert.deepEqual(offlinePm2Processes('[PM2][WARN] no processes\n[]\n'), [])
})
