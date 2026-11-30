# Arena 数据源盘点：应然 vs 实然（2026-11-30 18:30–18:50 UTC 只读取证）

取证范围：生产库只读查询约 25 次（`arena.sources`、`leaderboard_snapshots`、`leaderboard_acquisition_attempt_states`、`leaderboard_publication_source_isolations`、`public.public_ranked_leaderboard` 分组、`leaderboard_capture_contracts`、`profile_capture_contracts`、`freshness_expected_sources_internal` 定义与结果、迁移账本），代码对照 `~/arena-worktrees/main-check`（origin/main 957d46f33），规格对照桌面 `交易所细节.docx`（textutil 可读）与 `ARENA_DATA_SPEC.md` v1.2 §1/§4/§7/§8。没有任何写操作。

## 关键机制（判断依据）

- **公开期望集** `arena.freshness_expected_sources_internal(false)` 必须同时满足：`status='active'`、`serving_mode='serving'`、有 @3/@4 attempt-bound 采集契约、该 season 没有隔离行、不是 bitget_bots（代码硬隔离）、legacy_platform 不是字符串 "null"。当前有 20 个源在集合内。
- **Tier-A 采集**（`worker/src/ingest/processors/tier-a-leaderboard.ts:1000-1035`）只调度 `status='active'` 的源。如果适配器没有 `captureLeaderboard`，或者源没有精确注册的契约，任务会**在建立会话前直接抛错**。结果是这类源名义上在采集，实际上什么都没抓到。xt_spot 已经按这个原因改成 inactive+shadow（迁移 20261127094031），这是现成的先例。
- **机器人处理**：mixed 源里 `trader_kind='bot'` 的行**不会被剔除**，而是在 `lib/rankings/publication/arena-score-row-mapper.ts:56` 映射成 `trader_type='bot'` 标签，然后和真人一起上榜。这与规格 §1.3 一致（“Bot vs human 是每个榜单上的筛选项”）。只有 bitget_bots 两个源被硬隔离（`bitget-bot-cumulative-rank-quarantine@1`）。

## 总表

缩写：契约＝`leaderboard_capture_contract_registered`；采集实现＝适配器有 captureLeaderboard；最近通过＝最近一次 count_check_passed 的快照（d 表示派生）；尝试 7d＝7 天内 attempt 数与结论；公开＝public_ranked_leaderboard 当前行数（每源每榜上限 1000）。

