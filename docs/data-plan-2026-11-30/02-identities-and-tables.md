# Arena 交易员身份与数据表层：盘点与清理分类方案（只读调研）

- 调研时间：2026-11-30 18:30–19:10 UTC（避开偶数小时 :00–:12 评分窗口）
- 代码基线：`~/arena-worktrees/main-check` @ `957d46f33`
- 生产库：只读事务（`default_transaction_read_only=on`，60s 超时），约 25 条查询；大表只用 `pg_class.reltuples` 和 `pg_total_relation_size` 估算，没有对大表做全表 GROUP BY
- 规格：`docs/ARENA_REBUILD_SPEC.md` 和桌面 `ARENA_DATA_SPEC.md` v1.2。§3 规定身份按 `UNIQUE(source_id, exchange_trader_id)` 分来源存放，v1 不跨所合并；机器人用影子 traders 行加 `bots` 表；关注只用 Arena 自己的关系
- 注意：`pg_stat_*` 统计在今天 OOM 重启时清零了，所以"读写活跃度"只反映重启以来几个小时的情况

---

## 0. 结论速览

| 项目                                               | 数字                                                            |
| -------------------------------------------------- | --------------------------------------------------------------- |
| 整库大小                                           | **121 GB**                                                      |
| arena.traders                                      | **290,444** 行（190 MB；身份行本身很便宜）                      |
| 公开榜（`public_ranked_leaderboard` 视图）上的身份 | **16,155** 个（20 个来源，0 个机器人）                          |
| `leaderboard_ranks` 表里的身份（含视图隐藏的）     | 22,143 个，全部能对上 arena.traders                             |
| 有用户关联（关注/自选）的身份                      | **9** 个能对上（另有 39 个关注目标对不上 arena 身份，见 §2.3）  |
| 认领、绑定、认证、告警                             | 全部为 **0** 行                                                 |
| 来源已停采（7 天内没有通过 count-check 的快照）    | 13 个来源，**100,934** 个身份                                   |
| 机器人身份                                         | 2,367 个（mexc AI 678，bitget bots 1,665，kucoin 8，phemex 16） |
| 跨链上来源的同一钱包                               | 226 个地址                                                      |

**最重要的判断：** 磁盘不在身份上，在证据和历史上。leaderboard_entries 60 GB（其中 6–7 月两个分区占 40 GB），metric_trust_observations 10 GB，旧表 public.trader_position_history 8 GB，raw_objects 6 GB，metric_trust_artifacts 5.6 GB。把 10 万个死身份删掉只省下几十 MB，反而会让 60 GB 的分区表做级联删除，并且撞上 RESTRICT 外键。所以身份层应该**打标签做软归档，不要物理删除**；真正要瘦身的是保留策略和旧表。

---

## 1. 数据表盘点

### 1.1 arena.\*（主数据层，ingest worker 写入）

