import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const CONFIG = join(ROOT, 'worker/ecosystem.local-scoring.config.cjs')
const DEPLOY = join(ROOT, 'worker/deploy-scoring-local.sh')
const GATE_FILE = 'lib/cron/v1-ranking-command-chain-publication.ts'

function put(path, contents = '', mode) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
  if (mode) chmodSync(path, mode)
}

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.trim()
}

// ── PM2 config ──────────────────────────────────────────────────────────────

function loadConfig(env) {
  const clean = { ...process.env, ...env }
  delete clean.NODE_OPTIONS
  for (const name of ['ARENA_SCORING_RELEASE_DIR', 'ARENA_NODE_BIN']) {
    if (env[name] === undefined) delete clean[name]
  }
  return spawnSync(
    process.execPath,
    ['-e', `process.stdout.write(JSON.stringify(require(${JSON.stringify(CONFIG)})))`],
    { encoding: 'utf8', env: clean }
  )
}

function makeRelease(t, { artifact = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'arena-scoring-config-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const releaseDir = join(root, 'release')
  mkdirSync(join(releaseDir, 'worker', 'logs'), { recursive: true })
  put(join(releaseDir, 'worker', '.env'), 'X=1\n')
  if (artifact) put(join(releaseDir, 'worker', 'dist', 'scoring-worker.mjs'), 'export {}\n')
  return releaseDir
}

test('PM2 runs the prebuilt release artifact with an explicit node, never npx tsx', (t) => {
  const releaseDir = makeRelease(t)
  const r = loadConfig({ ARENA_SCORING_RELEASE_DIR: releaseDir, ARENA_NODE_BIN: process.execPath })
  assert.equal(r.status, 0, r.stderr)
  const [app] = JSON.parse(r.stdout).apps
  assert.equal(app.name, 'arena-worker')
  assert.equal(app.cwd, releaseDir)
  assert.equal(app.script, join(releaseDir, 'worker', 'dist', 'scoring-worker.mjs'))
  assert.equal(app.interpreter, process.execPath)
  assert.doesNotMatch(JSON.stringify(app), /npx|tsx/)
  assert.equal(app.env_file, undefined)
})

test('PM2 config fails closed without a built artifact or release dir', (t) => {
  const releaseDir = makeRelease(t, { artifact: false })
  const missing = loadConfig({
    ARENA_SCORING_RELEASE_DIR: releaseDir,
    ARENA_NODE_BIN: process.execPath,
  })
  assert.notEqual(missing.status, 0)
  assert.match(missing.stderr, /prebuilt scoring worker artifact/)
  const noDir = loadConfig({ ARENA_NODE_BIN: process.execPath })
  assert.notEqual(noDir.status, 0)
  assert.match(noDir.stderr, /ARENA_SCORING_RELEASE_DIR is required/)
})

// ── deploy script ───────────────────────────────────────────────────────────

function makeRepo(t, { gateOpen, gatePreamble = '' }) {
  const root = mkdtempSync(join(tmpdir(), 'arena-scoring-deploy-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const repo = join(root, 'repo')
  mkdirSync(join(repo, 'worker'), { recursive: true })
  copyFileSync(DEPLOY, join(repo, 'worker', 'deploy-scoring-local.sh'))
  put(
    join(repo, GATE_FILE),
    `${gatePreamble}export const V1_RANKING_COMMAND_CHAIN_PUBLISHED = ${gateOpen} as const\n`
  )
  put(join(repo, 'worker', 'build-scoring-worker.mjs'), '// stub\n')
  put(join(repo, 'worker', 'ecosystem.local-scoring.config.cjs'), '// stub\n')
  git(repo, 'init', '--quiet', '--initial-branch=main')
  git(repo, 'config', 'user.email', 'qa@example.test')
  git(repo, 'config', 'user.name', 'Arena QA')
  git(repo, 'add', '.')
  git(repo, 'commit', '--quiet', '-m', 'release')
  const sha = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'update-ref', 'refs/remotes/origin/main', sha)

  // Fake toolchain: node (runs the build stub), npm, pm2. All log their argv.
  const bin = join(root, 'bin')
  const log = join(root, 'calls.log')
  writeFileSync(log, '')
  put(
    join(bin, 'node'),
    `#!/usr/bin/env bash\necho "node $*" >> "${log}"\nfor a in "$@"; do case "$a" in --outdir=*) d="\${a#--outdir=}"; mkdir -p "$d"; echo 'export {}' > "$d/scoring-worker.mjs"; echo 'export {}' > "$d/scoring-preflight.mjs";; *scoring-preflight.mjs) [ -z "$FAKE_PREFLIGHT_FAIL" ] || { echo '[scoring-preflight] ✗ readiness RPC is unavailable (connect_timeout; cause: Error)' >&2; exit 1; };; esac; done\n`,
    0o755
  )
  put(
    join(bin, 'npm'),
    `#!/usr/bin/env bash\necho "npm $*" >> "${log}"\n[ -z "$FAKE_NPM_FAIL" ] || exit 1\n`,
    0o755
  )
  put(
    join(bin, 'pm2'),
    `#!/usr/bin/env bash\necho "pm2 $*" >> "${log}"\nif [ "$1" = start ] && [ "\${FAKE_PM2_READY:-1}" = 1 ]; then mkdir -p "$ARENA_SCORING_RELEASE_DIR/worker/logs"; echo '[heartbeat] redis-hset-committed node=scoring@mac pid=1' >> "$ARENA_SCORING_RELEASE_DIR/worker/logs/scoring-out.log"; fi\nif [ "$1" = pid ]; then if [ "\${FAKE_PM2_DEAD:-0}" = 1 ]; then echo 0; elif [ "\${FAKE_PM2_FLAPPING:-0}" = 1 ]; then echo $RANDOM$RANDOM; else echo 4242; fi; fi\n`,
    0o755
  )
  const envFile = join(root, 'worker.env')
  writeFileSync(envFile, 'X=1\n')
  return { root, repo, sha, bin, log, envFile, releaseRoot: join(root, 'releases') }
}

function deploy(ctx, args, extraEnv = {}) {
  return spawnSync('bash', [join(ctx.repo, 'worker', 'deploy-scoring-local.sh'), ...args], {
    cwd: ctx.repo,
    encoding: 'utf8',
    env: {
      ...process.env,
      ARENA_NODE_BIN: join(ctx.bin, 'node'),
      ARENA_PM2_BIN: join(ctx.bin, 'pm2'),
      ARENA_SCORING_RELEASE_ROOT: ctx.releaseRoot,
      ARENA_SCORING_ENV_FILE: ctx.envFile,
      ARENA_SCORING_READY_TIMEOUT_SECONDS: '2',
      ARENA_SCORING_STABLE_SECONDS: '1',
      ...extraEnv,
    },
  })
}

test('rejects a non-40-hex target', (t) => {
  const ctx = makeRepo(t, { gateOpen: false })
  assert.equal(deploy(ctx, ['--target-sha=main']).status, 2)
})

test('dry-run is read-only: prints the plan, writes nothing, never touches PM2', (t) => {
  const ctx = makeRepo(t, { gateOpen: false })
  const r = deploy(ctx, [`--target-sha=${ctx.sha}`, '--dry-run'])
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /gate_open=0/)
  assert.match(r.stdout, /dry-run: no files written, PM2 untouched/)
  assert.equal(existsSync(ctx.releaseRoot), false)
  assert.equal(readFileSync(ctx.log, 'utf8'), '')
})

test('a real run refuses while the V1 ranking command chain is unpublished', (t) => {
  const ctx = makeRepo(t, { gateOpen: false })
  const r = deploy(ctx, [`--target-sha=${ctx.sha}`])
  assert.equal(r.status, 1)
  assert.match(r.stderr, /scoring deploy is suspended/)
  assert.equal(existsSync(ctx.releaseRoot), false)
  assert.equal(readFileSync(ctx.log, 'utf8'), '')
})

test('refuses a commit that is not in origin/main', (t) => {
  const ctx = makeRepo(t, { gateOpen: true })
  put(join(ctx.repo, 'extra.txt'), 'x')
  git(ctx.repo, 'add', '.')
  git(ctx.repo, 'commit', '--quiet', '-m', 'unmerged')
  const r = deploy(ctx, [`--target-sha=${git(ctx.repo, 'rev-parse', 'HEAD')}`, '--dry-run'])
  assert.equal(r.status, 1)
  assert.match(r.stderr, /not in origin\/main/)
})

test('with the gate open: immutable release, build, PM2 start, heartbeat proof, current pointer', (t) => {
  const ctx = makeRepo(t, { gateOpen: true })
  const r = deploy(ctx, [`--target-sha=${ctx.sha}`])
  assert.equal(r.status, 0, r.stderr + r.stdout)
  const release = join(ctx.releaseRoot, ctx.sha)
  assert.ok(existsSync(join(release, GATE_FILE)), 'release materialized from git archive')
  assert.ok(existsSync(join(release, 'worker', 'dist', 'scoring-worker.mjs')))
  assert.equal(readFileSync(join(release, 'worker', '.env'), 'utf8'), 'X=1\n')
  const calls = readFileSync(ctx.log, 'utf8')
  assert.match(calls, /npm ci --ignore-scripts/)
  assert.match(calls, /node .*build-scoring-worker\.mjs --outdir=/)
  assert.match(calls, /pm2 start .*ecosystem\.local-scoring\.config\.cjs --only arena-worker/)
  assert.doesNotMatch(calls, /tsx/)
  assert.match(r.stdout, /arena-worker running/)

  // Releases are immutable: redeploying the same sha refuses.
  const again = deploy(ctx, [`--target-sha=${ctx.sha}`])
  assert.equal(again.status, 1)
  assert.match(again.stderr, /already exists/)
})

test('keeps the new and the previous release, archives the logs of older ones and removes them (#1217)', (t) => {
  const ctx = makeRepo(t, { gateOpen: true })
  const next = (label) => {
    git(ctx.repo, 'commit', '--quiet', '--allow-empty', '-m', label)
    const sha = git(ctx.repo, 'rev-parse', 'HEAD')
    git(ctx.repo, 'update-ref', 'refs/remotes/origin/main', sha)
    return sha
  }
  const first = ctx.sha
  assert.equal(deploy(ctx, [`--target-sha=${first}`]).status, 0)
  const second = next('second')
  const afterSecond = deploy(ctx, [`--target-sha=${second}`])
  assert.equal(afterSecond.status, 0, afterSecond.stderr + afterSecond.stdout)
  // Two releases: nothing is superseded yet.
  assert.ok(existsSync(join(ctx.releaseRoot, first)))
  assert.doesNotMatch(afterSecond.stdout, /removed superseded release/)

  // Directories the cleanup must not touch.
  const foreign = join(ctx.releaseRoot, 'not-a-release')
  mkdirSync(foreign, { recursive: true })
  const bare = join(ctx.releaseRoot, 'a'.repeat(40))
  mkdirSync(bare, { recursive: true })

  const third = next('third')
  const r = deploy(ctx, [`--target-sha=${third}`])
  assert.equal(r.status, 0, r.stderr + r.stdout)
  assert.match(r.stdout, new RegExp(`removed superseded release ${first}`))
  assert.ok(
    !existsSync(join(ctx.releaseRoot, first)),
    'the release before the previous one is gone'
  )
  assert.match(
    readFileSync(join(ctx.releaseRoot, 'logs', first, 'scoring-out.log'), 'utf8'),
    /redis-hset-committed/,
    'its scoring log was archived first'
  )
  assert.ok(
    existsSync(join(ctx.releaseRoot, second, 'worker', 'dist', 'scoring-worker.mjs')),
    'previous release kept for rollback'
  )
  assert.ok(existsSync(join(ctx.releaseRoot, third, 'worker', 'dist', 'scoring-worker.mjs')))
  assert.ok(existsSync(foreign), 'a directory that is not named by a commit is kept')
  assert.ok(existsSync(bare), 'a commit-named directory without the built artifact is kept')
})

test('a superseded release whose logs cannot be archived is left in place (#1217)', (t) => {
  const ctx = makeRepo(t, { gateOpen: true })
  const next = (label) => {
    git(ctx.repo, 'commit', '--quiet', '--allow-empty', '-m', label)
    const sha = git(ctx.repo, 'rev-parse', 'HEAD')
    git(ctx.repo, 'update-ref', 'refs/remotes/origin/main', sha)
    return sha
  }
  const first = ctx.sha
  assert.equal(deploy(ctx, [`--target-sha=${first}`]).status, 0)
  assert.equal(deploy(ctx, [`--target-sha=${next('second')}`]).status, 0)
  // An archive of that name already exists: moving the logs would overwrite it.
  mkdirSync(join(ctx.releaseRoot, 'logs', first), { recursive: true })

  const r = deploy(ctx, [`--target-sha=${next('third')}`])
  assert.equal(r.status, 0, r.stderr + r.stdout)
  assert.match(r.stderr, new RegExp(`logs of ${first} could not be archived; release kept`))
  assert.ok(existsSync(join(ctx.releaseRoot, first, 'worker', 'logs', 'scoring-out.log')))
})

test('PM2 is started with the stable interpreter path as given, not its resolution (#681)', (t) => {
  const ctx = makeRepo(t, { gateOpen: true })
  // Homebrew layout: opt/node@22 is a symlink to the versioned Cellar dir.
  const optDir = join(ctx.root, 'homebrew', 'opt')
  mkdirSync(optDir, { recursive: true })
  symlinkSync(ctx.bin, join(optDir, 'node@22'))
  const stable = join(optDir, 'node@22', 'node')
  const pm2 = join(ctx.bin, 'pm2')
  writeFileSync(
    pm2,
    readFileSync(pm2, 'utf8').replace(
      'echo "pm2 $*" >> ',
      'echo "pm2-interpreter $ARENA_NODE_BIN" >> "' + ctx.log + '"\necho "pm2 $*" >> '
    )
  )
  const r = deploy(ctx, [`--target-sha=${ctx.sha}`], { ARENA_NODE_BIN: stable })
  assert.equal(r.status, 0, r.stderr + r.stdout)
  const calls = readFileSync(ctx.log, 'utf8')
  const interpreters = calls.split('\n').filter((line) => line.startsWith('pm2-interpreter '))
  assert.ok(interpreters.length > 0, 'pm2 start was invoked')
  for (const line of interpreters) assert.equal(line, `pm2-interpreter ${stable}`)
})

test('refuses a versioned Cellar or non-normalized interpreter path before any work', (t) => {
  const ctx = makeRepo(t, { gateOpen: true })
  const cellar = deploy(ctx, [`--target-sha=${ctx.sha}`, '--dry-run'], {
    ARENA_NODE_BIN: join(ctx.root, 'Cellar', 'node@22', '22.23.5_1', 'bin', 'node'),
  })
  assert.equal(cellar.status, 1)
  assert.match(cellar.stderr, /versioned Homebrew Cellar path/)
  assert.match(cellar.stderr, /\/opt\/homebrew\/opt\/node@22\/bin\/node/)
  const dotted = deploy(ctx, [`--target-sha=${ctx.sha}`, '--dry-run'], {
    ARENA_NODE_BIN: `${ctx.bin}/../bin/node`,
  })
  assert.equal(dotted.status, 1)
  assert.match(dotted.stderr, /normalized absolute path/)
  assert.equal(readFileSync(ctx.log, 'utf8'), '')
})

test('rolls back (no previous release → stopped) when the heartbeat never appears', (t) => {
  const ctx = makeRepo(t, { gateOpen: true })
  const r = deploy(ctx, [`--target-sha=${ctx.sha}`], { FAKE_PM2_READY: '0' })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /rolling back/)
  assert.match(readFileSync(ctx.log, 'utf8'), /pm2 delete arena-worker/)
  assert.equal(existsSync(join(ctx.releaseRoot, 'current')), false)
})

