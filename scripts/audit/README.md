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