| 表                                      | 估计行数    | 总大小         | 内容                                   | 代码里的保留策略                                                                                                                                                                                                          | 增长是否有界                                                                                                                                                       |
| --------------------------------------- | ----------- | -------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| leaderboard_entries（17 个月分区）      | 17.9M       | **60 GB**      | 每次抓取每个交易员一行，带 raw         | `downsampleSnapshotEntries(7,3)`：7 天以前每天只留一份快照，但每次只扫 [now−10d, now−7d) 这个窗口；`pruneLeaderboardSnapshots(180)`：180 天以前删掉，但最新通过的快照、封存发布用过的、信任证据或 Tier-A 回执引用的都不删 | **基本无界**。6–7 月分区还剩 40 GB（14 GB + 26 GB），按 180 天规则 12–1 月才会过期；删掉的空间不 VACUUM FULL 或 pg_repack 就不会还给系统；被信任证据钉住的永远不删 |
| metric_trust_observations               | 11.3M       | **10 GB**      | 指标信任观测（引用 entries，RESTRICT） | `retainTrustEvidence` 默认**只统计不删**，要 worker 设 `INGEST_TRUST_EVIDENCE_RETENTION_DELETE=1` 并打开 owner 数据库开关才会删                                                                                           | **无界**（开关关着）                                                                                                                                               |
| metric_trust_artifacts                  | 22.2M       | 5.6 GB         | 信任证据产物                           | 同上                                                                                                                                                                                                                      | 无界                                                                                                                                                               |
| raw_objects                             | 5.9M        | 6.0 GB         | 抓取的原始响应                         | `cleanupRawObjects(30)` 加 `runRawRetention`；后者在 `INGEST_RAW_RETENTION_DELETE=1` 加数据库开关打开前只统计                                                                                                             | 半有界                                                                                                                                                             |
| trader_series（分区）                   | 9.3M        | 3.7 GB         | 图表时序                               | `downsampleOldSeries(90)`：90 天以前降采样进 trader_series_weekly 再删掉                                                                                                                                                  | 行数有界，但 3–8 月分区 reltuples≈0 却还占 2.4 GB，是**膨胀没回收**                                                                                                |
| trader_series_weekly                    | 4.2M        | 598 MB         | 降采样后的周数据                       | 没有删除逻辑                                                                                                                                                                                                              | 缓慢无界                                                                                                                                                           |
| position_history（分区）                | 2.8M        | 2.7 GB         | 历史持仓                               | 已退休：`HISTORY_RETENTION_TABLES` 不包含它，11 月及以后没有分区，还有一个 172 MB 的 default 分区                                                                                                                         | 已停写，存量不清                                                                                                                                                   |
| order_records（20 个分区）              | 2.7M        | 1.9 GB         | 订单记录                               | `pruneLongTailHistories(180)`：分批删 180 天以前的行，30 天内上过榜的交易员豁免                                                                                                                                           | 有界                                                                                                                                                               |
| copier_records（51 个分区）             | 3.1M        | 1.7 GB         | 跟单者                                 | 同上                                                                                                                                                                                                                      | 有界                                                                                                                                                               |
| transfer_history（39 个分区）           | 136k        | 75 MB          | 划转                                   | 同上                                                                                                                                                                                                                      | 有界                                                                                                                                                               |
| trader_stats                            | 708k        | 469 MB         | 每个交易员每个时间段一行的指标         | 按 (trader, tf) upsert                                                                                                                                                                                                    | 跟着身份数增长                                                                                                                                                     |
| traders                                 | 290k        | 190 MB         | 身份                                   | **没有任何清理逻辑**                                                                                                                                                                                                      | 单调增长                                                                                                                                                           |
| profile_acquisition_outcomes / attempts | 104k / 104k | 157 MB / 26 MB | Tier-C 拉取记录                        | 没找到清理                                                                                                                                                                                                                | 无界                                                                                                                                                               |
| copier_snapshot_rows / publications     | 375k / 53k  | 115 MB / 54 MB | 跟单者快照                             | 没找到清理；publications 对 traders 是 RESTRICT                                                                                                                                                                           | 无界                                                                                                                                                               |
| leaderboard_snapshots                   | 27k         | 13 MB          | 每次抓取一行                           | 180 天 prune                                                                                                                                                                                                              | 有界                                                                                                                                                               |
| ingest_cursors                          | 70k         | 11 MB          | 增量游标（**对 traders 没有外键**）    | 无                                                                                                                                                                                                                        | 跟着身份增长                                                                                                                                                       |
| positions_current                       | 14k         | 38 MB          | 当前持仓                               | 离开 Tier-D 队列 24 小时后删除                                                                                                                                                                                            | 有界                                                                                                                                                               |
| bots                                    | 1,665       | 7 MB           | bitget 机器人实例（影子行）            | 无                                                                                                                                                                                                                        | 小                                                                                                                                                                 |
| profile_cache                           | 0           | 0.6 MB         | 惰性缓存                               | 过期 7 天后删                                                                                                                                                                                                             | 有界                                                                                                                                                               |

### 1.2 public.\*（旧的 serving、enrichment 和社交表）