test('a failed preflight changes nothing: PM2 is never called and the running release stays', (t) => {
  const ctx = makeRepo(t, { gateOpen: true })
  // A healthy previous release is running.
  const first = deploy(ctx, [`--target-sha=${ctx.sha}`])
  assert.equal(first.status, 0, first.stderr + first.stdout)
  const previous = join(ctx.releaseRoot, ctx.sha)

  put(join(ctx.repo, 'next.txt'), 'x')
  git(ctx.repo, 'add', '.')
  git(ctx.repo, 'commit', '--quiet', '-m', 'next')
  const next = git(ctx.repo, 'rev-parse', 'HEAD')
  git(ctx.repo, 'update-ref', 'refs/remotes/origin/main', next)
  writeFileSync(ctx.log, '')

  const r = deploy(ctx, [`--target-sha=${next}`], { FAKE_PREFLIGHT_FAIL: '1' })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /connect_timeout/)
  assert.match(r.stderr, /scoring preflight failed; arena-worker was not touched/)
  const calls = readFileSync(ctx.log, 'utf8')
  assert.match(calls, /node .*scoring-preflight\.mjs/)
  assert.doesNotMatch(calls, /pm2 /, 'PM2 must not be touched after a failed preflight')
  assert.doesNotMatch(r.stderr, /rolling back/)
  // The previous release is still current and the failed sha can be retried.
  assert.equal(readFileSync(join(previous, 'worker', '.env'), 'utf8'), 'X=1\n')
  assert.equal(existsSync(join(ctx.releaseRoot, next)), false)
  assert.deepEqual(
    readdirSync(ctx.releaseRoot).filter((name) => name.startsWith('.staging-')),
    []
  )
  const retry = deploy(ctx, [`--target-sha=${next}`])
  assert.equal(retry.status, 0, retry.stderr + retry.stdout)
})

