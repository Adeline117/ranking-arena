/**
 * Sweep of orphaned Chrome code-signing clones (#1201, source of #683).
 *
 * Branded Chrome copies its app bundle to
 *   <DARWIN_USER_DIR>/../X/com.google.Chrome.code_sign_clone/code_sign_clone.XXXXXX
 * at launch and removes the copy on a clean exit. A session that is killed
 * leaves its copy (about 1.5 GiB) behind for good. On 2026-12-15 twelve
 * orphans held about 17 GiB, ten of them from one day, and the local deploy
 * was refused for want of room; #725 only reported the free space.
 *
 * The freshness sentinel (every 30 min) removes a clone only when ALL hold:
 *   - its name is code_sign_clone.<letters/digits>;
 *   - it is a real directory (not a symlink) owned by this user;
 *   - it was last modified more than CHROME_CLONE_MIN_AGE_MS ago (a session
 *     being launched right now has not opened its clone yet);
 *   - no process has a file open inside it (`lsof`). The owner's own
 *     long-running Chrome keeps one handle on its clone, so it is kept.
 * When the open-file list cannot be read, nothing is removed.
 */

import { execFile, execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export const CHROME_CLONE_MIN_AGE_MS = 2 * 3_600_000
const CLONE_NAME = /^code_sign_clone\.[A-Za-z0-9]+$/

/**
 * The per-user temp dir as Chrome itself resolves it: confstr
 * DARWIN_USER_TEMP_DIR (`<DARWIN_USER_DIR>/T/`), independent of $TMPDIR.
 * The PM2-managed ingest worker runs without $TMPDIR, so `os.tmpdir()` there
 * is `/tmp` and the clone root came out as `/X/...`: the sweep skipped
 * silently and never removed a single clone in production (#1522).
 */
export function darwinUserTempDir(
  readConf: () => string = () =>
    execFileSync('getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8', timeout: 5_000 })
): string | null {
  if (process.platform !== 'darwin') return null
  try {
    const value = readConf().trim()
    return value.startsWith('/') ? value : null
  } catch {
    return null
  }
}

/** The clones live beside the per-user temp dir `T/`, in `X/`. */
export function chromeCodeSignCloneRoot(
  temporaryDirectory: string = darwinUserTempDir() ?? tmpdir()
): string {
  return resolve(temporaryDirectory, '..', 'X', 'com.google.Chrome.code_sign_clone')
}

let reportedMissingRoot = false

/**
 * macOS ships lsof in /usr/sbin, which the PM2-managed worker's PATH lacks:
 * a bare `lsof` there fails with ENOENT and the sweep never runs (#1522).
 */
export function lsofCommand(
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync
): string {
  return platform === 'darwin' && exists('/usr/sbin/lsof') ? '/usr/sbin/lsof' : 'lsof'
}

/**
 * Open files under each candidate, one `n<path>` line each
 * (`lsof -nP -Fn +D <candidate>`), concatenated.
 *
 * Scoped per candidate on purpose. A whole-system `lsof -Fn` on this host
 * returned different, incomplete lists from run to run, and the old code used
 * any non-empty partial output as if complete: a dry run on 2026-12-17 would
 * have removed clones held by the owner's Chrome and by worker Chromes.
 * `lsof +D` exits 1 both when nothing is open and when it printed holders, so
 * the exit code is not the signal: anything on stderr, a signal, a timeout or
 * a spawn error rejects, and the caller then removes nothing.
 */
export function listOpenPaths(candidates: readonly string[]): Promise<string> {
  const command = lsofCommand()
  return candidates.reduce<Promise<string>>(
    (previous, candidate) =>
      previous.then(
        (collected) =>
          new Promise((resolvePaths, reject) => {
            execFile(
              command,
              ['-nP', '-Fn', '+D', candidate],
              { maxBuffer: 64 * 1024 * 1024, timeout: 60_000 },
              (error, stdout, stderr) => {
                const exitCode =
                  error && typeof (error as NodeJS.ErrnoException).code === 'number'
                    ? ((error as unknown as { code: number }).code as number)
                    : error
                      ? null
                      : 0
                const killed = Boolean(error && (error as { killed?: boolean }).killed)
                if (
                  killed ||
                  (exitCode !== 0 && exitCode !== 1) ||
                  (typeof stderr === 'string' && stderr.trim().length > 0)
                ) {
                  reject(
                    error ?? new Error(`lsof +D ${candidate} wrote to stderr: ${String(stderr)}`)
                  )
                  return
                }
                resolvePaths(collected + (typeof stdout === 'string' ? stdout : ''))
              }
            )
          })
      ),
    Promise.resolve('')
  )
}

