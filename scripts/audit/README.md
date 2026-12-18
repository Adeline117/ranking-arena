# scripts/audit：上线审计脚本（只读）

issue #1550。所有脚本只读：数据库会话设了 `default_transaction_read_only = on`（`_db.mjs`），写语句会被 Postgres 拒绝；HTTP 脚本只发 GET、不带登录态。单连接、串行、语句超时 25 秒。

## 运行前提

- Node 22 及以上，仓库已装依赖（用到 `pg`、`dotenv`）。
- 数据库连接串按顺序取：环境变量 `AUDIT_DATABASE_URL` → `SUPABASE_DB_URL` → `DATABASE_URL`。环境文件按顺序找：`AUDIT_ENV_FILE` 指定的文件 → 仓库根 `.env.local` → `~/ranking-arena/.env.local`。
- HTTP 脚本默认打 `https://www.arenafi.org`，可用 `ARENA_URL` 改。

## 一次全部重跑

```bash
cd <仓库根>
for s in 10-stability 20-completeness 25-sanity 30-claims 40-sample 41-sample-pages 50-http-probe 51-http-checks 60-feature-evidence; do
  node scripts/audit/$s.mjs
done
node scripts/audit/90-build-report.mjs   # 重新拼出 docs/audit/Arena_audit_data_v1.md
```

榜单每 2 小时发布一次，重跑得到的是当时的数字，和报告里 2026-12-17 08:08 UTC 的数字会有出入。`40-sample.mjs` 的抽样种子固定，同一份榜单上重跑得到同一批人。

## 脚本清单

| 脚本                                | 对应报告小节     | 做什么                                                                  | 输出（`out/`）                                                           |
| ----------------------------------- | ---------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `_db.mjs`                           | —                | 只读连接、Markdown 表格、写输出文件的公共函数                           | —                                                                        |
| `00-catalog.mjs`                    | 准备             | 列出 arena / public 两个 schema 的表和估算行数                          | `00-catalog.json`                                                        |
| `01-columns.mjs <schema.table ...>` | 准备             | 打印指定表的列                                                          | 只打印                                                                   |
| `02-enums.mjs`                      | 准备             | 来源登记、抓取终态分布、发布头、隔离记录的真实取值                      | 只打印                                                                   |
| `10-stability.mjs`                  | 2.1              | 每来源最近成功抓取、公开榜单数据时间、每天成功/失败次数、每天交易员数量 | `10-stability.md`、`10-stability-daily.json`、`10-stability-counts.json` |
| `20-completeness.mjs`               | 2.2              | 公开榜单展示行里五个字段的非空比例，按来源×窗口                         | `20-completeness.md`、`.json`                                            |
| `25-sanity.mjs`                     | 2.2 补充         | 展示行可疑值计数：双零、ROI 低于 -100%、符号相反、无币种、无显示名      | `25-sanity.md`、`.json`                                                  |
| `30-claims.mjs`                     | 2.3              | 已认领交易员和第一方数据的行数                                          | `30-claims.md`、`.json`                                                  |
| `40-sample.mjs`                     | 2.4              | 抽 20 人（10 个来源 × 2），给出 Arena 链接、交易所链接、ROI、PnL        | `40-sample.md`、`.json`                                                  |
| `41-sample-pages.mjs`               | 2.4              | 逐个打开抽查名单的 Arena 详情页，记状态码和标题                         | `41-sample-pages.txt`                                                    |
| `50-http-probe.mjs`                 | 阶段 1（P）      | 线上公开页面和公开接口的状态码、跳转、标题                              | `50-http-probe.json`                                                     |
| `51-http-checks.mjs`                | 阶段 1（H1–H18） | 针对具体结论的线上接口核对                                              | `51-http-checks.json`                                                    |
| `60-feature-evidence.mjs`           | 阶段 1（E1–E15） | 功能表用到的数据库事实：最近写入时间、行数、迁移是否已应用              | `60-feature-evidence.md`                                                 |
| `90-build-report.mjs`               | —                | 把 `out/*.md` 和 `text-*.md` 拼成数据报告，不连数据库                   | `docs/audit/Arena_audit_data_v1.md`                                      |

`out/52-sitemap-shards.txt` 是手工跑的一条 `curl` 循环的输出（逐个读取线上 sitemap 分片，数里面的 /hot、/groups、/post/、/trader/ 链接），没有做成脚本。

`text-*.md` 是报告里的说明文字，人工写的，不是脚本输出。

## 口径

- 成功抓取 = `arena.leaderboard_snapshots` 里非派生、`count_check_passed = true` 的快照。
- 失败 = 未过数量校验的快照 + 终态为 `processing_failed` 的抓取尝试。
- 公开榜单展示的交易员 = 视图 `public.public_ranked_leaderboard` 的行。
- 日期按 UTC 切分。

## 阶段 3：查原因（issue #1590）

同样只读，同样用 `_db.mjs` 的只读连接。交付物是 `docs/audit/Arena_audit_diagnosis_v1.md`。

