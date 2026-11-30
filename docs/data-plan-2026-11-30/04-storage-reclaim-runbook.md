# 存储瘦身操作手册：entries 分区回收空间 + 删除开关（第 4 阶段第 1–2 步）

- 依据：总计划 `docs/DATA_CLASSIFICATION_PLAN_2026-11-30.md` 第 4 阶段；owner 决定 D5（同意瘦身，先导出再删）
- 范围：本手册只写步骤和取证，**不执行**。每一步由 owner 在非评分窗口手动执行
- 相关：#729 / PR #737（entries 降采样补跑程序）、#734（本手册）、#735（零引用旧表）

## 0. 生产只读取证（2026-11-30 19:32–19:46 UTC，只读事务，30s 超时）

| 项目                                  | 结果                                                                                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL                            | 17.6；库 121 GB                                                                                                                             |
| 内存相关参数                          | shared_buffers 512MB、maintenance_work_mem 256MB、work_mem 16MB、autovacuum_work_mem -1（跟随 256MB）、max_wal_size 4GB、max_connections 90 |
| `pg_available_extensions`             | **pg_repack 1.5.2 可用，未安装**；pgstattuple 1.5 可用，未安装；pg_cron 1.6.4 已安装                                                        |
| leaderboard_entries 6 月分区          | reltuples 4.03M，堆 10,019 MB，总 14 GB                                                                                                     |
| 7 月分区                              | 5.24M，堆 18 GB，总 26 GB                                                                                                                   |
| 8 月分区                              | 1.46M，堆 4.9 GB，总 7.1 GB                                                                                                                 |
| 9 / 10 / 11 月分区                    | 2.0 GB / 2.4 GB / 8.7 GB（11 月 6.28M 行，约 1.39 KB/行，含索引和 TOAST）                                                                   |
| 最早快照                              | 2026-06-11 06:27 UTC；早于 180 天的快照 0 个；`arena.prune_leaderboard_snapshots` 已安装                                                    |
| 8 月以前仍是"来源×周期最新通过"的快照 | 6 个（已停采来源，会被永久保留）；8 月以前被 freshness 引用的 0 个；发布 389 个                                                             |
| 信任证据删除开关                      | `trust_evidence_retention_settings.delete_enabled = false`（2026-11-22 03:56 更新过）                                                       |
| 原始响应删除开关                      | `raw_retention_settings.delete_enabled = false`；两个 GC 队列都是 0                                                                         |

### 0.1 6–7 月的 40 GB 是死空间，不是没删的行

按"每天最后一份通过的快照"规则，保留快照的 `actual_count` 合计和分区现有行数对得上：6 月 4.45M 对 4.03M，7 月 6.01M 对 5.24M，8 月 1.46M 对 1.463M。每月随机抽 60 个"应删"快照，6–10 月仍有 entries 的都是 0。#656 之前那条无下界 DELETE 每 6 小时扫全部分区，早就删干净了。

所以：

- PR #737 的补跑程序在生产上预计统计出接近 0，先跑统计模式确认即可。
- 6 月分区按 11 月的行宽（1.39 KB/行）估算活数据约 5.6 GB，死空间约 8 GB；7 月活数据约 7.3 GB，死空间约 19 GB；8 月死空间约 5 GB。合计约 32 GB 可以现在回收（估算，6–7 月的 raw 可能更宽，实测以 pgstattuple 为准）。
- 6 月 11–30 日的快照会在 12 月 8–27 日陆续超过 180 天，被 `prune_leaderboard_snapshots(180)`（worker 维护任务每 6 小时一批，最多 5,000 个快照）连同 entries 一起删掉；7 月在 12 月 28 日到 1 月 27 日、8 月在 1 月 28 日到 2 月 27 日。届时分区里只剩上面那 6 个永久保留快照的行。

## 1. entries 降采样补跑（PR #737）

```bash
# 非评分窗口；DATABASE_URL 用 5432 会话连接（不是 6543 事务池）
DATABASE_URL=… node scripts/maintenance/entries-downsample-backfill.mjs            # 只统计
DATABASE_URL=… node scripts/maintenance/entries-downsample-backfill.mjs --delete   # 统计非 0 才跑
```