test('the preflight runs after the build and before any PM2 command', (t) => {
  const ctx = makeRepo(t, { gateOpen: true })
  const r = deploy(ctx, [`--target-sha=${ctx.sha}`])
  assert.equal(r.status, 0, r.stderr + r.stdout)
  const calls = readFileSync(ctx.log, 'utf8').split('\n')
  const build = calls.findIndex((line) => /build-scoring-worker\.mjs/.test(line))
  const preflight = calls.findIndex((line) => /scoring-preflight\.mjs/.test(line))
  const firstPm2 = calls.findIndex((line) => line.startsWith('pm2 '))
  assert.ok(build >= 0 && preflight > build && firstPm2 > preflight, calls.join(' | '))
})

function nextCommit(ctx) {
  put(join(ctx.repo, `next-${Date.now()}-${Math.random()}.txt`), 'x')
  git(ctx.repo, 'add', '.')
  git(ctx.repo, 'commit', '--quiet', '-m', 'next')
  const sha = git(ctx.repo, 'rev-parse', 'HEAD')
  git(ctx.repo, 'update-ref', 'refs/remotes/origin/main', sha)
  return sha
}

test('a heartbeat left in the log by an earlier life does not prove a rollback', (t) => {
  const ctx = makeRepo(t, { gateOpen: true })
  const first = deploy(ctx, [`--target-sha=${ctx.sha}`])
  assert.equal(first.status, 0, first.stderr + first.stdout)
  const previousLog = join(ctx.releaseRoot, ctx.sha, 'worker', 'logs', 'scoring-out.log')
  assert.match(readFileSync(previousLog, 'utf8'), /redis-hset-committed node=scoring@/)

  // Neither the new release nor the restarted previous one ever heartbeats,
  // while PM2 keeps reporting a pid (a crash loop looks like this).
  const r = deploy(ctx, [`--target-sha=${nextCommit(ctx)}`], { FAKE_PM2_READY: '0' })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /rollback to .* FAILED — manual recovery required/)
  assert.doesNotMatch(r.stderr, /restored/)
})

