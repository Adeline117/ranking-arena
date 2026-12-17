# 架构决策记录（ADR）

> 把散在 CLAUDE.md 的"铁律/血泪教训"抽成可检索的决策记录，降低巴士系数——
> 每条决策的**为什么**不再只存在于一人脑中。每条 = 背景（什么事故/需求催生）/
> 决策 / 后果。新决策追加到末尾，不改历史条目（改则新增一条 supersede）。
> 2026-07-02 首版（Phase 2 知识文档化）。
>
> **本文是全项目 ADR 的唯一权威位置**（2026-07-03 合并了原根目录 `DECISIONS.md`）。
> 分两组：
> **Part A — 工程纪律 ADR（ADR-001..012，铁律抽取，Phase 2 2026-07，本文原生，中文）**；
> **Part B — 基础技术选型 ADR（ADR-013..022，2024 立项，源自旧根目录 `DECISIONS.md`，英文，Context→Decision→Consequences）**。
> 交叉引用注意：`docs/ARCHITECTURE.md` 指向的 "ADR-004/ADR-011" 均指 Part A 编号。

---

## Part A — 工程纪律 ADR（铁律抽取）

---

## ADR-001：计数器用原子 RPC，不用触发器

- **背景**：trigger-based `SET count = count + 1` 在并发下丢更新（社交计数长期偏差）。
- **决策**：计数一律用原子 RPC（`increment_*_count`/`decrement_*_count`，迁移 00021），
  在 API handler 显式调用。禁触发器改计数。
- **后果**：计数并发安全；代价是每处改计数要记得调 RPC（pre-push 无法完全强制，靠 review）。

## ADR-002：一人一资源加唯一约束，23505 优雅处理

- **背景**：check-then-act 竞态导致重复 default bookmark folder 等。
- **决策**：one-per-user 资源加 UNIQUE / 部分唯一索引；捕获 `23505` 后**重查**而非报错。
  check-then-act 用 `pg_advisory_xact_lock` 或 `SELECT ... FOR UPDATE` 防 TOCTOU。
- **后果**：并发下无重复；错误路径要写 re-query 分支。

## ADR-003：乐观更新用 delta 回滚，不用快照捕获

- **背景**：快照捕获在父组件 fetch 中途 re-render 时变陈旧，回滚回错误值。
- **决策**：所有乐观更新用 delta 反向（`likeDelta = wasLiked ? -1 : 1`），出错时反向 delta，
  不捕获 `prevPost` 快照。
- **后果**：re-render 期间回滚正确；心智模型是"记住变化量"而非"记住旧值"。

## ADR-004：schema 变更走单一通道（防迁移漂移）

- **背景（根源教训 2026-06）**：多会话各自手工 SQL-editor/MCP 用**任意名**应用迁移，
  字母后缀（`20260319h_*`）无法进 ledger → 仓库↔ledger 失配、~200 迁移漂移 →
  发帖/点赞/订阅/支付**长期静默 500**。根因是 AI 生成速度远超验证速度。
- **决策**：(1) 写任何 `.from('x')`/`.rpc('y')`/`select('col')` 前先确认生产存在
  （MCP 或 REST `?select=col&limit=0`，42703=列不存在），绝不凭训练先验假设 schema；
  (2) 迁移只经 `scripts/new-migration.sh`（纯时间戳）创建、单一会话应用、`qa:schema` 核对；
  (3) 禁 `as any` 绕过生成类型；(4) catch/safeQuery 的 DB 错误必须 log 不许静默吞。
- **后果**：漂移可检测（qa:schema CI 门禁 + 每日金丝雀）。2026-07-02 已对账
  （ledger 补记 317，push no-op，`docs/MIGRATION_DRIFT_AUDIT_2026-07-02.md`）。

## ADR-005：多会话编排纪律（共享工作树的并发安全）

- **背景**：最多 7 个 claude 会话 + cron + worker 共用一个仓库目录。血泪：
  共享工作树改 database.types/eslint/tsconfig 当场污染所有会话的 tsc/lint；
  pre-push 塞无界操作拖垮所有会话推送；并发 fork 顶爆 macOS syspolicyd。
