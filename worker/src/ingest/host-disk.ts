/**
 * Host disk free-space report and pages (issue #725, incident #683).
 *
 * Killed branded-Chrome sessions left 1.5 GiB code_sign_clone copies behind
 * until 46 GiB were gone and several ingest deploys were refused for want of
 * room. Nothing reported the host's free space. Now:
 *   - the freshness sentinel (every 30 min) reads it and pages below
 *     HOST_DISK_WARN_BYTES (15 GiB) and, separately, below
 *     HOST_DISK_CRITICAL_BYTES (10 GiB: the local deploy gate in
 *     worker/deploy-ingest-local.sh refuses an install with less free);
 *   - the daily digest carries one line with the free space every day.
 *
 * The figure is what `df -Pk` reports as Available (f_bavail × f_bsize) for
 * the home volume, which holds the release root, the PM2 logs and the
 * browser profiles.
 */

import { statfs } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import type IORedis from 'ioredis'
import { alert as defaultAlert } from '@/lib/ingest/alerting'

const GIB = 1024 ** 3
export const HOST_DISK_WARN_BYTES = 15 * GIB
export const HOST_DISK_CRITICAL_BYTES = 10 * GIB

export type HostDiskLevel = 'ok' | 'warning' | 'critical'

export interface HostDiskReading {
  host: string
  path: string
  freeBytes: number
  totalBytes: number
}

export async function readHostDisk(path: string = homedir()): Promise<HostDiskReading> {
  const stats = await statfs(path)
  return {
    host: hostname(),
    path,
    freeBytes: Number(stats.bavail) * Number(stats.bsize),
    totalBytes: Number(stats.blocks) * Number(stats.bsize),
  }
}

export function classifyHostDisk(freeBytes: number): HostDiskLevel {
  if (freeBytes < HOST_DISK_CRITICAL_BYTES) return 'critical'
  if (freeBytes < HOST_DISK_WARN_BYTES) return 'warning'
  return 'ok'
}

const gib = (bytes: number) => (bytes / GIB).toFixed(1)

export function formatHostDisk(reading: HostDiskReading): string {
  return (
    `主机 ${reading.host} 磁盘剩余 ${gib(reading.freeBytes)} GiB` +
    ` / 共 ${gib(reading.totalBytes)} GiB（${reading.path}）`
  )
}

/**
 * Page when free space is under a threshold. Warning and critical have
 * separate page keys, so falling from warning to critical pages again inside
 * the warning's 6h cooldown. Returns the level for the caller's report.
 */
export async function alertHostDisk(
  redis: IORedis,
  reading: HostDiskReading,
  send: typeof defaultAlert = defaultAlert
): Promise<HostDiskLevel> {
  const level = classifyHostDisk(reading.freeBytes)
  if (level === 'ok') return level
  await send(redis, {
    sourceSlug: `framework:host-disk-${level === 'critical' ? 'critical' : 'low'}:${reading.host}`,
    phase: 0,
    tier: 'maint',
    page: true,
    message:
      level === 'critical'
        ? `[严重] ${formatHostDisk(reading)}，低于 10 GiB：本机抓取部署会被拦下，` +
          '请先清理（常见来源：Chrome code_sign_clone，见 #683）。'
        : `[警告] ${formatHostDisk(reading)}，低于 15 GiB（部署门槛 10 GiB）。`,
  })
  return level
}

export interface HostDiskReportOptions {
  read?: () => Promise<HostDiskReading>
  send?: typeof defaultAlert
  log?: (message: string) => void
}

/**
 * Freshness-sentinel step: read, log the figure, page under a threshold.
 * A failed read is logged and reported as null; it must not stop the
 * sentinel's other checks. An undelivered page still throws, like every
 * other sentinel page.
 */
export async function reportHostDisk(
  redis: IORedis,
  options: HostDiskReportOptions = {}
): Promise<{ level: HostDiskLevel; freeGiB: number } | null> {
  const log = options.log ?? ((message: string) => console.warn(message))
  let reading: HostDiskReading
  try {
    reading = await (options.read ?? readHostDisk)()
  } catch (error) {
    log(`[host-disk] free-space read failed: ${error instanceof Error ? error.message : error}`)
    return null
  }
  log(`[host-disk] ${formatHostDisk(reading)}`)
  const level = await alertHostDisk(redis, reading, options.send)
  return { level, freeGiB: Number(gib(reading.freeBytes)) }
}

/** Daily-digest step: one line with the free space every day, digest only. */
export async function queueHostDiskDigestLine(
  redis: IORedis,
  options: HostDiskReportOptions = {}
): Promise<void> {
  const send = options.send ?? defaultAlert
  let message: string
  try {
    const reading = await (options.read ?? readHostDisk)()
    const level = classifyHostDisk(reading.freeBytes)
    message =
      formatHostDisk(reading) +
      (level === 'critical'
        ? '（严重：低于 10 GiB）'
        : level === 'warning'
          ? '（警告：低于 15 GiB）'
          : '')
  } catch (error) {
    message = `主机磁盘剩余空间读取失败：${error instanceof Error ? error.message : String(error)}`
  }
  await send(redis, { sourceSlug: 'framework:host-disk', phase: 0, tier: 'maint', message })
}