| #   | slug                | 状态 / 模式 / 范围                            | 原生+派生 TF | 别名         | 契约             | 采集实现           | 详情契约 | 最近通过快照                        | 尝试 7d                          | 公开（7D/30D/90D） | 隔离                                       | 规格                                              | 分类                         |
| --- | ------------------- | --------------------------------------------- | ------------ | ------------ | ---------------- | ------------------ | -------- | ----------------------------------- | -------------------------------- | ------------------ | ------------------------------------------ | ------------------------------------------------- | ---------------------------- |
| 1   | bitget_futures      | active/serving/human                          | 7,30,90      | –            | **否**           | 有（无完整性证明） | 否       | 08-16                               | 0（建会话前抛错）                | –                  | –                                          | 需要，约 1,860/TF                                 | **5**                        |
| 2   | bitget_spot         | active/serving/human                          | 7,30,90      | –            | 是               | 有                 | 否       | 11-30 16:24（5,414）                | 185，多数成功                    | 1000/999/999       | –                                          | 约 5,550                                          | 1                            |
| 3   | bitget_cfd          | active/serving/human                          | 7,30,90      | –            | 是               | 有                 | 是       | 11-30 17:30（208–227）              | 223                              | 203/222/226        | –                                          | 约 210                                            | 1                            |
| 4   | bitget_bots_futures | active/serving/bot                            | 30           | –            | 是(@4)           | 有                 | 否       | 08-16                               | 105 次**全部 validation_failed** | –（代码隔离）      | –                                          | 需要，带机器人标记                                | **5**                        |
| 5   | bitget_bots_spot    | active/serving/bot                            | 30           | –            | 是(@4)           | 有                 | 否       | 08-16（今日 132/184 未过人数检查）  | 105，偶有成功                    | –（代码隔离）      | –                                          | 需要                                              | **5**                        |
| 6   | bybit_mt5           | active/serving/human                          | 7,30,90      | –            | 是               | 有                 | 否       | 11-30 14:36（32,778）               | 118，结论均为 population_unknown | 999/1000/1000      | –                                          | 约 29,424                                         | 1                            |
| 7   | mexc_futures        | active/serving/**mixed**                      | 7 + d30,90   | mexc         | 是（今日刚生效） | 有                 | **否**   | 7D 08-16（9,936）                   | **0，从未尝试**                  | –                  | 三档 awaiting_first_capture（11-30 18:16） | 约 23,640；7D 原生，30/90 派生                    | 2                            |
| 8   | binance_futures     | active/serving/human                          | 7,30,90      | –            | 是               | 有                 | 是       | 11-30 14:22（13.4k）                | 152                              | 994/999/1000       | –                                          | 约 9,640（美国 IP 被封）                          | 1                            |
| 9   | binance_spot        | active/serving/human                          | 7,30,90      | –            | 是               | 有                 | 是       | 11-30 17:06（2,451）                | 134，已验证                      | 1000/1000/1000     | –                                          | 约 2,520                                          | 1                            |
| 10  | bybit_copytrade     | active/serving/**mixed**                      | 7,30,90      | bybit        | 是               | 有                 | 是       | 11-30 17:21（6,863）                | 121，已验证                      | 1000×3             | –                                          | 约 8,800（实测低 22%）                            | 1                            |
| 11  | hyperliquid         | **inactive**/serving/human                    | 7,30 + d90   | –            | 是（今日）       | 有                 | 否       | 30D 11-30 17:00（47,106）           | 19，含 raw_persistence_failed    | –                  | –                                          | 约 382,000，最大源                                | **4**                        |
| 12  | coinex_futures      | inactive/shadow/human                         | 7,30,90      | coinex       | 是               | 有                 | 否       | 06-25                               | 0                                | –                  | –                                          | 约 192                                            | 4                            |
| 13  | htx_futures         | active/serving/human                          | 90           | –            | 是               | 有                 | 否       | 11-30 18:20（534）                  | 43，已验证                       | –/–/536            | –                                          | 约 60（仅 90D）                                   | 1                            |
| 14  | htx_spot            | active/serving/human                          | 90           | –            | 是               | 有                 | 否       | 11-30 18:21（1,228）                | 39，已验证                       | –/–/1000           | –                                          | 约 24（仅 90D）                                   | 1                            |
| 15  | gate_futures        | active/serving/human                          | 7,30,90      | **gateio**   | 是               | 有                 | 否       | 7D 06:16，30/90D 18:28              | 212，含 upstream_http_error      | **–**/603/508      | 7D latest_attempt_failed                   | 约 170                                            | 1（7D 被隔离）               |
| 16  | gate_cfd            | active/serving/human                          | 7,30,90      | –            | 是               | 有                 | 否       | 11-30 17:39（470）                  | 140                              | 470×3              | –                                          | 约 2,580（实测低很多）                            | 1                            |
| 17  | bingx_futures       | active/**shadow**/human                       | 7,30,90      | bingx        | **否**           | **无**             | 否       | 08-16（71）                         | 0（建会话前抛错）                | –                  | –                                          | 约 2,076                                          | **5**                        |
| 18  | bingx_spot          | blocked_pending_vps/shadow                    | 7,30,90      | –            | 否               | 无                 | 否       | 从未                                | 0                                | –                  | –                                          | 约 72                                             | 4                            |
| 19  | xt_futures          | active/serving/human                          | 7,30,90      | xt           | 是               | 有                 | 否       | 11-30 18:23（1,973）                | 106，已验证                      | 1000/999/999       | –                                          | 约 1,880                                          | 1                            |
| 20  | xt_spot             | inactive/shadow                               | 7,30,90      | –            | 否               | 拒绝（全零占位行） | 否       | 08-16                               | 0                                | –                  | –                                          | 约 30                                             | 4                            |
| 21  | blofin_futures      | active/serving/**mixed**                      | 7,30,90      | blofin       | 是               | 有                 | 是       | 11-30 17:33（334）                  | 203                              | 334×3              | –                                          | 约 1,656（实测低 80%）                            | 1                            |
| 22  | blofin_spot         | active/serving/human                          | 7,30,90      | –            | 是               | 有                 | 是       | 11-30 17:32                         | 105，已验证                      | 132/151/157        | –                                          | 约 84                                             | 1                            |
| 23  | btcc_futures        | active/serving/human                          | 30 + d7,90   | btcc         | 是               | 有                 | 是       | 30D 17:37（1,901）；派生 7/90 11-29 | 38                               | –/1000/–           | 7D、90D untrusted                          | 约 1,824；30D 原生，7/90 派生                     | 1（派生档被隔离）            |
| 24  | bitunix_futures     | active/serving/human                          | 7,30,90      | bitunix      | 是               | 有                 | 否       | 11-30 16:14（4,855）                | 126                              | 998/999/1000       | –                                          | 约 4,005                                          | 1                            |
| 25  | kucoin_futures      | active/serving/**mixed**                      | 30           | kucoin       | 是               | 有                 | 否       | 11:07（204）；之后 93→58 均未过检   | 46，最近一次“已验证 58”          | –                  | 30D latest_attempt_failed                  | 约 120                                            | 2                            |
| 26  | phemex_futures      | active/serving/**mixed**                      | 30,90        | phemex       | 是（今日）       | 有                 | 否       | 08-16（312）；今日 224 未过检       | 6，结论 pagination_unknown       | –                  | 30/90D awaiting_first_capture              | 约 240                                            | 2                            |
| 27  | lbank_futures       | active/serving/human                          | 7,30         | lbank        | 是               | 有                 | 否       | 11-30 18:21（219）                  | 71                               | 217/214/–          | –                                          | 约 140（仅 7/30）                                 | 1                            |
| 28  | bitmart_futures     | active/serving/mixed，fetch_region=**vps_sg** | 7,30 + d90   | –            | **否**           | **无**             | 否       | 10-31（21）                         | 0（建会话前抛错）                | –                  | –                                          | 约 58，规格标 active                              | **5**                        |
| 29  | binance_web3_bsc    | active/serving/human                          | 7,30,90      | binance_web3 | 是               | 有                 | 否       | 11-30 17:30（126/251/433）          | 187，结论 population_unknown     | 126/251/433        | –                                          | 约 240/TF                                         | 1                            |
| 30  | okx_web3_solana     | active/**shadow**/human                       | 7,30,90      | –            | 是               | 有                 | 否       | 08-16                               | **332 次，全部失败或未决**       | –                  | –                                          | 约 3,900                                          | 3（采集也坏了）              |
| 31  | gmx                 | active/serving/human                          | 7,30,90      | –            | 是（今日）       | 有                 | 否       | 11-30 18:19（2,131–4,810）          | 3，结论 population_unknown       | –                  | 三档 failed（17:30 起）                    | 约 60（7/30 原生，90 自算）                       | 2                            |
| 32  | gtrade              | active/**shadow**/human                       | 7,30,90      | –            | 否               | **无**             | 否       | 08-16（25）                         | 0（建会话前抛错）                | –                  | –                                          | 约 35，无 ROI 基数                                | **5**（本身按设计是 shadow） |
| 33  | bitfinex            | active/**shadow**/human                       | 7,30         | –            | 否               | **无**             | 否       | 08-16（214）                        | 0（建会话前抛错）                | –                  | –                                          | 规格写“active (API)”，无 ROI                      | **5**（本身按设计是 shadow） |
| 34  | okx_futures         | active/serving/human                          | 90 + d7,30   | –            | 是               | 有                 | 是       | 90D 18:22；派生 7/30 16:12          | 37                               | 176/176/175        | –                                          | 规格标 blocked_pending_vps，实际 SG 公网 API 可用 | 1                            |
| 35  | okx_spot            | active/serving/human                          | 90 + d7,30   | –            | 是               | 有                 | 是       | 90D 18:22；派生 7/30 11-29          | 35                               | –/–/109            | 7D、30D untrusted                          | 同上                                              | 1（派生档被隔离）            |
| 36  | toobit_futures      | active/serving/human                          | 7,30,90      | –            | 是               | 有                 | 是       | 11-30 18:22（2,681）                | 106，已验证                      | 1000/998/997       | –                                          | 规格标 blocked_pending_vps，实际 SG 可用          | 1                            |

