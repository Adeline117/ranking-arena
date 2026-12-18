#!/usr/bin/env node
// 阶段 3 第 6 项：从数据库自身能看到的备份/归档迹象（只读）。
// 说明：Supabase 的每日备份和 PITR 开关在项目控制台，数据库里看不到开关本身；
// 这里只取 WAL 归档状态，它能说明“有没有在持续归档 WAL”，不能说明套餐里的备份保留策略。
import { withReadOnly, saveOut } from './_db.mjs'

await withReadOnly(async (q) => {
  const out = {}
  out.now = (
    await q(`SELECT now() AS now, version() AS version, pg_postmaster_start_time() AS started`)
  )[0]
  for (const name of [
    'archive_mode',
    'archive_command',
    'archive_timeout',
    'wal_level',
    'max_wal_senders',
  ]) {
    try {
      out[name] = (await q(`SELECT current_setting($1) AS v`, [name]))[0].v
    } catch (e) {
      out[name] = `读取失败：${e.message}`
    }
  }
  try {
    out.pg_stat_archiver = (
      await q(
        `SELECT archived_count, last_archived_wal, last_archived_time, failed_count, last_failed_wal, last_failed_time, stats_reset FROM pg_stat_archiver`
      )
    )[0]
  } catch (e) {
    out.pg_stat_archiver = `读取失败：${e.message}`
  }
  try {
    out.replication_slots = await q(`SELECT slot_name, slot_type, active FROM pg_replication_slots`)
  } catch (e) {
    out.replication_slots = `读取失败：${e.message}`
  }
  out.db_size = (
    await q(`SELECT pg_size_pretty(pg_database_size(current_database())) AS size`)
  )[0].size
  saveOut('75-backup-evidence.json', out)
  console.log(JSON.stringify(out, null, 1))
})