| 表                                                                                    | 行数           | 大小       | 重启以来的写入                 | 应用是否还在读                                                                                                         | 判断                                                               |
| ------------------------------------------------------------------------------------- | -------------- | ---------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| leaderboard_ranks（lr_7d / lr_30d / lr_90d + default 分区）                           | 42k            | 210 MB     | 有（compute-leaderboard 在写） | 是，通过 `public_ranked_leaderboard` 视图                                                                              | **核心 serving 表，保留**                                          |
| trader_sources                                                                        | 240k           | 223 MB     | 0                              | **是**，12 个文件（详情 API、`/u/[handle]`、分享卡、public-full-profile、fetch-handles 等），重启以来 1,434 次索引扫描 | 冻结的旧身份表，但详情页的 handle/头像兜底还依赖它，**暂时不能删** |
| trader_profiles_v2                                                                    | 20k            | 31 MB      | 0                              | 是（详情页 bio，generate-profiles cron）                                                                               | 冻结；可以迁到 arena.traders.meta 后再下线                         |
| trader_position_history（+ tph_2026_05/06）                                           | 31.6M          | **8.0 GB** | 0                              | app/lib/worker 都**没有引用**；只有 `mv_token_trader_daily_90d` 依赖它                                                 | **头号可删对象**（先处理掉这个物化视图）                           |
| trader_equity_curve                                                                   | 3.0M           | 1.0 GB     | 0                              | 是，但只在 compare 路径；公开详情页已被 `publicProfileHistoryQuarantine` 隔离                                          | 冻结数据，改完 compare 后归档                                      |
| trader_stats_detail                                                                   | 1.95M          | 870 MB     | 0                              | 同上                                                                                                                   | 同上                                                               |
| trader_portfolio                                                                      | 1.46M          | 386 MB     | 0                              | 同上（trader-queries.ts 和 queries.ts）                                                                                | 同上                                                               |
| trader_asset_breakdown                                                                | 373k           | 111 MB     | 0                              | 同上                                                                                                                   | 同上                                                               |
| trader_daily_snapshots                                                                | 846k           | 238 MB     | 0                              | 无引用                                                                                                                 | **可删**                                                           |
| rank_history                                                                          | 43k            | 16 MB      | 0                              | 只有 `cron/snapshot-ranks`，V1 下没排期                                                                                | 可删                                                               |
| leaderboard_snapshots（public 那张）                                                  | 33k            | 14 MB      | 0                              | 无引用                                                                                                                 | 可删                                                               |
| leaderboard_history / trader_positions_live / refresh_jobs / score_backtest_snapshots | 小             | < 5 MB     | 0                              | 无引用                                                                                                                 | 可删                                                               |
| trader_activities                                                                     | 6.9k           | 5 MB       | 0                              | 是（feed 页 6 个文件）                                                                                                 | 冻结，但前端在读，要先改前端                                       |
| trader_anomalies                                                                      | 771            | 1 MB       | 0                              | admin 在读                                                                                                             | 保留或归档                                                         |
| trader_details                                                                        | 不在大小清单里 | —          | —                              | 0 引用                                                                                                                 | 生产上大概率已经删了                                               |

旧表小计：至少 **约 11 GB** 可以分阶段回收，其中 trader_position_history 一张就有 8 GB。

---

## 2. arena.traders（290,444）结构

### 2.1 来源 × 最近一次出现（last_seen_at）× 类型

last_seen_at 在每次 publish upsert 时刷新（`lib/ingest/serving/publish.ts`），可以当作"最近一次出现在榜上"。