| 脚本                          | 做什么                                                                                                            | 输出                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `70-diag-samples.mjs`         | 三类可疑行每来源抽 5 人，取公开榜单行、最近一次抓取行和交易所原始返回、主页指标；另算双零行在榜单里的位置         | `out/70-diag-samples.{json,md}`          |
| `71-diag-bitget-entries.mjs`  | bitget_futures 抽样行和抽查名单 #5、#6 在 7/30/90 天三次抓取里的原始字段（要先跑 70）                             | `out/71-diag-bitget-entries.json`        |
| `72-score-missing-inputs.mjs` | 有无回撤、Sharpe、胜率、笔数的人的分数分布和前 100/500/1000 占比；评分标记计数；90D 各来源缺项                    | `out/72-score-missing-inputs.{json,md}`  |
| `73-failures-1216.mjs`        | 某一天抓取尝试的终态、按小时、按来源分布（默认 2026-12-16，可用 `AUDIT_DAY` 改）                                  | `out/73-failures-1216.{json,md}`         |
| `74-1216-logs.sh`             | 本机登录会话记录、PM2 守护进程启动时间、抓取日志里 Chromium 启动失败的条数（只在跑抓取 worker 的那台 Mac 上有效） | `out/74-1216-logs.txt`                   |
| `75-backup-evidence.mjs`      | 数据库的 WAL 归档设置和归档统计                                                                                   | `out/75-backup-evidence.json`            |
| `76-migration-ledger.mjs`     | 两个迁移在生产台账里的记录，以及它们删除的表、列、函数是否已不存在                                                | `out/76-migration-ledger.json`           |
| `77-diag-full-match.mjs`      | 90D 全部可疑行与最近一次抓取值逐行比对                                                                            | `out/77-diag-full-match.{json,md}`       |
| `78-diag-zero-raw.mjs`        | 90D 全部双零行在原始返回里的 ROI、PnL 字段和活动指标                                                              | `out/78-diag-zero-raw.{json,md}`         |
| `79-diag-pnl-window.mjs`      | 同一个人 7/30/90 天三个窗口的 PnL 是否完全相同                                                                    | `out/79-diag-pnl-window.{json,md}`       |
| `91-build-diagnosis.mjs`      | 不连数据库。把 `text-diagnosis.md` 模板里的占位符换成上面输出生成的表，写出诊断报告                               | `docs/audit/Arena_audit_diagnosis_v1.md` |

重跑：

```bash
AUDIT_EXTRA='[{"n":5,"source":"bitget_futures","id":"bdb048738bba3b52ac97"},{"n":6,"source":"bitget_futures","id":"b0b24f7188b7395fad90"}]' \
  node scripts/audit/70-diag-samples.mjs
for n in 71-diag-bitget-entries 72-score-missing-inputs 73-failures-1216 75-backup-evidence \
         76-migration-ledger 77-diag-full-match 78-diag-zero-raw 79-diag-pnl-window; do
  node scripts/audit/$n.mjs
done
bash scripts/audit/74-1216-logs.sh > scripts/audit/out/74-1216-logs.txt
node scripts/audit/91-build-diagnosis.mjs
```

榜单每 2 小时更新，抽样名单按固定种子从当时的可疑行里取，所以重跑后名单和计数会变。报告正文 `text-diagnosis.md` 里引用的具体数字是 2026-12-18 00:25–00:35 UTC 那一次的，重跑后要对照新表核对。

本轮没有做成脚本的取证：`/api/health` 的一次 GET（线上版本）、`gh workflow list --all`、`crontab -l`、`launchctl list`、评分 worker 的 `.env` 和日志里的一行、`git` 提交比较。命令和输出写在报告对应的小节里。

## 数据规格差距分析（issue #1619）

同样只读。交付物是 `docs/audit/Arena_data_gap_analysis_v1.md`，四份逐来源和数据库对照的附录在 `docs/audit/gap/`。

| 脚本                        | 做什么                                                                                                              | 输出                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `80-subscriptions.mjs`      | 阶段 4A：两条订阅记录的状态（ID 只取前 8 位）                                                                       | `out/80-subscriptions.json`                |
| `81-gap-measure.mjs`        | 来源登记；各来源各窗口最近一次通过核对的抓取人数和翻页情况；主页指标各字段的非空人数；明细表规模；近 7 天抓取尝试数 | `out/81-gap-measure.{json,md}`             |
| `82-gap-bitget-decline.mjs` | 一个来源近 30 天每天的榜单人数和页数（默认 bitget_futures，可用 `AUDIT_SLUG` 改）                                   | `out/82-gap-decline-<来源>.{json,md}`      |
| `83-gap-tables.mjs`         | 不连数据库。从 81 的输出生成人数对账表和抓取量估算表。规格的预计人数和每人请求数的假设写在脚本顶部                  | `out/83-gap-tables.{json,md}`              |
| `93-build-gap-analysis.mjs` | 不连数据库。把 `text-gap-analysis.md` 和 83 的表汇编成报告                                                          | `docs/audit/Arena_data_gap_analysis_v1.md` |

重跑：`node scripts/audit/81-gap-measure.mjs && node scripts/audit/82-gap-bitget-decline.mjs && node scripts/audit/83-gap-tables.mjs && node scripts/audit/93-build-gap-analysis.mjs`。81 里统计原始对象数量的那一步在 25 秒内跑不完，会记为失败并继续，报告没有用到它。