## 分类计数（共 36 个源）

| 类  | 含义                       | 数量                                          | 源                                                                                                                                                                                                                                                                                                          |
| --- | -------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 公开上榜且健康             | **20**（17 个三档齐全，3 个有部分档位被隔离） | 三档齐全：binance_futures、binance_spot、binance_web3_bsc、bitget_spot、bitget_cfd、bitunix、blofin_futures、blofin_spot、bybit_copytrade、bybit_mt5、gate_cfd、htx_futures、htx_spot、lbank、toobit、xt_futures、okx_futures。部分档位被隔离：gate_futures（7D）、btcc（派生 7/90）、okx_spot（派生 7/30） |
| 2   | 已接入但未公开             | **4**                                         | mexc_futures（等首轮）、phemex_futures（人数门，基线过期）、kucoin_futures（人数门，上游榜单缩水）、gmx（采集证据不足）                                                                                                                                                                                     |
| 3   | 设计上只抓不公开（shadow） | **1**                                         | okx_web3_solana（契约在，但 7 天 332 次尝试全失败）                                                                                                                                                                                                                                                         |
| 4   | 已停用或等基础设施         | **4**                                         | hyperliquid（今日因 OOM 暂停）、coinex（上游榜单已下线）、xt_spot（全零占位行）、bingx_spot（等 VPS）                                                                                                                                                                                                       |
| 5   | 名义启用但实际停摆         | **7**                                         | bitget_futures、bitmart_futures、bingx_futures、gtrade、bitfinex、bitget_bots_futures、bitget_bots_spot                                                                                                                                                                                                     |
| 6   | 规格要求但仓库没有         | **0**                                         | 规格 §7 的 31 个源全部都在 arena.sources 里，Aevo 是规格明确不做的                                                                                                                                                                                                                                          |