- **决策**：schema 单一通道串行化；pre-push 检查必须快/有界(timeout)/fail-open，
  重活交 CI；高风险核心文件先隔离 worktree 验证再落共享树；并发上限 2-4 非 7；
  worker 部署走单一通道（CI 产物流水线，绝不多会话手工 `deploy-ingest-sg.sh` 并发）。
- **后果**：并发协调成本可控；交互会话强烈建议独立 worktree
  （`scripts/new-session-worktree.sh`）。

## ADR-006：CASCADE 删除靠 FK 约束，不手工删子表

- **背景**：手工先删子表后删父表的顺序错误 + 漏删导致孤儿行。
- **决策**：父表 FK 一律 `ON DELETE CASCADE`；绝不在应用层手工删子行再删父行。
- **后果**：删除一致；schema 设计时必须想清 FK 级联。

## ADR-007：模态框/付费墙/通知走强制共享基建

- **背景**：手写 backdrop/scroll-lock/escape、手写 `isPro ? ...` upsell、
  裸 `notifications.insert` 各自出过 a11y/泄露/阻塞 bug。
- **决策**：模态一律 `ModalOverlay`/`useModalA11y`；付费墙一律 `ProGate`/`ProUpsellModal`；
  通知一律 `sendNotification()`（fire-and-forget + 去重 + 错误隔离）。
  裸 `.from('notifications').insert` 被 pre-push 硬拦。
- **后果**：a11y/scroll/去重统一；pre-push grep 是硬门（含多行 perl 绕过检测）。

## ADR-008：Stripe 幂等 + DB 锁做支付安全

- **背景**：HTTP 无状态，客户端禁用按钮不可靠；lifetime spots 超卖风险。
- **决策**：每个创建计费资源的 Stripe 调用必带 `idempotencyKey`（user+resource+分钟窗）；
  稀缺检查用 `pg_advisory_xact_lock`；webhook 签名校验 + `stripe_events` 唯一约束幂等。
- **后果**：24h 内去重、无超卖；每个新支付路径要记得加幂等 key。

## ADR-009：Supabase Realtime 必须 mountedRef 守卫

- **背景**：组件在 async subscribe 期间 unmount 导致 WebSocket 泄露。
- **决策**：所有 realtime 订阅用 `mountedRef` 守卫（connect 置 true / subscribe 回调查 /
  disconnect 置 false）。
- **后果**：无 WS 泄露；每个订阅 hook 要写守卫样板。

## ADR-010：每修即 commit+push + 部署后必验证

- **背景（2026-04-22 事故）**：629 个 commit 无人验证，交易员详情页 500 持续数天。
- **决策**：一问题一 commit 立即 push（`scripts/git-commit-safe.sh`）；每次 push 后
  跑 `scripts/post-deploy-check.sh`（5 核心 URL 非 500）。
- **后果**：小步可回滚；2026-07-02 进一步上 CI 门禁部署 + 自动回滚（见 ADR-011）。

## ADR-011：CI 门禁部署 + ancestry 判定（2026-07-02）

- **背景**：Vercel push-main 即部署、不等 CI，CI 常年全红仍上线；旧回滚 API 端点 404
  从未成功过。
- **决策**：`vercel.json` ignoreCommand 跳过 main 生产 git 构建；CI 四门禁作业绿后
  `deploy-gate.yml` 用 Vercel CLI 部署，内嵌 smoke + 失败自动 promote 回滚（v10 端点）；
  部署判定用 `git merge-base --is-ancestor` 部署"比线上新"的 SHA（防回退 + 防爆发期饥饿）；
  `[deploy-force]` 为逃生口。详见 `docs/RUNBOOK.md` 部署管线。
- **后果**：CI 红则扣留部署；回滚锚点 = Vercel 部署历史（`--meta gateSha`）。

## ADR-012：API 鉴权默认拒绝兜底 + 迁移 ledger 对账（2026-07-02）

- **背景**：无根级 middleware，313+ route 靠自觉调 auth wrapper = fail-open；
  迁移漂移使 `db push` 危险。
- **决策**：`qa:api-auth` CI 门禁强制每 route 有 auth 原语或登记公开白名单；
  迁移 ledger 补记 317 版本使 `db push` no-op（选记账对账而非激进 squash——
  不为减文件数赌未经 shadow-DB 验证的 baseline）。