test('a rollback is restored only on a fresh heartbeat from the previous release', (t) => {
  const ctx = makeRepo(t, { gateOpen: true })
  assert.equal(deploy(ctx, [`--target-sha=${ctx.sha}`]).status, 0)
  // The new release dies after its heartbeat; the previous one comes back.
  const pm2 = join(ctx.bin, 'pm2')
  const original = readFileSync(pm2, 'utf8')
  const next = nextCommit(ctx)
  writeFileSync(
    pm2,
    original.replace(
      'if [ "$1" = pid ]; then',
      `if [ "$1" = pid ] && [[ "$(cat "${ctx.root}/last-start" 2>/dev/null)" == *${next}* ]]; then echo 0; elif [ "$1" = pid ]; then`
    ) +
      `\nif [ "$1" = start ]; then echo "$ARENA_SCORING_RELEASE_DIR" > "${ctx.root}/last-start"; fi\n`
  )
  const r = deploy(ctx, [`--target-sha=${next}`])
  assert.equal(r.status, 1)
  assert.match(r.stderr, new RegExp(`previous release .*${ctx.sha} restored`))
})

test('a pid that changes after the heartbeat is a crash loop, not liveness', (t) => {
  const ctx = makeRepo(t, { gateOpen: true })
  const r = deploy(ctx, [`--target-sha=${ctx.sha}`], { FAKE_PM2_FLAPPING: '1' })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /rolling back/)
  assert.equal(existsSync(join(ctx.releaseRoot, 'current')), false)
})