20 + 4 + 1 + 4 + 7 + 0 = 36。

## 各类发现

### 第 1 类

- 20 个源与严格期望集完全一致，没有“期望在榜但实际缺席”的源。
- 每源每榜最多 1,000 人公开（例如 bybit_mt5 抓到 32.7k，公开 1,000）。按记忆中的计划，“分档放开 1,000 上限”是下一步。
- 人数与规格偏差超过 ±10% 的源：
  - 偏高：binance_futures 13.5k（规格 9.6k）、htx_spot 1,228（规格 24）、htx_futures 534（规格 60）、bitunix 4,855（规格 4,005）
  - 偏低：bybit_copytrade 6,863（规格 8,800）、blofin_futures 334（规格 1,656）、gate_cfd 470（规格 2,580）
  - 规格人数是 2026-06 调研时的数字，现在多数源的期望人数用滚动基线判断。建议 owner 知悉，但这不构成故障。
- 派生档被标为 untrusted：btcc 的 7/90、okx_spot 的 7/30 被隔离，okx_futures 的派生 7/30 已公开。规格 §1.1-C 的派生榜目前只有一半能上线。

### 第 2 类（卡点）

- **mexc_futures**：契约迁移 20261118114254 已入账，隔离行写于今天 18:16（推断契约刚应用）。7 天内 attempt 数为 0，是在**等第一次 Tier-A 运行**（cadence 5h）。注意三点：
  1. 它没有 `profile_capture_contracts`，所以派生的 30/90 很可能像 btcc/okx_spot 一样停在 untrusted。
  2. 打过机器人标的有 678 人（AI 交易员），上榜时会带 `trader_type='bot'` 标签。
  3. 榜单约 1 万行，按规格应为 2.4 万。小库上的大写入有 OOM 风险（参考 hyperliquid #684）。
- **phemex_futures**：今日抓到 224 人（规格约 240），但人数检查用的基线是 8 月的 312，偏差 28%，所以一直不过检，形成死锁。修法：用 `meta.count_shift_ack` 确认人数变化，或把基线改成规格 §5.1 的“最近 7 次通过的滚动中位数 ±10%”。另外，attempt 结论多为 `pagination_unknown/short_page`。
- **kucoin_futures**：11:07 还有 204 人并通过检查，之后 93 → 58。worker 的 attempt 显示“reported_population=58 已验证”，可见上游榜单本身在缩水，规格值约 120。人数门正确地拦住了 70% 的骤降，但如果上游确实缩水，就需要人工确认新人数。注意 registry 里 expected_count=713 已过期。
- **gmx**：契约今日生效，快照通过了人数检查，但 3 次 attempt 都是 `population_unknown`，隔离原因是 `failed`。GMX 上游不报告总人数，需要一份“exhausted/short_page”完整性证明的契约，类似 bitget_spot。

### 第 3 类

- **okx_web3_solana**：设计上是 shadow（meta 里写了 4 条阻断原因：分页快照不可得、窗口边界未验证、计价单位不一致等）。但它 status 仍是 active，7 天 332 次尝试全部是 upstream_unavailable 或 pagination_unknown，08-16 以后没有任何通过的快照。这是在白白消耗 2GB 小库的写入和 worker 时间。建议降低频率或改成 inactive，直到上游分页问题解决。