- **后果**：漏加鉴权被 CI 拦；未来 squash 清理留给有 shadow-DB 的窗口。

---

## Part B — Foundational technology-choice ADRs

> Original formal ADR records (2024 project inception), migrated from the former
> root `DECISIONS.md`. Renumbered ADR-013..022 to avoid collision with Part A;
> format: Context → Decision → Consequences.

---

## ADR-013: Supabase as Primary Database

**Date:** 2024-01
**Status:** Accepted

### Context

Need managed PostgreSQL with auth, realtime, and RLS for a social trading platform.

### Decision

Use Supabase (PostgreSQL + Auth + Realtime + Storage).

### Consequences

- ✅ Built-in auth with social providers
- ✅ Row-level security for multi-tenant data
- ✅ Realtime subscriptions for live updates
- ⚠️ Vendor lock-in for auth layer
- ⚠️ Must manage RLS policies carefully

---

## ADR-014: Composite Key for Trader Identity

**Date:** 2024-01
**Status:** Accepted

### Context

Traders exist on multiple platforms with different IDs.

### Decision

Use `(source, source_trader_id)` as composite unique key in `trader_sources`.

### Consequences

- ✅ Same trader on different platforms tracked separately
- ✅ Easy to query by platform
- ⚠️ Cross-platform trader deduplication requires separate logic

---

## ADR-015: Vercel Cron for Data Pipeline

**Date:** 2024-02
**Status:** Superseded (2026-06 → 2026-11). Data acquisition moved to the off-Vercel
ingest worker (`worker/src/ingest-worker.ts`, BullMQ schedules in
`worker/src/ingest/scheduler.ts`) and scoring to the separate `arena-worker`
process; `vercel.json` has no `crons`, and every Vercel cron route is held by the
V1 source gate (`withCron` → `v1CronExecutionGate`). Kept for history only.

### Context

Need scheduled jobs to fetch and process trader data from 27+ exchanges.

### Decision

Use Vercel Cron (serverless) with batch groups (a-f) for rate limit management.

### Consequences

- ✅ Zero infrastructure management
- ✅ Auto-scaling for burst loads
- ⚠️ 10-second timeout for hobby, 60s for pro
- ⚠️ Must batch large operations

---

## ADR-016: Cloudflare Worker for Geo-Blocked APIs

**Date:** 2024-02
**Status:** Accepted

### Context

Binance/OKX APIs geo-blocked in some regions. Vercel (hnd1) sometimes blocked.

### Decision

Deploy Cloudflare Worker as proxy fallback. Connector auto-switches on failure.

### Consequences

- ✅ Reliable data fetching regardless of region
- ✅ Transparent fallback in connector layer
- ⚠️ Additional latency (~50-100ms)
- ⚠️ Must maintain CF worker code

---

## ADR-017: Arena Score Formula

**Date:** 2024-01
**Status:** Accepted (updated 2026-05)

### Context

Need unified ranking across platforms with different metrics.

### Decision

Use tanh-based scoring with two components:

```
ReturnScore = 60 * tanh(coeff * ROI)^exponent   (0-60 points)
PnlScore    = 40 * tanh(coeff * ln(1 + PnL/base)) (0-40 points)
Arena Score = (ReturnScore + PnlScore) * confidenceMultiplier * trustWeight
```

Coefficients vary by period (7D/30D/90D). See `lib/utils/arena-score.ts`.
Overall composite: `90D * 0.70 + 30D * 0.25 + 7D * 0.05`.

### Consequences

- ✅ tanh compresses extreme outliers (no single trader dominates)
- ✅ Period-specific coefficients account for short-term volatility
- ✅ Confidence multiplier penalizes platforms with incomplete data (e.g. GMX)
- ⚠️ Requires periodic coefficient tuning as trader population changes

---

## ADR-018: Server Components by Default

**Date:** 2024-02
**Status:** Accepted

### Context

Next.js 16 App Router supports RSC. Need to decide default rendering strategy.

### Decision

Server Components default. Use `'use client'` only for interactive components.

### Consequences

- ✅ Smaller client bundle
- ✅ Direct database access in components
- ⚠️ Must be careful with client state
- ⚠️ Hydration errors if not careful

---