| 来源                                   | 状态                     | 最后一次快照                                       | 类型                   | 总数          | ≤7 天       | 7–30 天  | 30–90 天  | >90 天    |
| -------------------------------------- | ------------------------ | -------------------------------------------------- | ---------------------- | ------------- | ----------- | -------- | --------- | --------- |
| okx_web3_solana                        | active / shadow          | **08-16**                                          | human                  | 61,501        | 0           | 0        | 0         | 61,501    |
| hyperliquid                            | **inactive**（实际在采） | 今天                                               | human                  | 51,411        | 47,106      | 0        | 0         | 4,305     |
| bybit_mt5                              | active                   | 今天                                               | human                  | 32,781        | 32,778      | 0        | 0         | 3         |
| binance_futures                        | active                   | 今天                                               | human                  | 30,719        | 15,623      | 392      | 1,183     | 13,521    |
| mexc_futures                           | active                   | **08-16**                                          | human 21,543 + bot 678 | 22,221        | 0           | 0        | 0         | 22,221    |
| bybit_copytrade                        | active（mixed）          | 今天                                               | human                  | 13,533        | 7,290       | 141      | 0         | 6,102     |
| bingx_futures                          | active / shadow          | **08-16**                                          | human                  | 9,559         | 0           | 0        | 0         | 9,559     |
| binance_web3_bsc                       | active                   | 今天                                               | human                  | 8,294         | 1,063       | 67       | 0         | 7,164     |
| bitunix_futures                        | active                   | 今天                                               | human                  | 6,995         | 5,087       | 197      | 0         | 1,711     |
| bitget_futures                         | active                   | **08-16**                                          | human                  | 6,917         | 0           | 0        | 0         | 6,917     |
| gate_futures                           | active                   | 今天                                               | human                  | 6,389         | 2,221       | 490      | 0         | 3,678     |
| bitget_spot                            | active                   | 今天                                               | human                  | 5,700         | 5,428       | 4        | 0         | 268       |
| gmx                                    | active                   | 今天（7 天内只有 3 次）                            | human                  | 4,916         | 4,810       | 0        | 0         | 106       |
| gate_cfd                               | active                   | 今天                                               | human                  | 4,856         | 797         | 253      | 0         | 3,806     |
| binance_spot                           | active                   | 今天                                               | human                  | 4,506         | 2,525       | 235      | 839       | 907       |
| toobit_futures                         | active                   | 今天                                               | human                  | 2,682         | 2,681       | 0        | 0         | 1         |
| kucoin_futures                         | active（mixed）          | 今天                                               | human 2,366 + bot 8    | 2,374         | 423         | 202      | 0         | 1,749     |
| xt_futures                             | active                   | 今天                                               | human                  | 2,016         | 1,973       | 1        | 0         | 42        |
| btcc_futures                           | active                   | 今天                                               | human                  | 1,943         | 1,905       | 1        | 0         | 37        |
| blofin_futures                         | active（mixed）          | 今天                                               | human                  | 1,835         | 588         | 6        | 0         | 1,241     |
| bitget_cfd                             | active                   | 今天                                               | human                  | 1,282         | 399         | 90       | 0         | 793       |
| htx_spot / htx_futures                 | active                   | 今天                                               | human                  | 1,240 / 1,004 | 1,228 / 598 | 0 / 3    | 0         | 12 / 403  |
| bitget_bots_spot / bitget_bots_futures | active                   | spot 今天但都没通过 count-check；futures **08-16** | bot                    | 952 / 713     | 0           | 0        | 0         | 全部      |
| okx_futures / okx_spot                 | active                   | 今天                                               | human                  | 861 / 486     | 226 / 135   | 126 / 65 | 291 / 157 | 218 / 129 |
| lbank_futures                          | active                   | 今天                                               | human                  | 799           | 256         | 71       | 0         | 472       |
| phemex_futures                         | active（mixed）          | 今天但**没通过** count-check；身份停在 08-16       | human 536 + bot 16     | 552           | 0           | 0        | 0         | 552       |
| bitfinex                               | active / shadow          | **08-16**                                          | human                  | 443           | 0           | 0        | 0         | 443       |
| bitmart_futures                        | active                   | **10-31**                                          | human                  | 278           | 0           | 21       | 16        | 241       |
| gtrade                                 | active / shadow          | **08-16**                                          | human                  | 230           | 0           | 0        | 0         | 230       |
| coinex_futures                         | inactive                 | **06-30**                                          | human                  | 205           | 0           | 0        | 0         | 205       |
| blofin_spot                            | active                   | 今天                                               | human                  | 157           | 157         | 0        | 0         | 0         |
| xt_spot                                | inactive                 | **08-16**                                          | human                  | 94            | 0           | 0        | 0         | 94        |
| bingx_spot                             | blocked_pending_vps      | 从没采过                                           | —                      | 0             |             |          |           |           |

**来源已停采**（7 天内没有通过 count-check 的快照）共 13 个：okx_web3_solana、mexc_futures、bingx_futures、bitget_futures、bitget_bots_futures、bitget_bots_spot、bitfinex、phemex_futures、bitmart_futures、gtrade、coinex_futures、xt_spot、bingx_spot。其中好几个 `status` 还是 'active'，**sources.status 和实际采集状态对不上**；hyperliquid 反过来，标的是 inactive，实际一直在采。另外 **bitget_futures 和 mexc_futures 是核心来源，从 8 月 16 日起停采**，这是采集事故，不属于清理范围。

### 2.2 公开可见性

- `leaderboard_ranks`（三个季度合计）里有 22,143 个身份，**全部**能用 `source + source_trader_id` 对上 arena.traders（用的 serving 名到 arena slug 的映射见附录）。
- 公开视图 `public_ranked_leaderboard` 实际展示 **16,155** 个身份。被隐藏的有：
  - 已停采来源的残留行 2,727 个（bitget_futures 1,308、mexc 1,166、phemex 203、xt_spot 29、bitmart 23）。它们的 `trader_stats.as_of` 停在 7–8 月，视图通过 served_sources 和 48 小时 `computed_at` 门把它们挡掉了，但**行还留在表里**。
  - hyperliquid 2,187 个和 kucoin 204 个整源没进 served_sources；gate_futures 1,271 只展示 684，btcc 1,172 只展示 1,000，okx_spot 218 只展示 109。

