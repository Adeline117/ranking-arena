import { mkdir, mkdtemp, readdir, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CHROME_CLONE_MIN_AGE_MS,
  chromeCodeSignCloneRoot,
  darwinUserTempDir,
  listOpenPaths,
  lsofCommand,
  sweepChromeCodeSignClones,
} from '../chrome-clone-sweep'

const NOW = Date.UTC(2026, 11, 15, 9, 0, 0)
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000)

let root: string
const log = jest.fn()

async function clone(name: string, ageHours: number): Promise<string> {
  const path = join(root, name)
  await mkdir(join(path, 'Google Chrome.app'), { recursive: true })
  await writeFile(join(path, 'Google Chrome.app', 'binary'), 'x')
  await utimes(path, hoursAgo(ageHours), hoursAgo(ageHours))
  return path
}

const sweep = (overrides: Parameters<typeof sweepChromeCodeSignClones>[0] = {}) =>
  sweepChromeCodeSignClones({ root, now: NOW, openPaths: async () => 'p1\n', log, ...overrides })

beforeEach(async () => {
  log.mockReset()
  root = await realpath(await mkdtemp(join(tmpdir(), 'clone-sweep-')))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('chrome code_sign_clone sweep (#1201)', () => {
  it('locates the clones beside $TMPDIR', () => {
    expect(chromeCodeSignCloneRoot('/var/folders/s1/abc/T/')).toBe(
      '/var/folders/s1/abc/X/com.google.Chrome.code_sign_clone'
    )
    expect(CHROME_CLONE_MIN_AGE_MS).toBe(2 * 3_600_000)
  })

  it('resolves the temp dir from confstr, not $TMPDIR (#1522)', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    try {
      expect(darwinUserTempDir(() => '/var/folders/s1/abc/T/\n')).toBe('/var/folders/s1/abc/T/')
      expect(darwinUserTempDir(() => '')).toBeNull()
      expect(
        darwinUserTempDir(() => {
          throw new Error('getconf missing')
        })
      ).toBeNull()
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
    Object.defineProperty(process, 'platform', { value: 'linux' })
    try {
      expect(darwinUserTempDir(() => '/var/folders/s1/abc/T/')).toBeNull()
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
  })

  it('calls lsof by absolute path on macOS, where PM2 PATH lacks /usr/sbin (#1522)', () => {
    expect(lsofCommand('darwin', () => true)).toBe('/usr/sbin/lsof')
    expect(lsofCommand('darwin', () => false)).toBe('lsof')
    expect(lsofCommand('linux', () => true)).toBe('lsof')
  })

  it('treats an lsof complaint as unknown, never as "nothing open" (#1522)', async () => {
    // No lsof (ENOENT) or lsof on stderr about the path: both must reject.
    await expect(listOpenPaths([join(root, 'no-such-clone')])).rejects.toBeDefined()
  })

  it('asks lsof only about the old candidates', async () => {
    await clone('code_sign_clone.Old111', 5)
    await clone('code_sign_clone.New222', 0.5)
    const openPaths = jest.fn(async () => '')
    await sweep({ openPaths })
    expect(openPaths).toHaveBeenCalledWith([join(root, 'code_sign_clone.Old111')])
  })

  it('removes an orphan older than two hours and keeps a recent one', async () => {
    await clone('code_sign_clone.Orphan', 12)
    await clone('code_sign_clone.Recent', 1)

    await expect(sweep()).resolves.toEqual({ removed: 1, keptInUse: 0, keptRecent: 1, failed: 0 })
    expect(await readdir(root)).toEqual(['code_sign_clone.Recent'])
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('removed 1 orphaned code_sign_clone directory')
    )
  })

  it('keeps a clone a process has open, as a directory handle or a file inside it', async () => {
    const byHandle = await clone('code_sign_clone.Handle', 300)
    const byFile = await clone('code_sign_clone.Inside', 300)
    await clone('code_sign_clone.Orphan', 300)
    // A name that only shares a prefix with an open path is not "in use".
    await clone('code_sign_clone.Hand', 300)

    const result = await sweep({
      openPaths: async () =>
        `p496\nn${byHandle}\np777\nn${byFile}/Google Chrome.app/binary\nn/usr/lib/dyld\n`,
    })

    expect(result).toEqual({ removed: 2, keptInUse: 2, keptRecent: 0, failed: 0 })
    expect((await readdir(root)).sort()).toEqual([
      'code_sign_clone.Handle',
      'code_sign_clone.Inside',
    ])
  })

  it('removes nothing when the open-file list cannot be read', async () => {
    await clone('code_sign_clone.Orphan', 12)

    await expect(
      sweep({
        openPaths: async () => {
          throw new Error('lsof missing')
        },
      })
    ).resolves.toMatchObject({ removed: 0, skipped: 'open_files_unavailable' })
    expect(await readdir(root)).toEqual(['code_sign_clone.Orphan'])
    expect(log).toHaveBeenCalledWith(expect.stringContaining('open-file list unavailable'))
  })

  it('ignores other names, files, symlinks and another user’s directory', async () => {
    await clone('something_else.abc', 12)
    await clone('code_sign_clone.bad-name', 12)
    await writeFile(join(root, 'code_sign_clone.File'), 'x')
    await utimes(join(root, 'code_sign_clone.File'), hoursAgo(12), hoursAgo(12))
    const target = await clone('code_sign_clone.Target', 0)
    await symlink(target, join(root, 'code_sign_clone.Link'))
    await clone('code_sign_clone.Other', 12)

    // Every directory here belongs to this user; uid + 1 stands for "not mine".
    const mine = process.getuid?.() ?? 0
    const result = await sweep({ uid: mine + 1 })
    expect(result).toEqual({ removed: 0, keptInUse: 0, keptRecent: 0, failed: 0 })

    const own = await sweep()
    expect(own).toEqual({ removed: 1, keptInUse: 0, keptRecent: 1, failed: 0 })
    expect((await readdir(root)).sort()).toEqual([
      'code_sign_clone.File',
      'code_sign_clone.Link',
      'code_sign_clone.Target',
      'code_sign_clone.bad-name',
      'something_else.abc',
    ])
  })

  it('is a no-op without the clone directory (Linux, or Chrome never ran)', async () => {
    await expect(sweep({ root: join(root, 'missing') })).resolves.toEqual({
      removed: 0,
      keptInUse: 0,
      keptRecent: 0,
      failed: 0,
      skipped: 'no_clone_directory',
    })
  })

  it('on macOS says once per process that the clone directory was not found (#1522)', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    try {
      await jest.isolateModulesAsync(async () => {
        const fresh = await import('../chrome-clone-sweep')
        const missing = join(root, 'missing')
        await fresh.sweepChromeCodeSignClones({ root: missing, log })
        await fresh.sweepChromeCodeSignClones({ root: missing, log })
      })
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0][0]).toMatch(/found no clone directory at .*missing; nothing swept/)
  })

  it('does not ask for the open-file list when nothing is old enough', async () => {
    await clone('code_sign_clone.Recent', 1)
    const openPaths = jest.fn(async () => '')

    await expect(sweep({ openPaths })).resolves.toMatchObject({ removed: 0, keptRecent: 1 })
    expect(openPaths).not.toHaveBeenCalled()
  })

  it('counts a failed removal, logs it and keeps going; never throws', async () => {
    await clone('code_sign_clone.A', 12)
    await clone('code_sign_clone.B', 12)
    const remove = jest
      .fn<Promise<void>, [string]>()
      .mockRejectedValueOnce(new Error('EPERM'))
      .mockResolvedValueOnce(undefined)

    await expect(sweep({ remove })).resolves.toEqual({
      removed: 1,
      keptInUse: 0,
      keptRecent: 0,
      failed: 1,
    })
    expect(remove).toHaveBeenCalledTimes(2)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('could not remove'))
  })
})