## ADR-019: Upstash Redis for Caching

**Date:** 2024-01
**Status:** Accepted

### Context

Need caching layer for frequently accessed data (rankings, market data).

### Decision

Use Upstash Redis (serverless, HTTP-based).

### Consequences

- ✅ Works in Edge runtime
- ✅ Pay-per-request pricing
- ⚠️ Slightly higher latency than TCP Redis
- ⚠️ Must handle cache invalidation carefully

---

## ADR-020: i18n with Simple Object Maps

**Date:** 2024-01
**Status:** Accepted

### Context

Need Chinese (primary) and English support.

### Decision

Simple `lib/i18n.ts` with language object maps. No heavy i18n library.

### Consequences

- ✅ Zero runtime overhead
- ✅ Type-safe translations
- ⚠️ Manual key management
- ⚠️ No pluralization rules (not needed for zh/en)

---

## ADR-021: Stripe for Payments

**Date:** 2024-02
**Status:** Accepted

### Context

Need subscription management for Pro membership.

### Decision

Stripe Checkout + Webhooks for subscription lifecycle.

### Consequences

- ✅ Industry-standard security
- ✅ Handles tax/invoicing
- ⚠️ Processing fees
- ⚠️ Must sync webhook events to DB

---

## ADR-022: VPS for Long-Running Scrapes

**Date:** 2024-03
**Status:** Accepted

### Context

Some exchange scraping requires browser automation (Puppeteer) exceeding serverless limits.

### Decision

Deploy cron scripts to US-based VPS for geo-unblocked, long-running tasks.

### Consequences

- ✅ No timeout limits
- ✅ US IP for geo-blocked APIs
- ⚠️ Manual deployment/monitoring
- ⚠️ Additional infrastructure cost

---

## ADR-023: Production migrations require a proven single-file channel

**Date:** 2026-07-16
**Last verified:** 2026-07-17
**Status:** Accepted; supersedes the `db push` no-op assumption in ADR-004/012

### Context

The 2026-07-02 ledger reconciliation was a point-in-time repair. On 2026-07-17,
`supabase db push --dry-run` reported 252 remote-only and 34 local-only
versions. Production schema contracts are healthy, but that proves the current
runtime shape—not that the historical directory can rebuild a clean database.

### Decision

- Serialize production schema writes and use Supabase MCP `apply_migration` with exactly
  one file, using the file description as the migration name.
- Treat `db push --dry-run` as diagnosis only. Do not run production `db push`,
  `--include-all`, or `migration repair --status reverted` against this drifted
  history.
- Verify the exact ledger name, live object definition/privileges, and
  `npm run qa:schema` after applying. Global `qa:migrations` remains advisory
  while historical renamed entries exist.
- Restore fresh replay in a separate canonical-baseline maintenance wave, with
  clean PG17/shadow validation before adoption. Do not mix it into feature
  delivery or an incident response.
- Roll back schema with a forward compensating migration or a deliberately
  chosen PITR, not ledger surgery.

### Consequences

- ✅ A stale ledger assumption cannot silently replay unrelated DDL.
- ✅ Each production schema change has an exact live-definition and ledger proof.
- ⚠️ Current production health does not close the fresh-rebuild disaster-recovery gap.
- ⚠️ If the MCP channel is unavailable, rollout pauses unless an explicitly
  reviewed break-glass procedure preserves both DDL and ledger evidence.

---

## ADR-024：监控与被监控分离——定时任务按职责划分调度者

**Date:** 2026-11-14
**Status:** Accepted（V1 解除后落地；V1 期间不新增任何排期）

### 背景

2026-11-12 审计的头号根因：数据停更两个月无人知晓，因为监控与被监控共用同一个
V1 开关、同一台主机、同一个告警通道。当前 28 个 `withCron` 路由即使放开 V1 门也
没有任何调度源（vercel.json 无 crons）。

### 决策

- **数据类任务**（采集、打分发布、分区维护、新鲜度哨兵、日报）只在 ingest/arena
  worker 内由 BullMQ 调度，主节点 + SG 备节点（maintenance-standby）。
- **监控类任务**（compute-leaderboard-watchdog、worker-heartbeat-check、meta-monitor；
  data-reconciliation 已于 D-12 #1510 删除）不得与 worker 同主机、同开关：由 **Vercel crons** 调度，
  通过 worker 写入的心跳/进度水位与封存时间判断，不反向触发 worker。