### 第 4 类

- **hyperliquid**：今日因 47k 行写入在崩溃循环中反复重试导致 DB OOM（#684），已改为 inactive。它是规格里最大的源（约 38 万）。重新启用前必须先做分块写入和内存预算。
- **coinex**（上游下线）、**xt_spot**（全零占位行，见迁移 20261127094031）、**bingx_spot**（需要真实浏览器/VPS）：状态与现实一致，不需要动。

### 第 5 类（状态与现实不符）的修法

共同现象：status='active'，所以 Tier-A 照常调度，但每次都在建立会话前抛错（没有契约或没有采集实现）。08-16 以来没有任何新数据。

| 源                  | 现状                                                                                                            | 建议修法                                                                                                                                                                          | 是否影响公开榜                                                                                                                         |
| ------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| bitget_futures      | 契约未注册。注释（`bitget/index.ts:80-83`）说明：榜单报 9,473 人，但尾部在第 314–316 页随副本变化，无法证明完整 | 短期照 xt_spot 先例改为 `status='inactive'`（serving_mode 可以保留）。长期参照 bitget_spot 的 `exhausted + reported_total_drift` 模式设计完整性证明，然后注册契约。规格要求这个源 | **不影响**：它不在严格期望集里，只出现在 `arena_publication_unsupported_sources()`；改成 inactive 后 /api/health 少报 3 行 unsupported |
| bitmart_futures     | 没有 captureLeaderboard，也没有契约；fetch_region=vps_sg；10-31 后无数据                                        | 规格标 active、58 人：给它补 attempt-bound 采集实现和契约，或者先 inactive 等 VPS 通道                                                                                            | **不影响**（理由同上）                                                                                                                 |
| bingx_futures       | serving_mode 已是 shadow，但 status=active，没有采集实现，meta 说要“保留采集”，实际没在采集                     | 改成 inactive，或补 captureLeaderboard 和契约，让 shadow 数据真正持续积累                                                                                                         | 不影响（shadow 不进期望集）                                                                                                            |
| gtrade              | shadow（规格确认没有 ROI 基数），没有采集实现                                                                   | 改成 inactive；或者如果想要仅 PnL 的 shadow 数据，补采集实现                                                                                                                      | 不影响                                                                                                                                 |
| bitfinex            | shadow（只有 USD PnL，没有 ROI），没有采集实现                                                                  | 同 gtrade。规格写“active (API)”，需要 owner 决定是否接受无 ROI 的源                                                                                                               | 不影响                                                                                                                                 |
| bitget_bots_futures | serving 状态，但被代码硬隔离；105 次 attempt 全部 `parse_validate_manifest/validation_failed`                   | 先改 `serving_mode='shadow'`，让 registry 反映真实情况；修 @4 manifest 校验，或者在修好之前改成 inactive                                                                          | 不影响：隔离子句已经把它排除在外                                                                                                       |
| bitget_bots_spot    | serving 状态，被代码硬隔离；能抓到，但 132 人对期望 184，人数检查不过                                           | 改 serving_mode='shadow'；更新 expected_count 或确认人数变化                                                                                                                      | 不影响                                                                                                                                 |

说明：

- 上面改 status/serving_mode 都只是数据 UPDATE，不加触发器，所以不会触碰 worker 启动门钉住的目录（参考记忆“worker 启动门钉住的表加触发器”）。
- V1 期间必须用 `scripts/new-migration.sh` 生成迁移、在隔离环境 PG17 验证，并拿到 owner 对生产应用的 GO。
- serving_mode 的改动还会改变 `public.arena_serving_sources` 和 Redis serving_sources 镜像里的名字。

### 第 6 类

没有缺失的源。只有文档漂移：仓库 CLAUDE.md 的 “Exchange Adapters” 段落仍然列出 `dydx, vertex, drift, aevo, gains, kwenta`，这些在 `lib/ingest/adapters/` 和 arena.sources 里都不存在（gains 实际叫 gtrade，aevo 规格明确不做）。建议只改文档。

## 别名（legacy_platform）检查