### 2.3 用户侧引用

| 表                                                                                                                                                                                                                                          | 行数              | 说明                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| public.follows（user_id, trader_id text，**没有 source**）                                                                                                                                                                                  | 90 行 / 44 个目标 | **全部创建于 2026-02-08**，像是种子或测试数据；只有 9 个目标能对上 arena 身份。用 trader_sources 反查，其中 28 个是 binance_futures 的旧 ID，但只有 1 个在 arena 里，旧 ID 和新的 portfolio ID 格式不一样 |
| trader_follows                                                                                                                                                                                                                              | 3                 | 2 行 source 为空                                                                                                                                                                                          |
| trader_watchlist                                                                                                                                                                                                                            | 1                 | binance_spot                                                                                                                                                                                              |
| trader_claims / user_linked_traders / verified_traders / trader_alerts / advanced_alert_conditions / alert_history / avoid_votes / bot_subscriptions / copy_trade_configs / verified_data_authorizations / user_profiles.verified_trader_id | **都是 0**        | —                                                                                                                                                                                                         |
| posts.mentions                                                                                                                                                                                                                              | 0 篇提到交易员    | —                                                                                                                                                                                                         |
| arena.traders.meta->>'claimed'='true'                                                                                                                                                                                                       | 0                 | —                                                                                                                                                                                                         |

结论：用户引用实际上只有 **约 50 个 ID**，但**键不统一**：follows 没有 source，旧 ID 对不上 arena。不管做什么归档，都要先把这些 ID 整理成 `(source_slug, exchange_trader_id)` 或 `arena.traders.id`，否则归档以后这些关注会悄悄变成死链。

---

## 3. 身份质量和重复

- **同一来源内**：`lower(exchange_trader_id)` 没有重复，唯一键正常。
- **binance_futures 一人多 portfolio**：同一个昵称最多对应 41 个 ID（例如"起飞飞了"41 个，"Alpha Capital Strategy"28 个）。binance 的 ID 是 portfolio 不是人，3 万多个"交易员"里有相当一部分是同一个人的多个组合。规格把身份定义为"source + 交易所内 ID"，所以这不算 bug，但对外报"交易员数"会虚高。
- **bitget bots** 的影子行昵称是交易对（BTC/USDT 87 个等），符合"影子行"设计；1,665 个 bot 只属于 46 个 owner。
- **跨来源同一钱包（链上）**：226 个地址同时出现在 ≥2 个链上来源。binance_web3_bsc ∩ hyperliquid 89 个，gmx ∩ hyperliquid 86 个，gmx ∩ gtrade 26 个，gtrade ∩ hyperliquid 17 个，三方 6 个，binance_web3_bsc ∩ gmx 2 个。okx_web3_solana 是 Solana 地址，和 EVM 不重叠。规格写明 v1 不跨所合并，这 226 个可以作为将来"钱包级聚合页"的种子。
- **昵称缺失**：链上来源基本都没有（hyperliquid 97%、okx_web3 98.5%、binance_web3 92%、gmx 和 gtrade 100%），这是正常的，因为地址就是身份；CEX 只有 bitget_futures 有 54 个空字符串、lbank 27 个、okx_futures 1 个。
- **头像**：有原图 163,224，有镜像 109,762；**最近 7 天活跃但没镜像的有 29,653 个**。CEX 里没头像的多数是 toobit 950、kucoin 471、phemex 552、bitfinex 443。
- **trader_kind 不可变**：publish upsert 的 `ON CONFLICT ... WHERE trader_kind IS NOT DISTINCT FROM EXCLUDED.trader_kind AND bot_strategy ...`。如果上游把人改成 AI 或反过来，那一行**不会更新**，last_seen 也不刷新，这个身份会悄悄"掉榜"。这是故意的 fail-closed，但目前没有告警。

---

## 4. 机器人和人的区分

**怎么设置的**：adapter 的 parser 逐行给出 `traderKind` 和 `botStrategy`（zod 枚举：human/bot，martingale/grid/ai），在 `publishTraders` 首次 insert 时写入，之后不可变。