- **最外层死人开关**：`public-freshness-probe.yml`（GitHub Actions）每 30 分钟探公开
  API，并 ping 外部心跳检查服务；它停跑由外部服务告警。三层互不共享开关和主机。
- Vercel 侧监控 cron 告警走 Telegram + GitHub issue 双通道。

### 后果

- ✅ 任一层停摆都能被另一层发现；不再有“开关一关全瞎”。
- ⚠️ 恢复时需在 vercel.json 增加监控类 crons，并由 owner 打开对应 V1 cron 门；
  外部心跳服务的 ping URL 需配置为仓库 secret `FRESHNESS_PROBE_DEADMAN_URL`。

---

## ADR-025：防篡改证据的保留期——凭证永久，明细 13 个月后归档

**Date:** 2026-11-14
**Status:** Accepted（归档与移出主库在运维窗口执行）

### 背景

发布证据链（Tier-A 收据、metric-trust run/observation、发布证据、封存 proof）由
append-only 触发器保护，按设计不可删除；快照保留清理因此只能删“未被证据绑定”的
快照。按 5 小时一轮、约 32 源估算，每个周期每年新增约 5.6 万快照、约 1700 万条
明细与等量 observation，主库会无界增长。禁用触发器做删除已被迁移安全门禁拒绝，
也违背防篡改目的。

### 决策

- **永久保留（体量小）**：封存 proof、发布证据、Tier-A 收据、metric-trust run。
- **主库保留 13 个月**：leaderboard_entries 与 metric_trust_observations 等明细。
- **13 个月以上**：按月分区整体导出到**加密**冷存储（R2，私有桶，见 R2 公开桶事故教训），
  校验行数与摘要后，由 owner 在运维窗口执行分区 DETACH（迁移门禁对 DETACH/DROP
  要求人工评审，属有意设计）。归档摘要写回主库，保证证据链可追溯到冷存储对象。
- 不引入任何关闭 append-only 触发器的清理路径。

### 后果

- ✅ 证据链完整可审计，主库体量有上界（约 13 个月明细）。
- ⚠️ 需要实现月度归档导出工具与校验，并在运维窗口执行；超过 13 个月的明细查询需走冷存储。

### Amendment 2026-11-14: owner-opened launch window, ordered psql channel

**Decided by:** owner (explicit instruction on 2026-11-14 to execute the launch
and choose the long-term-optimal channel; option "A" confirmed on 2026-11-15).

**Why:** the launch backlog is 92 predeploy files (2.9 MB, ~79k lines) plus
five single-file-slot migrations and three postdeploy files of up to 98 KB
each. Supabase MCP `apply_migration` takes the SQL as a typed parameter, so
that volume cannot be submitted byte-exactly. The single-file rule protected
against replaying unrelated DDL from a drifted ledger; the ordered runner
gives the same protection mechanically.

**What is approved, and only this:**

- `apply-launch-migrations.sh apply-predeploy-one <file>` and
  `apply-single-file <file>`, one file per invocation, by one operator, with
  `ARENA_LAUNCH_WINDOW_CONFIRM` set to the attestation constant in the script.
- Each invocation: body bytes from the verified `origin/main` Git object; the
  target must be the first missing manifest entry and every earlier entry
  exact in the ledger (version, name, body SHA-256); production endpoint,
  `sslmode=verify-full` and session-mode checks; a session advisory lock plus
  a ledger table lock so two operators cannot interleave; one transaction that
  also records the ledger row.
- The bulk commands (`apply-predeploy`, `apply-postdeploy`, recovery) remain
  disabled. `db push`, the SQL editor and ledger repair remain forbidden.

**Evidence before the first write:** whole-database rehearsal on 2026-11-14/15
against a read-only production dump (full schema, small-table data, real roles
and ledger) on a scratch PG17, using the SQL these two commands emit: 100/100
steps passed (92 predeploy, 5 single-file slots, 3 postdeploy). The rehearsal
first found four manifest defects that would have stopped the production run;
they were fixed in #475. Critical-tier backup and restore drill:
`docs/BACKUP_CRITICAL_TIER.md`.