程序自带评分窗口暂停、每批上限、超时减半、游标续跑，Ctrl-C 安全。

## 2. 6–7 月分区回收空间

### 2.1 方案选择

| 方案                                        | 锁                                                                                                                                      | 需要的空闲磁盘                                           | 时长（估算）                                           | 结论                                                                                       |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| **A. 等 180 天保留清空后 VACUUM FULL 分区** | 该分区 ACCESS EXCLUSIVE，但分区里只剩几十行，持锁几秒                                                                                   | 几乎为 0                                                 | 秒级                                                   | **推荐**。零拷贝、不装扩展。6 月 12-28 之后、7 月 1-28 之后、8 月 2-28 之后各做一次        |
| **B. pg_repack 单个分区**                   | 开始和结束各一次短暂 ACCESS EXCLUSIVE；中间只挡 DDL                                                                                     | 约等于活数据大小（6 月约 6 GB、7 月约 7.5 GB）+ 同量 WAL | 6 月约 30–60 分钟，7 月约 60–120 分钟                  | 磁盘吃紧、等不到 12 月底时用。7 月可能跨过一次评分窗口，建议只对 6 月做，或 7 月也等方案 A |
| C. 新建分区复制再 DETACH/ATTACH 切换        | DETACH 要父表 ACCESS EXCLUSIVE；有 DEFAULT 分区时不能 DETACH CONCURRENTLY；DETACH 还要检查 metric_trust_observations（10 GB）有没有引用 | 同 B                                                     | 比 B 长，且复制期间要停 prune / 信任保留，或者事后补差 | **不采用**：锁更重、步骤多、要手工复刻权限/RLS/索引/外键触发器，出错面大                   |
| 直接 VACUUM FULL 现在的分区                 | 整个重写期间 ACCESS EXCLUSIVE（几十分钟），所有不按时间裁剪分区的查询（按 trader_id 查历史排名）都会排队                                | 同 B                                                     | 同 B                                                   | **禁止**                                                                                   |

二选一的回答：**现在就要回收用 pg_repack（B），不用新建分区切换（C）**。如果能等到 12 月底，用 A 更省事、风险最低。

### 2.2 方案 A：等保留期清空后 VACUUM FULL（推荐）

执行条件（逐条核对，任何一条不满足就不做）：

1. 当前时间不在评分窗口：偶数小时 UTC 的 :15 之后、下一个奇数小时 :55 之前开始。
2. 保留已清到该月月底：
   ```sql
   SELECT min(scraped_at) FROM arena.leaderboard_snapshots;               -- 应晚于该月最后一天
   SELECT count(*) FROM arena.leaderboard_snapshots
    WHERE scraped_at >= '2026-06-01' AND scraped_at < '2026-07-01';       -- 应只剩永久保留的几个
   ```
   如果 12 月 8 日之后 min(scraped_at) 仍停在 6 月 11 日，说明 worker 维护任务没在跑 prune，先查维护任务日志里的 `snapshot_retention`，不要做下一步。
3. 分区剩余行很少：
   ```sql
   ANALYZE arena.leaderboard_entries_y2026m06;
   SELECT reltuples::bigint, pg_size_pretty(pg_total_relation_size(oid))
     FROM pg_class WHERE oid = 'arena.leaderboard_entries_y2026m06'::regclass;
   ```
   reltuples 应在几千行以内。

执行（owner，`postgres` 角色，5432 会话连接）：

```sql
SET lock_timeout = '3s';          -- 拿不到锁就放弃，避免排队挡住后面的读
SET statement_timeout = '5min';
VACUUM (FULL, VERBOSE, ANALYZE) arena.leaderboard_entries_y2026m06;
```

报 `lock timeout` 就过几分钟重试，不要加长 lock_timeout：排队中的 ACCESS EXCLUSIVE 会挡住它后面所有读这张分区的查询。

回滚：VACUUM FULL 不改数据，没有需要回滚的内容；失败会整体回滚，旧文件不变。