- mexc：AI 交易员 → bot/ai（`mexc/parsers.ts:96`）
- phemex：tags 含 `AI_TRADER` → bot/ai
- kucoin：TradePilot 徽章（exchange ≠ 'KU'）→ bot
- bitget bots：4 个榜对应 spot/futures × grid/martingale，影子 traders 行加 `arena.bots`，并有 `source.trader_kind_scope='bot'` 的契约校验（`bitget/bots-parsers.ts`）
- 其余 parser 一律写死 human；blofin 注释说明上游行里没有 bot 标记

**trader_kind_scope='mixed' 的来源**：mexc_futures、bybit_copytrade、blofin_futures、kucoin_futures、phemex_futures、bitmart_futures。其中 bybit_copytrade、blofin、bitmart 实际**一个 bot 都没有**（parser 写死 human），scope 和数据对不上。

**公开榜怎么挡住机器人**：

1. bitget*bots*\* 两个来源被 quarantine 迁移排除在排名权威之外（`20261115013558_quarantine_bitget_bot_cumulative_rank_authority_join_order.sql`）。
2. 排名发布时用 `detectTraderType(...)` 写 `leaderboard_ranks.trader_type`，前端显示 bot 徽章，`RankingTable` 有 all/human/bot 筛选。
3. **公开资格函数 `arena.leaderboard_rank_row_is_public_eligible_expr` 里没有任何 bot 条件。** 现在公开视图里 bot 为 0，只是因为含 bot 的 kucoin 和 phemex 整源没被 serve。只要 kucoin 恢复 serve，4 个 TradePilot bot 会带着徽章上公开榜。如果产品要求"机器人不进人类榜"，需要在资格函数或 score_inputs 层面明确加上。

---

## 5. 旧 public.\* 表

结论和 §1.2 一致，按处理方式分组：

- **还在读、要保留或迁移**：leaderboard_ranks（核心）；trader_sources（详情页身份兜底）；trader_profiles_v2（bio）；trader_activities（feed）；trader_anomalies（admin）。
- **只剩 compare 等非公开路径在读的冻结数据**：trader_equity_curve、trader_stats_detail、trader_portfolio、trader_asset_breakdown，合计约 2.4 GB。公开详情页已经隔离，把 compare 改成读 arena.\* 或显示 NULL 以后就可以归档。
- **死数据，零引用**：trader*position_history 和 tph*\* 共 8 GB（先删 `mv_token_trader_daily_90d`）、trader_daily_snapshots、rank_history、public.leaderboard_snapshots、leaderboard_history、trader_positions_live、refresh_jobs、score_backtest_snapshots。
- `lr_7d`、`lr_30d`、`lr_90d` 是 leaderboard_ranks 的分区，不是视图，必须保留；`lr_default` 是空的。

---

## 6. 身份生命周期分类（2026-11-30 实测）

按优先级从上到下判定（先命中的算数），合计 **290,444**：

| 类                  | 定义                                                                        | 数量                                      | 其中 bot | 处理                                                                                                                                                                                               |
| ------------------- | --------------------------------------------------------------------------- | ----------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **U 有用户关联**    | exchange_trader_id 出现在 follows、trader_follows 或 trader_watchlist       | **9**                                     | 0        | 永久保留（另有 39 个旧 ID 关注对不上，要先迁键）                                                                                                                                                   |
| **L1 活跃上榜**     | 在 leaderboard_ranks 里，并且来源在采                                       | **19,413**（其中公开视图实际展示 16,155） | 4        | 保留，热数据                                                                                                                                                                                       |
| **L2 陈旧残留上榜** | 在 leaderboard_ranks 里，但来源已停（视图已隐藏）                           | **2,727**                                 | 14       | 清掉 lr 残留行；身份并入 S                                                                                                                                                                         |
| **A 活跃未上榜**    | 7 天内出现过，不在榜上（超出 board depth、ROI/PnL 缺失、来源没被 serve 等） | **116,249**                               | 0        | 保留；最大的两块是 hyperliquid 45,185 和 bybit_mt5 31,314，它们被 serve 但截断了                                                                                                                   |
| **D 近期掉榜**      | 来源在采，最近一次出现在 7–90 天前                                          | **4,740**                                 | 1        | 保留（180 天历史保留期内），打 dormant 标签                                                                                                                                                        |
| **Z 长期沉睡**      | 来源在采，超过 90 天没出现                                                  | **46,372**                                | 3        | 软归档候选；最多的是 binance_futures 13,521、binance_web3 7,164、bybit_copytrade 6,102、gate_cfd 3,806、gate_futures 3,678、hyperliquid 4,039                                                      |
| **S 来源已停**      | 来源 7 天内没有通过的快照（L2 除外）                                        | **100,934**                               | 2,345    | 软归档候选；按来源分：okx_web3_solana 61,501、mexc 21,055、bingx_futures 9,559、bitget_futures 5,609、bitget_bots 1,665、bitfinex 443、phemex 349、bitmart 255、gtrade 230、coinex 205、xt_spot 65 |