**Rollback:** forward compensating migration, or restore of the critical tier
from the backup taken immediately before the first write. Market data is
re-derived by the pipeline.

**Closing the window:** change `LAUNCH_WINDOW_ATTESTATION` (or remove the two
commands) once the launch migrations are exact in the ledger.

---

## ADR-026：公开榜单 PnL 只用核验过的结算币种标注

**Date:** 2026-12-01
**Status:** Accepted（owner 2026-12-01 在 #802 选定；迁移 20261130224628 仅生成，待上线负责人排期）

### 背景

`public_ranked_leaderboard.pnl` 是来源原生数值，各来源结算币种不同（USDT、USDC、USDx、USD）。
视图过去没有单位列：详情页首屏把 PnL 置空，首页一律加「$」。`arena.sources.currency` 是注册表声明，
不是来源自己给出的证据；适配器注释里写的单位也不是证据。

### 决策

- `leaderboard_ranks.pnl_currency`（可空 text）由评分 worker 在写 pnl 的同一行写入，公开视图末列暴露。
- 只有三方一致才写（`lib/rankings/publication/pnl-settlement-currency.ts`）：
  1. 来源自证：PnL 所在的榜单行里有币种字段（夹具逐行核对），或榜单请求按币种取（适配器端点模板）；
  2. `lib/metric-trust.ts` 评审合约里该来源所有 PnL 字段声明同一个币种；
  3. 该行发布证据里的 `arena.sources.currency` 等于它。
     一个公开 source 对应多个 registry slug 时须全部核验且一致。其余一律 NULL。
  - **规则 1b**（owner 2026-12-01 追加）：来源自证缺失时，可以用该交易所官方域名下的产品文档
    或帮助中心页面代替，但页面必须明确写出该榜单或产品用哪种币种结算盈亏。证据存成夹具
    （URL、UTC 抓取时间、不超过 2 句的原文摘录），单测会重读夹具，并核对域名和引用里的币种。
    第三方站点、博客、注释、UI 符号（如 bitget 的「$」）都不算。规则 2、3 照样必须满足。
- 网站只按 `pnl_currency` 标注（「+82.2K USDT」）；NULL 显示「—」+ `pnlCurrencyUnverified`，
  不再用「$」或注册表/原始 board 的币种补位。
- 首批核验：kucoin_futures、mexc_futures、okx_futures、okx_spot（USDT）、bitfinex（USD）；2026-12-01 按规则 1b 加入 binance_futures（USDT）。
  新增来源须带上同类证据并改评审表，测试会重读证据文件。
- 2026-12-01 补证（owner 授权的只读取证）：对其余来源各向适配器实际使用的公开榜单接口发 1 次
  未登录请求，结果写在各适配器 `__tests__/fixtures/board-pnl-currency-probe-20261201.json`。
  **没有一个来源的 PnL 行带币种，请求也不按币种取。按规则 1 核验的仍是上面 5 个。**
  - 无单位（binance_futures 后来按规则 1b 用文档核验）：binance_futures/spot、bybit_mt5、gate_futures/cfd、htx_futures/spot、blofin_futures/spot、
    btcc、bitunix、lbank、toobit、xt、hyperliquid、okx_web3_solana、binance_web3_bsc。
  - bitget_futures/spot/cfd：PnL 项只有 `quoteCoinSymbol: "$"`，是显示符号，不是结算币种代码，
    且与合约声明的 USDT 对不上。
  - phemex：`"USD"` 只出现在跟单者 PnL、分润等对象上，交易员 `pnl90d` 没有单位；跟单门槛同时列
    USDT 和 USDC，合约的 USDT 也有疑问。
  - 链上来源：gtrade 是多抵押品（USDC、WETH、GNS 等），`total_pnl` 与 `total_pnl_usd` 数值不同，
    说明后者是折算后的 USD；GMX v2 的金额是 1e30 定点的 USD。两者合约都写 USDC，应为 USD。
    Hyperliquid 永续以 USDC 作保证金，但榜单行没有单位字段。合约币种已登记在生产
    metric-trust 合约表里，发布会核对代码与表一致，所以**不能只改代码**；要更正须另做迁移，
    在那之前保持「—」。
  - 无法取证：bybit_copytrade（直连 403，浏览器打开报 HTTP2 协议错误；合约本身也没有 PnL 字段）、
    bitmart（直连和公开页面都是 403）、coinex（接口 200 但返回 0 行）。