- **没有冲突**：13 个别名两两不同，也不和任何 slug 重名；没有字符串 "null" 哨兵。
- **命名奇怪或不一致**：
  1. `gate_futures` 的别名是 **`gateio`**，但交易所 slug 是 `gate`，同所兄弟源是 `gate_cfd`。公开名 gateio 和 gate_cfd 风格不一致。
  2. 期货源有的用交易所短名（xt、blofin、btcc、bitunix、kucoin、phemex、lbank、mexc、coinex、bingx、bybit），有的用完整 slug（bitget_futures、htx_futures、okx_futures、toobit_futures、hyperliquid、gmx）。spot 和 cfd 一律用 slug。
  3. `bybit_copytrade` 的公开名是 `bybit`，而 `bybit_mt5` 公开名就是 `bybit_mt5`，按名字查询时很容易搞反。
  4. 这和记忆中的“serving 名 ≠ arena slug”陷阱是同一回事。如果要统一，牵涉公开 URL 和过滤参数，属于高风险改动，不建议现在做。

## mixed 源与机器人

mixed 源一共 6 个：mexc、bybit_copytrade、blofin_futures、kucoin、phemex、bitmart。各源打了机器人标的人数（arena.traders）：mexc 678/22,221，kucoin 8/2,374，phemex 16/552，bybit/blofin/bitmart 都是 0。

- **过滤方式**：机器人不会被剔除，而是在 `arena-score-row-mapper.ts:56` 被标为 `trader_type='bot'`，和真人同榜，符合规格 §1.3。当前公开的 mixed 源（bybit、blofin）里机器人数为 0，公开视图里所有行的 trader_type 都是 null。
- **风险**：
  - bybit 的 `bot_scope_series` 和 blofin 的机器人带单，在规格里要求“交易/机器人”分开成序列。目前公开行都没有机器人标记，说明 bybit/blofin 的机器人带单交易员不会被识别成机器人（他们本来就是真人账户，只是有机器人带单数据）。这一点符合预期。
  - mexc 和 phemex 一旦上线，会第一次出现大量带 bot 标签的公开行。需要确认前端榜单的“真人/机器人”筛选已经存在、并且默认行为符合 owner 预期。这一点本次没有核实。
  - kucoin 的 TradePilot 标记、phemex 的 house AI 是靠 parser 标记的，可靠性取决于上游字段。

## 建议行动（按风险从低到高）

1. **低风险，只改数据**：给 bitget_futures、bitmart_futures、bingx_futures、gtrade、bitfinex、bitget_bots_futures 设 status='inactive'（或至少停 Tier-A 调度）；给 bitget_bots_spot 设 serving_mode='shadow'；okx_web3_solana 降频或改 inactive。这些都不改变公开期望集，能消掉每个周期的建会话前抛错和无效写入。照 xt_spot 迁移的写法：一个源一个迁移，可逆。
2. **低风险，人工确认人数**：phemex（224）、kucoin（58，先确认上游）、bitget_bots_spot（132）。用 count_shift_ack 或更新 expected_count，解开基线死锁。
3. **中风险**：给 gmx 补 exhausted/short_page 完整性契约；给 mexc 补 profile_capture_contract，否则派生 30/90 无法上线；把 btcc/okx_spot 派生档的 untrusted 问题统一排查。
4. **中高风险**：bitget_futures 的完整性证明（规格要求，约 1,860×3）和 bitmart 的采集实现。
5. **高风险**：hyperliquid 重新启用。先做分块写入和内存预算，并在 2GB 实例上做压力评估。

## 风险前五

1. **mexc 首轮即将跑**：约 1 万行写入加 678 个机器人标签首次上公开榜，DB 只有 2GB 且今天刚 OOM 过。而且没有详情契约，派生 30/90 上不了线。建议首轮有人值守。
2. **7 个源名义 active、实际在空转**：建会话前抛错和 okx_web3 的 332 次失败会淹没真实故障信号，health 也一直报 unsupported。
3. **人数门基线死锁**：失败的快照不会更新基线（phemex 卡在 8 月的 312），上游真实变化后永远过不了检。kucoin 今天 30D 已经从公开榜消失。
4. **hyperliquid 缺席**：规格最大源（约 38 万）。重新启用的方式不对，可能再次拖垮生产库。
5. **派生榜大面积 untrusted**：btcc 7/90、okx_spot 7/30 被隔离，mexc 30/90 大概率同样如此。规格 §1.1-C 的“每个交易员三档都有榜”目前达不到。gate_futures 7D 也因上游 HTTP 错误被隔离。