export interface ChromeCloneSweepOptions {
  root?: string
  now?: number
  minAgeMs?: number
  uid?: number
  openPaths?: (candidates: readonly string[]) => Promise<string>
  remove?: (path: string) => Promise<void>
  log?: (message: string) => void
}

export interface ChromeCloneSweepResult {
  removed: number
  keptInUse: number
  keptRecent: number
  failed: number
  /** Why nothing was attempted, when that is the case. */
  skipped?: 'no_clone_directory' | 'open_files_unavailable'
}

/** Never throws: a sweep problem must not stop the sentinel's other checks. */
export async function sweepChromeCodeSignClones(
  options: ChromeCloneSweepOptions = {}
): Promise<ChromeCloneSweepResult> {
  const log = options.log ?? ((message: string) => console.warn(message))
  const result: ChromeCloneSweepResult = { removed: 0, keptInUse: 0, keptRecent: 0, failed: 0 }
  const now = options.now ?? Date.now()
  const minAgeMs = options.minAgeMs ?? CHROME_CLONE_MIN_AGE_MS
  const uid = options.uid ?? process.getuid?.()
  const remove = options.remove ?? ((path: string) => rm(path, { recursive: true, force: true }))

  let root: string
  let names: string[]
  try {
    // lsof reports resolved paths (/private/var/...), so compare resolved.
    root = await realpath(options.root ?? chromeCodeSignCloneRoot())
    names = (await readdir(root)).filter((name) => CLONE_NAME.test(name))
  } catch {
    // Expected on Linux. On macOS a wrong root looks exactly like "Chrome
    // never ran", which is how #1522 hid for a day: say it once per process.
    if (process.platform === 'darwin' && !reportedMissingRoot) {
      reportedMissingRoot = true
      log(
        `[host-disk] chrome clone sweep found no clone directory at ` +
          `${options.root ?? chromeCodeSignCloneRoot()}; nothing swept`
      )
    }
    return { ...result, skipped: 'no_clone_directory' }
  }

  const candidates: string[] = []
  for (const name of names) {
    const path = join(root, name)
    try {
      const stats = await lstat(path)
      if (!stats.isDirectory() || stats.isSymbolicLink()) continue
      if (uid === undefined || stats.uid !== uid) continue
      if (now - stats.mtimeMs < minAgeMs) {
        result.keptRecent += 1
        continue
      }
      candidates.push(path)
    } catch {
      // Gone between readdir and lstat: Chrome removed it itself.
    }
  }
  if (candidates.length === 0) return result

  let open: string
  try {
    open = await (options.openPaths ?? listOpenPaths)(candidates)
  } catch (error) {
    log(
      `[host-disk] chrome clone sweep skipped: open-file list unavailable ` +
        `(${error instanceof Error ? error.message : String(error)})`
    )
    return { ...result, skipped: 'open_files_unavailable' }
  }

  for (const path of candidates) {
    if (open.includes(`n${path}\n`) || open.includes(`n${path}/`)) {
      result.keptInUse += 1
      continue
    }
    try {
      await remove(path)
      result.removed += 1
    } catch (error) {
      result.failed += 1
      log(
        `[host-disk] chrome clone sweep could not remove ${path}: ` +
          `${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
  if (result.removed > 0 || result.failed > 0) {
    log(
      `[host-disk] chrome clone sweep: removed ${result.removed} orphaned code_sign_clone ` +
        `director${result.removed === 1 ? 'y' : 'ies'} (in use ${result.keptInUse}, ` +
        `recent ${result.keptRecent}, failed ${result.failed})`
    )
  }
  return result
}