test('the deploy waits longer than the startup gate is allowed to take', () => {
  const gate = readFileSync(join(ROOT, 'worker/src/ingest/metric-trust-readiness.ts'), 'utf8')
  const gateMs = Number(
    gate
      .match(/export const METRIC_TRUST_READINESS_GATE_TIMEOUT_MS = ([0-9_]+)/)?.[1]
      .replaceAll('_', '')
  )
  const statementSeconds = Number(
    gate.match(/export const METRIC_TRUST_READINESS_STATEMENT_TIMEOUT_SECONDS = ([0-9]+)/)?.[1]
  )
  const waitSeconds = Number(
    readFileSync(DEPLOY, 'utf8').match(
      /READY_TIMEOUT="\$\{ARENA_SCORING_READY_TIMEOUT_SECONDS:-([0-9]+)\}"/
    )?.[1]
  )
  assert.ok(Number.isFinite(gateMs) && gateMs > 0, 'gate budget constant not found')
  assert.ok(Number.isFinite(waitSeconds) && waitSeconds > 0, 'deploy default not found')
  // The statement budget sits inside the gate's race; the deploy must outlast
  // the race plus the pool's 10 s connection timeout and some start-up time.
  assert.ok(statementSeconds * 1000 < gateMs)
  assert.ok(
    waitSeconds * 1000 >= gateMs + 10_000 + 20_000,
    `deploy waits ${waitSeconds}s but the gate may take ${gateMs / 1000}s`
  )
})