预期：6 月约 14 GB、7 月约 26 GB、8 月约 7 GB 还给文件系统。

### 2.3 方案 B：pg_repack（现在就要空间时）

**先核实（只读）**：

```sql
SELECT name, default_version, installed_version FROM pg_available_extensions WHERE name = 'pg_repack';
-- 2026-11-30：1.5.2 可用，未安装
```

**前置条件**：

1. 空闲磁盘 ≥ 活数据大小的 2 倍（新表 + 索引，加上同量的 WAL 和 PITR 归档）。在 Supabase 后台看磁盘余量；不够先扩盘（扩盘后不会自动缩回，确认计费后再决定）。
2. 客户端 `pg_repack` 版本必须和扩展一致（1.5.2），用 PostgreSQL 17 的库编译。
3. 先在非评分窗口装扩展（DDL，owner 执行）：
   ```sql
   CREATE EXTENSION IF NOT EXISTS pg_repack WITH SCHEMA extensions;
   ```
4. 已跑过 PR #737 的统计模式（确认没有要删的行；有的话先删，再 repack，否则白拷一遍）。
5. 6 月先做，量出实际耗时，再决定 7 月是否继续。

**执行**（偶数小时 :15 刚过开始，留出到下一个评分窗口约 1 小时 40 分钟）：

```bash
pg_repack -k --no-order -j 1 \
  --wait-timeout=30 --no-kill-backend \
  -h <主机> -p 5432 -U postgres -d postgres \
  --table=arena.leaderboard_entries_y2026m06
```

- `-k`：Supabase 的 postgres 角色不是超级用户，必须跳过超级用户检查。
- `--no-order`：不按聚簇顺序重排，只回收空间，少一次排序。
- `-j 1`：索引一个一个建，不并行，控制内存（每个索引构建用 maintenance_work_mem 256MB）。
- `--wait-timeout=30 --no-kill-backend`：结束换表要 ACCESS EXCLUSIVE，30 秒拿不到就放弃，不杀别人的连接。

**锁**：开始时短暂 ACCESS EXCLUSIVE（建日志触发器）；复制和建索引期间持 SHARE UPDATE EXCLUSIVE（挡 DDL 和 VACUUM，不挡读写）；结束换表再短暂 ACCESS EXCLUSIVE。6 月分区不再有新写入，期间只有 prune / 信任保留的删除会写进日志表，最后回放。

**2 GB 实例的风险**：

- 内存：服务端只有一个复制进程加索引构建（256MB），排序溢出到临时文件，不会像 #684 那样吃满内存；但不要同时跑别的重任务（补跑程序、手工大查询）。
- I/O：复制要顺序读整个分区（含死空间，6 月约 14 GB），写约 6 GB 数据 + 同量 WAL，期间评分和前台读会变慢。跨过评分窗口时影响评分耗时。
- 长事务：初始复制是一个长事务，期间 autovacuum 清理不了全库其他表新产生的死行，复制越久，其他热表越膨胀。
- WAL：max_wal_size 4GB，大量写入会触发频繁检查点；PITR 归档同步增大。

**中途失败或中止的回滚**：换表之前中止，原表不受影响，只留下 `repack.*` 临时表和日志触发器。按 pg_repack 文档清理：

```sql
DROP EXTENSION pg_repack CASCADE;   -- 连同 repack schema 下的临时对象和触发器
CREATE EXTENSION pg_repack WITH SCHEMA extensions;   -- 需要再跑时重新装
```

换表之后数据与原表一致，不需要回滚；最后手段是 PITR（整库回退，不推荐）。

**执行前后检查**：

```sql
SELECT pg_size_pretty(pg_total_relation_size('arena.leaderboard_entries_y2026m06'));
SELECT count(*) FROM arena.leaderboard_entries_y2026m06;   -- 前后一致（这张分区不再有新写入）
```

### 2.4 同样适用的其他表