注 1：bitget_futures、mexc、phemex 这几个是采集事故导致的"停"，修好以后会回到 L1/A，**不能当成永久下线来归档**。真正可能永久停的是 coinex（inactive）、xt_spot（inactive）、bitfinex、gtrade 和 okx_web3_solana（shadow 且停采），以及 bingx（blocked_pending_vps）。这需要 owner 拍板。

注 2："上榜"用的是 leaderboard_ranks 当前内容，"出现时间"用的是 last_seen_at。原本想用"30 天内有 leaderboard_entries"来判断，但那要扫 8.7 GB 的 11 月分区，在 2 GB 实例上不安全，所以没做。

### 6.1 删除会被什么挡住（指向 arena.traders 的外键）

| 行为                                   | 表                                                                                                                                                                                                                                                                            |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ON DELETE RESTRICT（直接挡住删除）** | record_surface_publications、token_trade_fact_evidence、token_history_coverage_evidence、**copier_snapshot_publications（约 53k 行）**、copier_snapshot_trust_publications、derived_leaderboard_entry_evidence（约 352 行）                                                   |
| **CASCADE（会级联删除大表）**          | **leaderboard_entries（60 GB，17 个分区）**、metric_trust_observations（10 GB）、trader_stats、positions_current、position_history、order_records、transfer_history、copier_records、profile_cache、first_party_snapshots、trader_history_continuation、bots.shadow_trader_id |
| SET NULL                               | bots.owner_trader_id                                                                                                                                                                                                                                                          |
| **没有外键（删掉身份会留下孤儿）**     | trader_series、trader_series_weekly、ingest_cursors（之前为修 23503 去掉了外键）、copier_snapshot_rows（未核实）                                                                                                                                                              |

另外，metric_trust_observations 对 leaderboard_entries 是 RESTRICT（见 series.ts 注释"now RESTRICT, 20261113\*"），删一个 trader 会同时触发两条级联路径，结果取决于执行顺序，有失败风险。再加上 6 月 OOM 的背景，**物理删除身份在当前实例上属于高风险操作**。

### 6.2 安全归档方案（需要 owner GO；V1 下只能生成迁移并在隔离环境验证）

1. **先打标签，不删**：在 arena.traders 上加 `lifecycle` 列（或者用 meta 字段），值为 active_ranked / active_unranked / dormant / source_stopped / user_linked / archived，由维护任务按 §6 规则每天刷新（基于 last_seen_at、sources 和 lr，查询便宜）。读路径（搜索、sitemap、meilisearch 同步、Tier-B/C 队列）按标签过滤，就能立刻停止在死身份上花抓取和索引资源。
2. **用户关联先迁键**：把 follows、trader_follows、trader_watchlist 统一成 `(source_slug, exchange_trader_id)`，最好再加上 `arena_trader_id`；39 个对不上的旧 ID 由 owner 决定迁移还是作废（都是 2 月 8 日的种子数据）。所有 U 类和将来的 claims、linked 身份永远豁免归档。
3. **先清 lr 残留**：删掉 leaderboard_ranks 里来源已停的 2,727 行。视图已经隐藏了它们，但 search、sitemap、详情页直接查 lr 的路径可能还会读到；这一步要走发布通道。
4. **瘦身的重点放在保留策略，不放在身份**：
   - leaderboard_entries：让降采样覆盖 6–8 月存量（现在每次只扫 3 天窗口，老分区永远不会被降采样），再对 6 月和 7 月两个分区做 pg_repack 或 VACUUM FULL，预计能回收 30 GB 以上。月分区的做法是先降采样，再 detach 加归档到 R2 私有桶。
   - 打开 trust evidence 和 RAW retention 的删除开关（env 加数据库开关，owner GO），覆盖 metric*trust*\* 共 16 GB 和 raw_objects 6 GB。
   - trader_series 3–8 月分区的膨胀（约 2.4 GB）用 repack。
   - 处理掉 mv_token_trader_daily_90d，再把 public.trader_position_history（8 GB）和其他零引用旧表导出到私有桶后 DROP。