test('a comment mentioning "= true" does not open the V1 gate', (t) => {
  const ctx = makeRepo(t, {
    gateOpen: false,
    gatePreamble: '// flip to V1_RANKING_COMMAND_CHAIN_PUBLISHED = true at launch\n',
  })
  const r = deploy(ctx, [`--target-sha=${ctx.sha}`])
  assert.equal(r.status, 1)
  assert.equal(readFileSync(ctx.log, 'utf8'), '')
})

test('a failed npm ci leaves no release behind, so the same sha can be retried', (t) => {
  const ctx = makeRepo(t, { gateOpen: true })
  const failed = deploy(ctx, [`--target-sha=${ctx.sha}`], { FAKE_NPM_FAIL: '1' })
  assert.notEqual(failed.status, 0)
  assert.deepEqual(readdirSync(ctx.releaseRoot), [])
  const retry = deploy(ctx, [`--target-sha=${ctx.sha}`])
  assert.equal(retry.status, 0, retry.stderr + retry.stdout)
})

test('a process that is gone after its heartbeat is not live; rollback reports the real outcome', (t) => {
  const ctx = makeRepo(t, { gateOpen: true })
  const r = deploy(ctx, [`--target-sha=${ctx.sha}`], { FAKE_PM2_DEAD: '1' })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /no previous release; arena-worker left stopped/)
  assert.doesNotMatch(r.stderr, /restored/)
  assert.equal(existsSync(join(ctx.releaseRoot, 'current')), false)
})