- `arena.trader_series` 3–8 月分区：调研（02-identities-and-tables.md）记录 reltuples≈0 但占 2.4 GB（`downsampleOldSeries(90)` 已把 90 天以前的点挪进周表）。执行前按 2.2 第 3 条逐个分区核对行数，确认接近 0 再用方案 A，秒级。
- `arena.raw_objects`、`arena.metric_trust_*`：每次抓取都在写，**不能** VACUUM FULL；删除开关打开、积压删完以后，用 pg_repack 回收。

## 3. 信任证据和原始响应的删除开关

### 3.1 开关在哪里

两条清理路径都是"两把钥匙"，worker 日志里的 `delete_blocked_by` 列出缺的那把：

| 路径                                                                  | worker env（worker 部署时设置）            | 数据库开关（owner 专用，service_role 只有 SELECT）       | 代码                                                 |
| --------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------- | ---------------------------------------------------- |
| 信任证据（metric_trust_runs/observations/artifacts 和它们钉住的快照） | `INGEST_TRUST_EVIDENCE_RETENTION_DELETE=1` | `arena.trust_evidence_retention_settings.delete_enabled` | `lib/ingest/serving/series.ts` `retainTrustEvidence` |
| 原始响应（raw_objects 指针 + raw-snapshots 存储桶）                   | `INGEST_RAW_RETENTION_DELETE=1`            | `arena.raw_retention_settings.delete_enabled`            | `lib/ingest/raw-retention.ts` `runRawRetention`      |

注意：`cleanupRawObjects(30)` 的例行单批（每次维护 500 个）**不受开关控制**，一直在删；开关只控制额外的批次和孤儿清理。

### 3.2 打开前的条件

1. 有一份打开前的备份，记下编号（脚本要求 `--backup-ref`）。信任证据删除后无法从别处重建。
2. PR #737 的补跑统计已跑过，结果已记录。
3. 发布链路正常：最近一次发布的 cohort、serving head、freshness 都在（这些引用的快照不会被删，但要确认引用关系是当前的）。
4. 非评分窗口操作。
5. 先只开数据库钥匙，观察一个维护周期的计数日志，再在下一次 worker 部署时加 env 钥匙（worker 部署在 V1 下要 owner 另开发布窗口）。

### 3.3 预期删除量（只读取证 2026-11-30）

**信任证据**（`retain_trust_evidence(false, 1000)` 统计模式）：

- 现在符合条件的快照 22,523 个（成功被取代 18,845、失败未发布 3,678），处置方式全部是 `snapshot`（连快照行一起删）。前 200 个候选的 observations、artifacts、entries 都是 0，也就是 6–11 月那些 entries 早已删掉的快照行，约 13 MB。
- 真正的大头是 11 月 18 日起带信任证据的快照：observations 11.3M 行（10 GB）、artifacts 22.2M 行（5.6 GB）、runs 1,921 个。保留规则是"成功被取代且超过 14 天"，所以 **12 月 2 日起**（11-18 + 14 天）每天约有一天的证据变成可删：每个快照的每日代表只删 runs/observations/artifacts（保留 entries），其他快照连 entries 一起删。
- 稳态：信任证据只留最近 14 天加每个来源×周期最新一份加仍被发布引用的，按 11 月下旬的速度（每天约 80 万 entries、约 130 万 observations、约 260 万 artifacts）稳态在 2,000 万行左右，**大约等于现在的规模**。打开开关的作用是**止住无界增长**，不是马上缩小；删出来的空间被新写入复用，要还给系统还得 pg_repack。

**删除速度跟不上产生速度**（重要）：worker 每次维护只调一批，行数上限 10 万（代码里写死的上限），每 6 小时一次，即每天最多约 40 万行；新证据每天约 400 万行（observations + artifacts + entries），而且每次调用最多只看 200 个候选快照，光把 22,523 个旧快照行清掉就要约 113 次调用（worker 节奏下约 28 天）。所以打开以后需要：

- 短期：owner 用脚本的 `drain-trust` 在非评分窗口连续跑批（同一个函数、同样的 3 分钟超时和 5 秒锁超时，每批一个事务）；
- 长期：改 worker，让维护任务在时间预算内连续跑多批（另开 issue，不在本手册范围）。