- 2026-12-01 规则 1b 文档取证。只读打开官方页面，每个来源不超过 3 次请求，不登录、不走代理：

  | 来源                               | 官方文档                                                                                         | 原文摘录                                                                                     | 币种 | 三方一致                             |
  | ---------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ---- | ------------------------------------ |
  | binance_futures                    | binance.com/en/support/faq/detail/30f1e3a2835345e0b8ffc87f261a8256（Binance Copy Trading Rules） | "Futures copy trading only supports USDT contracts, so all fees will be calculated in USDT." | USDT | 是（合约 USDT，种子 USDT）→ **核验** |
  | binance_spot                       | 现货带单的 Rules 和 Performance Indicators 两页                                                  | 只有举例金额是 USDT，没有写结算币种                                                          | —    | 否                                   |
  | gate_futures（gateio）             | gate.com/help 的 Lead Trader FAQ、Copiers Guide、Special Notes 三页                              | 只有举例金额是 USDT                                                                          | —    | 否                                   |
  | blofin_futures/spot                | blofin.com/en/support/FAQ/Copy-Trading/12362092015887                                            | 本机 IP 所在地区被限制访问（403），不绕过                                                    | —    | 无法取证                             |
  | bitget_futures                     | bitget.com/support/articles/12560603777069（Elite Trader FAQs）                                  | 只有门槛金额 USDT，没有写结算币种                                                            | —    | 否                                   |
  | bitget_spot、bitget_cfd            | 未取                                                                                             | 合约里没有 PnL 字段，规则 2 不满足                                                           | —    | 否                                   |
  | htx_futures/spot                   | htx.com/en-us/support/85017358290426                                                             | 只有可见门槛 10 USDT                                                                         | —    | 否                                   |
  | lbank                              | lbank.com/support/articles/33934101803289                                                        | 只有举例交易对 BTC/USDT                                                                      | —    | 否                                   |
  | coinex                             | coinex.com/help/sections/articles/35135304392473                                                 | 404                                                                                          | —    | 无法取证                             |
  | btcc、bitunix、toobit、xt、bitmart | 未找到官方域名下的相关页面（xt 的帮助中心托管在 zendesk 子域名，不算官方域名）                   | —                                                                                            | —    | 否                                   |
  | phemex                             | 未取                                                                                             | 跟单门槛同时列出 USDT 和 USDC，与合约 USDT 冲突                                              | —    | 否                                   |
  | bybit_mt5、gate_cfd                | 未取                                                                                             | USDx 不是单一币种，文档不能证明                                                              | —    | 否                                   |
  | gmx、gtrade                        | 未取                                                                                             | 合约 USDC 与实际 USD 不符，需要另做迁移更正                                                  | —    | 否                                   |

  因此核验集合从 5 个增加到 6 个（新增 binance_futures）。

### 后果

- ✅ 公开 PnL 的单位与数值同行、同一次发布写入，可审计；未核验来源不会被错标。
- ⚠️ 首批之外的来源（含 binance、bybit 等核心来源）PnL 显示「—」，直到其夹具/端点能证明单位。
- ⚠️ 迁移、worker、网站有先后依赖（列按名读写），顺序见 #802 PR。

---

## Pending Decisions

### Should we add WebSocket for real-time rankings?

**Context:** Users want live updates without refresh.
**Options:**

1. Supabase Realtime subscriptions
2. Custom WebSocket server
3. Polling with SWR/React Query

**Status:** Under consideration

---

## Decision Template

```markdown
## ADR-XXX: [Title]

**Date:** YYYY-MM
**Status:** Proposed | Accepted | Deprecated | Superseded

### Context

[Why is this decision needed?]

### Decision

[What was decided?]

### Consequences

- ✅ Positive outcome
- ⚠️ Trade-off or risk
```

---

> 相关：铁律摘要见 `CLAUDE.md`；事故复盘见 `docs/postmortems/`；
> 发布流程见 `docs/RELEASE.md`；架构数据流见 `docs/ARCHITECTURE.md`。
