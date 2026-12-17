## 2.3 认领前后对不上的问题

**结论先行：现在没有可比的样本。已认领交易员 0 人，第一方（账户自有）数据 0 行，所以第 2、3、4 步的差异统计无法计算，下面不下结论。** 数字见本节末尾的计数表（`scripts/audit/30-claims.mjs`）。

### 第 1 步：两套数据在哪、页面用哪套

|            | 认领前（公开榜单抓取）                                                                                                                                                                            | 认领后（交易员自己的 API key / 钱包）                                                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 原始存储   | `arena.leaderboard_entries` 的 `headline_roi / headline_pnl / headline_win_rate`（`supabase/migrations/20260610223901_arena_leaderboard_and_stats.sql:41-53`）；资料页指标在 `arena.trader_stats` | 设计上写 `arena.trader_stats`（`extras->>'provenance'='first_party'`）和 `arena.first_party_snapshots`（`supabase/migrations/20260709201407_first_party_claimed_foundation.sql:12-21`） |
| 展示用的表 | `public.leaderboard_ranks` → 视图 `public.public_ranked_leaderboard` 的 `roi / pnl / win_rate`                                                                                                    | 无。发布读取器里没有第一方分支                                                                                                                                                          |
| 写入任务   | ingest worker 的榜单抓取 + 评分发布                                                                                                                                                               | `worker/src/ingest/processors/first-party-sync.ts`，但没有任何调度器或入队调用方（`lib/ingest/first-party/enqueue.ts:42` 的 `enqueueFirstPartySync` 全仓无调用）                        |
| 线上行数   | 90D 展示 16,284 行（见 2.2）                                                                                                                                                                      | 0 行                                                                                                                                                                                    |

页面展示用的是哪一套：**只用公开榜单那一套。**

- 榜单读 `public_ranked_leaderboard`（`app/api/traders/route.ts:600`）；详情页首屏读 RPC `arena_first_screen`（`lib/data/serving/first-screen.ts:239`）。
- 发布评分自 `supabase/migrations/20261116204006_publication_score_rows_board_headline_only.sql` 起只取榜单头部数字，不再走第一方分支。
- "已验证数据"徽章被写死为空集：`lib/data/verified-traders.ts:27-32` 的 `getVerifiedTraderKeys` 恒返回 `new Set()`。

所以"两套数据对不上、不知道信哪个"这个问题，在当前线上不会发生在页面上：页面只有一套。它是一个尚未接通的设计，不是一个正在出错的功能。

### 为什么第一方数据是 0

1. CEX API key 认领没有上线：`lib/constants/trader-claim-platforms.ts:15` 是 `CEX_API_KEY_CLAIM_PLATFORMS = []`。同文件 9-14 行写明原因：用 API key 拿到的是交易所账户 UID，而公开榜单用的是另一套身份（Binance leadPortfolioId、Bybit leaderMark、OKX uniqueCode、Bitget traderUid），两者没有可用的对应关系。
2. 能认领的只有钱包源 `hyperliquid` 和 `gmx`（`lib/constants/wallet-platforms.ts:2`），走钱包签名加人工审核。其中 hyperliquid 当前不在公开榜单里（见 2.1，来源状态 inactive，最近一次成功抓取在 11-30）。
3. 第一方同步任务要求认领记录是 `verification_method='api_key'`（`worker/src/ingest/processors/first-party-sync.ts:222-224`），而唯一的提交 RPC 把方式写死为 `'signature'`（`supabase/migrations/20260803213000_trader_claim_v2_rpcs.sql:279`）。这个条件永远不满足。
4. 用户在设置页绑定交易所 API key（`/exchange/auth`，仅 binance/bybit/bitget）是私有绑定，同步结果实时算完直接返回，不落库（`app/api/exchange/sync/route.ts:149-151`），不进入公开数据。线上 `user_exchange_connections` 也是 0 行。

### 第 2–4 步：差异统计

**未验证，无样本。** 已认领 0 人，无法逐人比较，也无法按平台汇总或归类原因。按第 5 条要求，这里只写人数，不硬下结论。

要让这一步能做，前提是至少有一批交易员同时有两套数据。对比用的只读 SQL 已经可以写出来（关联键：`trader_claims.source + trader_id` → `arena.sources.slug` 或 `meta->>'legacy_platform'` → `arena.traders.exchange_trader_id`；窗口用 `leaderboard_ranks.season_id` 对 `trader_stats.timeframe`），有样本后可以直接加到 `scripts/audit/`。

### 两套数据设计上的口径差异（接通之后会遇到的，来自代码）

|          | 公开榜单                                                                                                                                                                         | 第一方（设计）                                                                                        |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 时间窗口 | 交易所自己定义。例：GMX 按 UTC 自然日对齐（`lib/ingest/adapters/gmx/index.ts:121-123`）；Hyperliquid 的 90D 实际是 allTime（`lib/ingest/adapters/hyperliquid/parsers.ts:44-46`） | 从当前时刻往回滚动 N×24 小时（`lib/ingest/first-party/engine.ts:92`）                                 |
| ROI 分母 | 交易所自己定义，各家不同（列 `leaderboard_ranks.roi_basis`）。例：GMX 是 `realizedPnl / maxCapital`（`lib/ingest/adapters/gmx/parsers.ts:150-163`）                              | 窗口内最早一张快照的权益；快照不够时用 `当前权益 − 窗口盈亏 − 净转入` 反推（`engine.ts:100-116`）     |
| 存储     | 每次发布一行                                                                                                                                                                     | 与榜单资料行共用 `arena.trader_stats` 的主键 `(trader_id, timeframe)`，两者不能并存，后写的覆盖先写的 |

也就是说，即使抓取完全没出错，两套数字也会因为窗口定义和 ROI 分母不同而不相等。这一条属于"计算口径不同"和"时间窗口不一致"两类，是设计层面确定存在的，不需要样本就能确认。

### 顺带发现的问题（只记录）

- **钱包认领通过后，该交易员的资料数据会停止更新。** 审核通过会把 `arena.traders.meta.claimed` 置为 true；之后资料抓取用 `excludeClaimed: true` 跳过已认领交易员（`worker/src/ingest/processors/tier-b-profiles.ts:729-733`），理由是"第一方同步是权威来源"。但钱包认领没有第一方同步，所以回撤、曲线、持仓这些资料页数据会冻结，只有榜单头部的 ROI/PnL/胜率继续更新。线上目前 0 人认领，尚未触发。状态：坏了（代码确定），线上未发生。
- **CEX 交易员详情页有一条通往死路的认领入口。** "Tracked" 徽章对所有未验证交易员都链接到 `/claim?...&step=verify`（`app/components/trader/DataProvenanceBadge.tsx:112-117`），CEX 交易员点进去看到的是"该数据源暂不支持认领"（`app/(app)/claim/page.tsx:276-294`）。
- 钱包签名只支持浏览器注入钱包（`app/(app)/claim/components/DexVerifyForm.tsx:85-110`），手机上没有注入钱包时无法完成签名。