**原始响应**（`raw_retention_settings` 的扫描进度）：

- 上一次完整指针扫描（11-23 09:59 → 11-24 16:21）：指针 6,147,382 行，超过 30 天 5,566,416 行，**可删 5,543,177 行、存储桶 66.1 GB**；被快照钉住 23,239 行，被信任证据钉住 0 行。
- 正在进行的扫描（11-24 22:01 起）：已扫 5.8M 行，可删 5.70M 行、67.7 GB。
- 孤儿扫描还没完成过一轮，孤儿数量未知。
- 删除后：存储桶约 66 GB 立刻减少（Storage API 删除）；`arena.raw_objects` 表（6 GB）删掉约 94% 的行，空间要 pg_repack 才还给系统。
- 速度：例行单批每次维护 500 个；打开以后每次维护额外最多 40 批（每批 500 个），但整个步骤只有 60 秒预算，还要走 Storage API，实际每次维护大约几千到一万个。550 万个要几个月。和信任证据一样，需要改 worker 加大预算或单独的排空任务（另开 issue）。

### 3.4 owner 执行的开关脚本

`scripts/maintenance/retention-delete-switches.sh`（需要 owner 的 `postgres` 角色，5432 会话连接；不打印连接串）：

```bash
export DATABASE_URL=…     # owner 角色，5432

scripts/maintenance/retention-delete-switches.sh status                          # 只读：两个开关、可删统计、清理审计、扫描进度、表大小
scripts/maintenance/retention-delete-switches.sh enable trust --backup-ref <备份编号>
scripts/maintenance/retention-delete-switches.sh enable raw   --backup-ref <备份编号>
scripts/maintenance/retention-delete-switches.sh drain-trust --max-minutes 30     # 数据库钥匙开着才跑；评分窗口自动等待
scripts/maintenance/retention-delete-switches.sh disable all                     # 急停，任何时候都能跑
```

- `enable` / `drain-trust` 在评分窗口内拒绝执行；`disable` 不受限制。
- `drain-trust` 每批一个事务（`SET LOCAL statement_timeout = '180s'`、`lock_timeout = '5s'`），失败整批回滚、行数上限减半（最低 1,000），删到 0 自动停止；Ctrl-C 等当前批结束。和 worker 同时跑时，函数里的咨询锁会让其中一个返回 `concurrent_purge` 并跳过。
- 回滚：`disable` 只能停止后续删除，已删的数据只能从备份恢复（这就是 `--backup-ref` 的用途）。

### 3.5 打开后的观察

- worker 维护日志里 `trust_evidence_retention.mode` 变成 `delete`、`delete_blocked_by` 为空；`deleted.rows` 每次 > 0。
- `arena.trust_evidence_retention_purges` 里 `state = 'in_progress'` 的行不长期堆积。
- 公开榜单不变：每个 season 的可见行数、`leaderboard_source_freshness` 不变（被引用的快照不会被删）。
- 出现异常立刻 `disable all`。

## 4. 建议顺序

| 时间             | 动作                                                                               |
| ---------------- | ---------------------------------------------------------------------------------- |
| 现在             | 跑 PR #737 统计模式；`status` 记录基线；备份                                       |
| 现在             | `trader_series` 3–8 月空分区 VACUUM FULL（方案 A，秒级）                           |
| 12 月 2 日以后   | 打开信任证据数据库钥匙，`drain-trust` 清掉 22,523 个旧快照行和已到期证据；观察一周 |
| 打开信任证据之后 | 打开原始响应钥匙（存储桶约 66 GB）                                                 |
| 12 月 28 日以后  | 6 月分区 VACUUM FULL（方案 A），约 14 GB                                           |
| 1 月 28 日以后   | 7 月分区，约 26 GB                                                                 |
| 2 月 28 日以后   | 8 月分区，约 7 GB                                                                  |
| 积压删完以后     | 装 pg*repack，回收 raw_objects 和 metric_trust*\* 的空间                           |

如果磁盘等不到 12 月底，6 月分区改用方案 B（pg_repack）。