5. **真要物理删 S/Z 身份**（不推荐，省下的不到 200 MB）：必须分批、在非评分窗口执行；先导出到私有桶；先清理 RESTRICT 引用表；对 leaderboard_entries 按 `idx_arena_lb_entries_trader` 分批；手动清 trader_series 和 ingest_cursors 的孤儿；并且要证明 bitget_futures、mexc 不会恢复。

---

## 7. 主要风险

1. **核心来源采集事故**：bitget_futures（6.9k）、mexc（22k）、bingx、okx_web3、gtrade、bitfinex 从 2026-08-16 起停采，bitmart 从 10-31 停，phemex 和 bitget_bots_spot 的快照一直没通过 count-check，而它们的 sources.status 大多还是 'active'。归档规则如果按 status 判断会误判；如果按停采时间判断，修好之后又要回填。
2. **lr 里有陈旧残留行**：2,727 行的数据停在 7–8 月，只靠视图挡着；所有绕过 `public_ranked_leaderboard` 直接读 `leaderboard_ranks` 的代码都可能展示 3 个多月前的数据。
3. **机器人没有结构性挡板**：公开资格函数不看 trader_type，现在是 0 bot 只是巧合（kucoin 和 phemex 没被 serve）。
4. **身份一旦删除会级联 60 GB 分区表，并撞上 RESTRICT 和双路径级联**；trader_series 和 ingest_cursors 没有外键，会留下孤儿。
5. **用户关注的键混乱**：follows 没有 source，旧 ID 对不上 arena，归档以后会悄悄变成死链。
6. **trader_kind 不可变**：上游改了类型时身份会无声掉榜，没有告警。
7. **sources 元数据和实际不一致**：hyperliquid 标 inactive 但在采；bybit_copytrade、blofin、bitmart 标 mixed 但 0 bot。
8. **存储在主要表上没有封顶**：leaderboard*entries 和 metric_trust*\* 的删除开关没开或者覆盖不到存量；121 GB 的库跑在 2 GB 实例上，维护任务本身就容易 OOM 或超时（#684、#685）。

## 8. 建议步骤（按顺序）

1. owner 决定 13 个停采来源各自的去向：修复（bitget_futures、mexc、phemex、bitget_bots）还是永久下线（coinex、xt_spot、bitfinex、gtrade、okx_web3_solana、bingx?）；然后把 `arena.sources.status` 改成和实际一致。
2. 生成迁移：给 arena.traders 加 lifecycle 列，加维护任务刷新它（只生成，隔离 PG17 fixture 验证）。
3. 清掉 lr 陈旧残留行；在 `leaderboard_rank_row_is_public_eligible_expr` 或 score_inputs 层加明确的 bot 策略（排除，或者单独做机器人榜）。
4. 统一用户关注的键（加 source 和 arena_trader_id），处理 39 个旧 ID。
5. 瘦身：让 entries 降采样覆盖存量并 repack 6–7 月分区；打开 trust/RAW retention 删除开关；处理 mv_token_trader_daily_90d 后归档并删除 trader_position_history 和零引用旧表；compare 路径改完以后归档 4 张 enrichment 表；最后把 trader_sources 和 trader_profiles_v2 的读取迁到 arena.traders.meta，再下线这两张表。
6. 身份本身**只做软归档**（不再抓取、不进索引、不进 sitemap），不做物理删除。

---

### 附录：serving 名到 arena slug 的映射（本次分析用的推断映射，22,143 行全部对上）

bybit→bybit_copytrade，gateio→gate_futures，bitunix→bitunix_futures，btcc→btcc_futures，mexc→mexc_futures，xt→xt_futures，binance_web3→binance_web3_bsc，blofin→blofin_futures，lbank→lbank_futures，kucoin→kucoin_futures，phemex→phemex_futures；其余同名。

### 附录：没做的事

- 没有按 trader_stats 统计各类身份的行数：对 708k 行做 join 的查询被安全策略拦下（考虑到实例脆弱），已放弃。
- "30 天内上过榜"没有直接查 entries，用 last_seen_at 代替。
- 没有读 copier_snapshot_rows 的外键，也没有逐条核实 metric_trust_observations 的级联顺序。
