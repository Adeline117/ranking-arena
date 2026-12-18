# Arena 数据层规格 v1 对照现状（只读差距分析，A–F）

全部路径相对于 `/Users/adelinewen/arena-worktrees/phase4a-launch-scope/`（HEAD 6d8d05292）。迁移只写文件名，都在 `supabase/migrations/` 下。未改动、未联网、未连库。

“以最新迁移为准”的确认方法：对每个对象 `grep -lE "<对象名>" supabase/migrations/*.sql` 后按文件名排序取最后一个。仓库有迁移不等于生产已应用，许多文件头写着 "Generated only; not applied"。**凡涉及生产实际值（各来源的 cadence、topN、fetch_region、环境变量）都未查清。**

另外：`lib/supabase/database.types.ts` 只有 `public` 模式（第 12 行），没有 `arena` 模式，`arena.*` 的列只能以迁移为准。

---

## A. 数据库六条原则

**结论**：六条都有对应的表，不需要另起一套。真正的缺口有三处：

1. 能力信息一半在 `arena.sources`，一半写死在四个 TS 文件里。
2. `trader_stats` 是“当前值单行”，多个写入方按列混写，没有行级的来源、口径，也没有指标历史。
3. 质量标记只存在于发布阶段的内存和日志里，被排除的行不落库，查不到。

### A1 来源能力表

**现在在表里**（`arena.sources`，`20260610223356_arena_schema_and_dimensions.sql:44-91`）：

| 规格要求   | 现有列                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------ |
| 品类       | `product_type`，CHECK 为 spot/futures/cfd/onchain（:48-49）                                                              |
| 是否机器人 | `trader_kind_scope`，human/bot/mixed（:50-51）                                                                           |
| 原生窗口   | `timeframes_native`、`timeframes_derived`、`tf_label_map`（:54-56）                                                      |
| 预计人数   | `expected_count`，单值，不是范围、不分窗口（:60）                                                                        |
| 抓取方式   | `adapter_slug`、`pagination_kind`、`page_size`（:52、:67-70）                                                            |
| 网络出口   | `fetch_region`，CHECK 只有 local/vps_sg/vps_jp（:74-75）                                                                 |
| 频率和深度 | `cadence_tier_a/b/d`、`deep_profile_topn`、`positions_topn`、`profile_cache_ttl`、`rate_budget_ms`、`copier_table_depth` |
| 状态       | `phase`、`serving_mode`、`status`                                                                                        |

`meta` 里代码实际读取的键：`legacy_platform`、`required_fields`、`profile_required_fields`、`history_max_pages`、`positions_max_pages`、`copier_max_pages`、`series_backfill_topn`、`count_shift_ack`、`positions_delay_hours`、`tier_b_deadline_ms`、`tier_d_deadline_ms`、`expected_metrics`、`browser_channel`、`derived_board_sort` 等。

页面读的能力来自 `public.arena_source_capabilities()`，最新定义是 `20261215125251_source_capabilities_public_source.sql:49-83`（五个定义文件按名排序的最后一个）。它读物化视图 `arena.mv_source_capabilities`（最新定义 `20261117204557_source_capabilities_refresh_index_probe.sql:35` 起）。视图里的 `metrics` 是“`trader_stats` 里该列有没有非空值”，`surfaces` 是“明细表里有没有行”。也就是说它描述的是“实际有什么”，不是“应该有什么”。

**写死在代码里的**：

| 能力信息                                         | 位置                                                                                                                                                                                                                              |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 每个适配器/来源应有的指标                        | `lib/ingest/adapters/expected-metrics.ts:36` 起（`EXPECTED_METRICS_BY_SOURCE`）和约 :85 起（`EXPECTED_METRICS`）。worker 把它单向同步到 `sources.meta.expected_metrics`（`worker/src/ingest/scheduler.ts:608-631`），源头仍是代码 |
| 交易所不提供哪些字段（页面显示“该交易所不提供”） | `lib/rankings/source-field-availability.ts:36-76`，键是公开平台名而不是 slug                                                                                                                                                      |
| 榜单字段契约、评分方法                           | `lib/metric-trust.ts:13`（`RANKING_METRICS`）、:196-200（方法 ID）                                                                                                                                                                |
| 主页字段契约                                     | `lib/ingest/profile-capture/contract.ts`，以及各适配器的 `profile-capture-contract.ts`                                                                                                                                            |
| ROI 口径标签                                     | `lib/rankings/publication/roi-basis.ts:37-39`                                                                                                                                                                                     |
| 明细翻页上限默认值                               | 各适配器内 5/10/20/25，例如 `lib/ingest/adapters/okx/index.ts:96`、`lib/ingest/adapters/toobit/index.ts:63`                                                                                                                       |
| 页面端 surfaces 种类                             | `lib/data/serving/capabilities.ts:14-20`                                                                                                                                                                                          |
| 机器人来源排除出发布                             | 写死 slug，`20261214033129_publication_score_rows_derived_proof_lateral_order.sql:135-140`                                                                                                                                        |
| “0 表示真 0 成交”的来源名单                      | 评分函数内，`20261114101514_arena_score_true_zero_trades_confidence.sql:4-10`                                                                                                                                                     |

**缺**：榜单字段和主页字段的分列声明、“有没有明细层”的声明（现在靠有没有数据反推）、预计人数范围（按窗口）、住宅代理出口、“不提供字段”入库。

**建议步骤**：

1. 给 `sources` 加声明列（或 `meta` 下受约束的键）：`board_fields`、`profile_fields`、`detail_surfaces`、`fields_not_provided`、`expected_count_min/max`（按窗口）。只加可空列，不回填。
   风险：`arena.sources` 在启动门的触发器钉表清单里（`worker/src/ingest/attempt-bound-capture-readiness.ts:897-908`）。**不能给它加触发器**。加列是否触发列契约检查未查清（:634-660 看起来只核对预期列是否存在），要在隔离库里跑 worker 侧目录查询确认。
2. 一次性把四个 TS 清单导入这些列。之后 TS 改成从表读，保留现有 parity 测试作为核对。
3. `arena_source_capabilities()` 增加“声明能力”键，页面用“声明减去实际”区分“交易所不提供”和“我们没抓到”。
   风险：该函数有 prosrc sha256 钉住（`20261215125251:39-45`），要按“校验旧体再替换”的写法做。影响公开页面缓存，按 `lib/data/serving/capabilities.ts:33-40` 的说明失败会抛错不缓存。
4. `fetch_region` 的 CHECK 增加住宅代理取值，要和 `lib/ingest/core/regions.ts:8-12` 同步改，否则会出现没人消费的队列。等真有代理接入再做。

### A2 交易员表

`arena.traders`（`20260610223752_arena_identity_and_cache.sql:12-28`）：

- 主键 `id` bigint；唯一约束 `(source_id, exchange_trader_id)`。
- `nickname`、`avatar_url_origin`、`avatar_url_mirror`、`wallet_address`、`trader_kind`（human/bot）、`bot_strategy`（martingale/grid/ai）、`first_seen_at`、`last_seen_at`、`meta`。

写入在 `lib/ingest/serving/publish.ts:316-331`：昵称、头像原链、地址每次榜单抓取用 COALESCE 更新；`first_seen_at` 不更新。

**已满足**：规格第 2 条基本全满足。逻辑主键就是“来源加交易员 ID”。

**差距**：

- 交易所的“入驻时间”没有独立列，`first_seen_at` 是 Arena 首次见到的时间。
- 上游把 human 改成 bot（或反过来）时，upsert 的 WHERE 不匹配，这一行静默不更新（`publish.ts:329-330`）。`docs/DATA_CLASSIFICATION_PLAN_2026-11-30.md:84` 已记为待加告警。
- 头像镜像见 F。

**步骤**：加可空列 `joined_at_source`，不回填，各适配器逐步填。`arena.traders` 不在启动门触发器清单里，风险低；该表设了 fillfactor 90（`20261128022326`），加列只改目录。

### A3 窗口指标表

`arena.trader_stats`（`20260610223901_arena_leaderboard_and_stats.sql:66-88`）：主键 `(trader_id, timeframe)`，timeframe 取 0/7/30/90。
列：`as_of`、`currency`、`roi`、`pnl`、`sharpe`、`mdd`、`win_rate`、`win_positions`、`total_positions`、`copier_pnl`、`copier_count`、`aum`、`volume`、`profit_share_rate`、`holding_duration_avg`、`trading_preferences`、`extras`。
后加的列：`evidence_raw_object_id`、`evidence_source_run_id`、`evidence_metrics`（`20261116205144:68-71`）；`profile_evidence_attempt_seq`、`profile_evidence_metrics`（`20261116215328:458-460`）。

| 规格要求             | 现状                                                                                                                                                                                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 每人每窗口一行当前值 | 有                                                                                                                                                                                                                                                                               |
| 历史快照             | `trader_stats` 本身没有历史。榜单头条值的历史在 `arena.leaderboard_entries`（按 `scraped_at` 月分区，每次快照一行，`20260610223901:41-53`），快照 180 天后删（`worker/src/ingest/processors/maintenance.ts:141`）。主页指标（Sharpe、回撤等）没有任何历史                        |
| 曲线                 | `arena.trader_series`，主键 `(trader_id, timeframe, metric, ts)`，月分区（:100-108）；90 天以上降采样到 `trader_series_weekly`（`lib/ingest/serving/series.ts:21-43`）                                                                                                           |
| 来自榜单还是主页     | 没有行级标记，只有按指标的证明：`evidence_metrics` 表示这些值由榜单抓取证明并指向原始载荷；`profile_evidence_metrics` 表示由某次完整主页抓取证明。触发器保证别的写入方改了值就摘掉证明（`20261116205144:25-34`）。能回答“这个值有没有榜单或主页证据”，不能回答没有证据的值从哪来 |
| 抓取时间             | `as_of` 是行级的，混写时取较旧值（`lib/ingest/serving/headline-stats-sql.ts:60-77`；`lib/ingest/serving/profile-stats-sql.ts:66-90`）。按指标的抓取时间要沿证据指针去查 `raw_objects.fetched_at`                                                                                 |
| 交易所口径           | ROI 分母只对 Arena 自算的来源有标签，放在 `public.leaderboard_ranks.roi_basis`（`20261204221302`；`lib/rankings/publication/roi-basis.ts:1-39`，目前只有 gtrade 一个标签）。窗口起止定义没有列                                                                                   |

**步骤**：

1. 先不动主表，新建只追加的 `arena.trader_stats_history`（trader_id、timeframe、observed_at、origin=board/profile/first_party/derived、各指标、证据指针），按 `observed_at` 月分区。由三条写入路径各插一行。不回填，从启用日开始积累。
   风险：写入量约等于每天主页抓取数加榜单行数，2GB 实例上要先定保留期并走现有分区保留机制。不影响公开视图，不在启动门清单里。
2. 口径入表：把 `roi_denominator`、`window_definition` 放进 A1 的来源能力表（按来源×窗口声明），不逐行存。
3. 第 1 步稳定后再做 A6 的主键改造。

### A4 明细表

定义在 `20260610224022_arena_positions_and_histories.sql`：

| 表                            | 分区                                     | 写入方式                                           | 去重键                           |
| ----------------------------- | ---------------------------------------- | -------------------------------------------------- | -------------------------------- |
| `positions_current`（:15-29） | 不分区                                   | 每次整人替换，先删后插（`publish.ts:2016-2019`）   | 主键 `(trader_id, symbol, side)` |
| `position_history`（:39-62）  | 按 `closed_at` 月分区，另有 DEFAULT 分区 | 只追加                                             | 唯一 `(closed_at, dedupe_hash)`  |
| `order_records`（:68-84）     | 按 `ts` 月分区                           | `ON CONFLICT DO NOTHING`（`publish.ts:2091-2098`） | 唯一 `(ts, dedupe_hash)`         |
| `transfer_history`（:89-104） | 按 `ts` 月分区                           | 同上（`publish.ts:2121-2128`）                     | 唯一 `(ts, dedupe_hash)`         |
| `copier_records`（:110-125）  | 按 `ts` 月分区                           | 同上                                               | 唯一 `(ts, dedupe_hash)`         |

**差距**：

- 只按时间分区，没有按交易员分区，只有 `(trader_id, ts DESC)` 索引。去重键不含 `trader_id`，靠 hash 自身唯一。
- 不是严格只追加：长尾交易员的历史 180 天后删除，近期在榜的豁免（`maintenance.ts:4-8`、:146）。
- 没有余额历史表。
- `position_history` 另有一套“已验证发布”通道，旧行未验证时读取侧不放行（`20260803100000:1-6`、`20260804042000`）。

**步骤**：现结构基本够用。请 owner 决定 180 天清理是否保留；余额历史上线后再加表。这几张表有分区子表 RLS 收敛迁移（`20260718135000`），新增分区表要照同样写法。

### A5 质量标记

**现有的标记和拦截**：

| 位置                                                                          | 做法                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 入库前，`lib/ingest/staging/validate.ts`                                      | 结构或必填不合格的行进 `arena.staging_rejects`，带原因和原始行（`lib/ingest/staging/rejects.ts:27`）。ROI 钳到 ±10000（:45-51）。回撤、胜率超出 [0,100] 置空（:52-54）。赢单数大于总单数时置空（:172-177） |
| 评分时，`markOutliers`（`lib/rankings/publication/scoring-helpers.ts:44-73`） | 置 `is_outlier`：\|ROI\|≥10000；PnL 超出来源限额；ROI 与 PnL 大幅反号；\|ROI\|>500 且 PnL 为 0                                                                                                             |
| 发布时，`lib/rankings/publication/publish-season.ts:517-590`                  | 按原因排除：outlier、incomplete_or_estimated、roi_out_of_range、pnl_out_of_range（−1 亿到 10 亿，:549）等                                                                                                  |
| `score_factors`                                                               | 例如 `small_capital`（`docs/RANK_PUBLICATION_PROTOCOL.md:145-146`）                                                                                                                                        |

**“带标记的行不发布，留着给人查”现状**：被排除的行不写入 `leaderboard_ranks`。写入类型里 `is_outlier`、`metrics_estimated` 恒为 false（`publish-season.ts:459-460`、:631-632），所以这两列在公开表里实际不承载信息。排除结果只有按原因、按来源的计数，写进任务日志（`publish-season.ts:1598`；`worker/src/publication-log.ts:1-22` 说明日志在 Redis 的任务记录和 stdout）。**被排除的是哪些人，数据库里查不到。** `pipeline_rejected_writes` 表存在（`20260407g`），但 ingest 和发布代码没有写入方，只有旧的 `lib/pipeline/validate-before-write.ts:265` 提到。

**规格 5.2 四类**：

| 类别                | 现状                                                                                                                                                                                    |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ROI 低于 −100%      | **没有规则**。只有 ±10000 的钳制和排除。Phemex 那 41% 会照常上榜                                                                                                                        |
| ROI 与 PnL 符号相反 | 只拦大额：PnL>500 且 ROI<−50，或反过来（`scoring-helpers.ts:61-62`）。其余只计数、照常排名（`score-traders.ts:638-650`）                                                                |
| 全为 0              | **不拦**。ROI=0 且 PnL=0 记为“空窗行”，给底分并上榜（`score-traders.ts:235`）。这是 11-27“全上榜”决定的结果。只有 XT 的全零占位行在解析层丢弃（`lib/ingest/adapters/xt/parsers.ts:86`） |
| 数值超上限          | 有：ROI ±10000、PnL 限额、回撤和胜率区间                                                                                                                                                |

**步骤**：

1. 新建 `arena.rank_publication_exclusions`（cohort、season、source、trader、reason、roi、pnl），发布任务把被排除的行批量插入。只追加，按代保留若干天。不影响公开视图，不在启动门清单里。
2. 阶段 3 定规则后，在 `markOutliers` 和 `publishableRow` 里加 `roi_below_minus_100`、`all_zero`、`sign_mismatch` 三个原因，各自带按来源的豁免清单，清单放 A1 的能力表。这是评分定义变更，要同步 PG17 评分函数和黄金向量。
3. “全为 0 不进榜”与 11-27 的“全上榜”直接冲突，行数会减少一半左右（`docs/data-plan-2026-11-30/03-publication-funnel.md:17`），需要 owner 明确。

### A6 第一方数据和榜单数据互相覆盖

**已确认**：

- 主键是 `(trader_id, timeframe)`（`20260610223901:87`）。
- 第一方路径：`worker/src/ingest/processors/first-party-sync.ts:358-368` 调 `publishProfile`，即 `PROFILE_STATS_UPSERT_SQL`（`lib/ingest/serving/profile-stats-sql.ts:60` 起），写 `arena.trader_stats` 的全部指标列，加 `trader_series`（fullSeries）。权益快照另写 `arena.first_party_snapshots`（:370-373）。
- 主页抓取和持仓抓取会跳过已认领的人（`lib/ingest/native-cohort.ts:158`；`worker/src/ingest/processors/tier-d-positions.ts:55`）。
- **榜单抓取不跳过**：`HEADLINE_STATS_UPSERT_SQL` 对榜上每一行执行 `roi = COALESCE(EXCLUDED.roi, 旧值)` 等（`lib/ingest/serving/headline-stats-sql.ts:79-95`）。所以已认领且仍在榜上的人，榜单值和第一方值每轮互相覆盖。
- 发布侧已经只认榜单头条值（`20261116204006_publication_score_rows_board_headline_only.sql:10-15`），所以第一方值目前进不了排名，只影响主页显示的一致性。

**改法选项**：

| 选项                                       | 做法                                                                | 代价                                                                                                                                                                                         |
| ------------------------------------------ | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ① 加 `origin` 列进主键                     | 主键改为 `(trader_id, timeframe, origin)`                           | 要重建主键（表约 40 万行以上，fillfactor 90）；所有 `ON CONFLICT (trader_id, timeframe)`、两个证据触发器、物化视图、发布读取函数、读取 RPC 都要改；读侧要定“取哪个 origin”的优先级。风险最高 |
| ② 单独的第一方表 `arena.first_party_stats` | 列同 `trader_stats`；第一方同步改写这张表；读侧对已认领的人优先读它 | 只动 first-party-sync 和主页读取 RPC，主表、发布、启动门都不碰。代价是两张同形表，展示侧多一次判断。**建议选这个**                                                                           |
| ③ 不改表，榜单 upsert 跳过已认领的人       | 在 headline upsert 加条件                                           | 改动最小，但榜单证据指针也不再写，这个人会因“缺榜单证据”掉出公开榜，除非发布侧另开第一方分支。只能当临时止血                                                                                 |
| ④ 用 A3 的历史表                           | 历史表带 origin，当前值表保持混写                                   | 解决“查得到各自的值”，不解决“当前值被覆盖”                                                                                                                                                   |

建议顺序：先做 A3 历史表（带 origin）→ 再做 ② → 最后决定第一方值是否进排名（现在不进）。

---

## B. 每来源每窗口最多发布 1,000 人

**结论**：上限是发布编排器的默认值 1000，已经可以用环境变量按季、按来源调，不需要改代码。直接取消会撞到每代 64,000 行的数据库硬约束。读取已改成分段读，写入不是瓶颈，剩下的硬限制是 64,000、全视图逐行判定的读取点、和 2GB 实例的内存。

**在哪里设**：

- 默认值：`lib/rankings/publication/publication-limits.ts:28`（`SOURCE_PUBLICATION_DEFAULT_RANK_LIMIT = 1000`）；`lib/rankings/publication/read-source-publication-bundle.ts:13`（`SOURCE_PUBLICATION_PER_ALIAS_LIMIT = 1000`）。
- 环境变量 `SOURCE_PUBLICATION_RANK_LIMITS`（JSON，可按季、按来源；`publication-limits.ts:1-24`、:100-158），单来源上限封顶 100,000（:30）。在 `publish-season.ts:1144` 解析，配置格式错则整季拒发。**生产是否设置了该变量未查清。**
- SQL 参数 `p_per_platform_limit`，按 `entry.rank <= p_per_platform_limit` 截（`20261214033129_publication_score_rows_derived_proof_lateral_order.sql:77`、:454；该函数相关文件按名排序的最后一个）。
- 每代行数：`DATABASE_MAX_ROWS_PER_GENERATION = 64_000`（`publication-limits.ts:34`），环境变量 `RANK_PUBLICATION_MAX_ROWS_PER_GENERATION` 只能调低（:162-178）。数据库侧在 claim 函数和表 CHECK 里（`20260729014500_leaderboard_rank_generation_canonical_batches.sql:412`、:442-444、:496、:895）。超过时抛 `too_many_rows`（`publish-season.ts:1580-1584`）。

**为什么设**（仓库里能找到的理由）：

- 没找到“为什么最初定 1000”的原始说明（未查清）。
- 维持它的理由在 `docs/data-plan-2026-11-30/03-publication-funnel.md`：
  - :18、:143-149：一次性读取评分包约 1.7 ms/行，客户端超时 30 秒，约 1.7 万行/季就超时。
  - :115：64,000 行硬上限。
  - :139：2GB 实例 11-30 两次内存耗尽，更多死元组和 autovacuum 是风险（#684）。
  - :121-128：榜尾大量空窗行。抽样 bitunix 7D 第 1,001 名以后 91% 是空窗，放开后“行数多 150%，有业绩的行只多 40–60%”（文档自己标注为推算）。

**取消或提高会碰到的硬限制**：

| 限制                                        | 现状                                                                                                                                                                                      | 证据                                                  |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 每代 64,000 行                              | 代码按整季所有行合计检查（`publish-season.ts:1580`），不是按分榜。11-30 的文档说“USDx 分榜后美元榜约 3.9–4.2 万，在 64,000 内”，但按现在的检查方式，美元榜加 USDx 榜合计 7.2–7.5 万仍会超 | `03-publication-funnel.md:103-117`                    |
| 评分包读取                                  | 已改成分段读，每段 3,000 行、每段 25 秒、总时限 180 秒（`read-segmented-publication-bundle.ts:50-58`；迁移 `20261130113729`）。3 万行约 10 段，按 11-30 冷缓存成本约 50 秒                | 同文件 :1-25                                          |
| 写入                                        | 每 1,000 行一批约 0.3 秒，不是瓶颈；死元组约为行数的 2 倍                                                                                                                                 | `03-publication-funnel.md:130-139`                    |
| 公开视图、站点地图、交易所页人数、idle 计数 | 全视图逐行资格判定约 0.24 ms/行，L=3,000 时 90D 约 6 秒，当时没改成读发布计数                                                                                                             | `03-publication-funnel.md:147`、:157。现状没有复核    |
| 首页 hero 计数                              | 约 100 ms，不是问题                                                                                                                                                                       | 同上 :146                                             |
| 2GB 实例                                    | 11-30 内存耗尽（#684）。`docs/postmortems/` 下没有这次事故的复盘文件，只有 5 篇更早的                                                                                                     | `03-publication-funnel.md:139`、:163                  |
| 头像镜像                                    | 只镜像公开榜前 2,000 名（最多可调到 5,000），放开后榜尾没有头像                                                                                                                           | `worker/src/ingest/processors/avatar-mirror.ts:48-49` |
| 搜索索引                                    | 未查清                                                                                                                                                                                    | —                                                     |

**全部发布是多少行/代**：

- 11-30 实测口径：在服务的来源不设上限是 7D 72,117、30D 74,877、90D 74,731 行/季，三季都超 64,000（`03-publication-funnel.md:111`）。
- 按规格第 8 节审计实测逐来源相加（每来源取最长窗口，我的加法，不是实测）：约 96,500 人/窗口，其中 bybit_mt5 32,989 和 gate_cfd 531 属于 USDx 榜，美元榜约 63,000，已贴着 64,000。
- 三季合计约 22–29 万行/轮，每 2 小时一轮。

**分步提高的建议顺序**：

1. 先让 owner 定“第 1,000 名以后的空窗行（ROI=0 且 PnL=0）要不要上榜”。这决定行数是翻 2.5 倍还是只多一半，也和规格 5.2 的“全为 0 不进榜”是同一个决定。
2. 不改代码，用环境变量先放开业绩密度高的来源和窗口，例如 `{"seasons":{"90D":{"sources":{"binance_futures":3000,"bybit":3000}}}}`。观察几轮 `stage=read/score/write` 的耗时日志和死元组。
3. 把站点地图、交易所页人数、idle 计数改成读发布计数，把头像镜像深度跟着调。
4. 默认上限调到 3,000，约 2.4–2.6 万行/季。
5. 写迁移把 64,000 改成按分榜计或直接调高。涉及 claim 函数、表 CHECK、批数上限 64，是带钉住函数体的迁移，要走单一评审通道。之后再取消上限。Hyperliquid 恢复前必须先定它的门槛，单源 4.7 万行（`03-publication-funnel.md:117`）。
6. 每一步都以 #684 内存状况为前提。

规格 9.1 的默认做法（直接取消）现在会让三季都以 `too_many_rows` 整季拒发，旧榜继续服务，不能一步到位。

---

## C. 抓取框架对照规格第 4 节

**结论**：限速、退避、熔断、榜单运行台账都有。主要差距是：

- 多个主力来源被迁到 `local`（本地 Mac）出口，和规格 4.1 直接冲突。
- 熔断只在进程内存里，没有“连续 3 轮被拦截自动暂停”。
- 被拦截的错误仍会被队列重试 3 次，台账里记成 `unknown_failure`。
- 维护任务的运行记录只在 Redis。
- 备份 workflow 被固定关闭。

### C1 网络出口

- `fetch_region` 取值 local/vps_sg/vps_jp（`20260610223356:74-75`；`lib/ingest/core/regions.ts:8-12`）。
- 含义（`lib/ingest/fetch/fetcher.ts:6-18`）：local 是本机起 Chromium；vps_sg 和 vps_jp 是连远端的 Playwright 服务（`PLAYWRIGHT_WS_SG`/`PLAYWRIGHT_WS_JP`，:179-189）。部署在 VPS 上的 worker 设 `INGEST_LOCAL_REGION=vps_sg`，把该区域当本地（:176-178）。
- 节点区分：`INGEST_REGIONS` 决定消费哪些队列（`worker/src/ingest/queues.ts:123-130`），生产必须显式设置。队列名按区域分（:36-38）。调度器把任务放进来源所属区域的队列（`worker/src/ingest/scheduler.ts:215`）。
- **差距 1**：迁移把 okx_futures、okx_spot、toobit_futures、xt_futures 定为 `local`（`20261116204359:2-17`），把 binance_futures、binance_spot 从 vps_sg 改为 `local`，理由写的是“SG 节点没在跑”和“本地 Mac 探测无地域封锁”（`20261117204948:2-18`）。这正是规格 4.1 禁止的做法。各来源在生产上现在的 `fetch_region` 未查清。
- **差距 2**：迁移里没有把任何来源指到 vps_jp，日本节点是否在用未查清。
- **差距 3**：没有住宅代理接入点。`lib/ingest/fetch/` 和 `worker/src/ingest/` 里搜不到代理配置。唯一的代理是第一方同步里 ccxt 的地域代理（`first-party-sync.ts:264-265`）。

### C2 抓取方式

`fetcher.ts:1-21` 和 `lib/ingest/fetch/capture.ts`：浏览器上下文内抓取、在同一浏览器会话里回放 JSON 接口（出口 IP 与会话一致）、`replay-capture.ts`。并发说明里写“多数来源现在是纯 HTTP”（`worker/src/ingest-worker.ts:57`）。能力表里没有“抓取方式分类”这一列。

### C3 访问频率

| 项                 | 现状                                                                                                                                                                                    | 位置                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| 请求间隔           | `sources.rate_budget_ms`，默认 2500                                                                                                                                                     | `fetcher.ts:247`                                        |
| 抖动               | [0, 间隔的一半)                                                                                                                                                                         | `lib/ingest/fetch/rate-limiter.ts:41`、:60              |
| 被拦截后退避       | 5 秒起翻倍，上限 120 秒                                                                                                                                                                 | 同上 :42-43、:70-76                                     |
| 每来源并发         | 没有“并发上限”列。靠每来源任务租约（`worker/src/ingest/source-job-lease.ts`）和浏览器 profile 单槽（`lib/ingest/fetch/profile-lanes.ts`）。按需抓取队列并发 2（`ingest-worker.ts:547`） |
| 节点并发           | `INGEST_CONCURRENCY` 默认 5，注释说 SG 设 12                                                                                                                                            | `ingest-worker.ts:52-67`、:108                          |
| 任务重试           | 3 次，指数退避从 30 秒；按需抓取 2 次，从 5 秒                                                                                                                                          | `worker/src/ingest/queues.ts:95-96`、:149-150、:166-167 |
| 榜单失败后延迟重跑 | 30 分钟后再跑，每个周期最多 3 次，只针对瞬时故障和榜单重算                                                                                                                              | `worker/src/ingest/tier-a-delayed-retry.ts:38-39`       |

与规格“同一轮最多 3 次、指数退避”基本一致。差别：最坏是 3 次队列重试乘以最多 3 次延迟重跑；间隔和抖动是全局算法，不是每来源单独的列。

### C4 被拦截时停下

- 识别：只按 HTTP 状态，401/403/429 抛 `BlockedUpstreamError`（`rate-limiter.ts:84-86`；`capture.ts:110`、:148）。**没有验证码或风控页面的内容识别**，在 fetcher、capture、replay-capture 里搜不到 captcha。
- 熔断：`lib/ingest/fetch/circuit.ts`，连续 2 次被拦截即打开（:46），冷却 10 分钟后半开（:47）。状态只在进程内存（`fetcher.ts:157-166`），重启清零，多节点不共享。
- **没有“立即停止本轮”**：处理器里没有用 `UnrecoverableError`（worker 和 lib/ingest 全无），被拦截的错误照样走 3 次队列重试。只有“延迟重跑”把被拦截排除在外（`worker/src/ingest/tier-a-retry-classifier.ts:17-18`、:53-60）。
- **没有“连续 3 轮自动暂停”**：代码里唯一的 `UPDATE arena.sources` 是同步 expected_metrics（`scheduler.ts:623`）。没有任何地方自动改 `status`。
- 告警：榜单失败按 phase 实时或进日报（`lib/ingest/alerting.ts:1-24`）。主页和持仓任务周期失败率超过 20% 且样本不少于 5 时告警（`worker/src/ingest/circuit-cycle.ts:19`、:40-52）。

### C5 调度错开

`scheduler.ts:234-296`：每来源注册 `tiera:<slug>`、`tierb:<slug>`、`tierd:<slug>`，以及可选的 `tierbs:`、`derive:`，都是按固定间隔重复。**没有偏移、错开或抖动参数**（文件内搜不到 offset、stagger）。同一来源的 7/30/90 在同一个榜单任务里顺序抓，自然错开。同一交易所的不同来源（如 binance_futures 和 binance_spot）是各自独立的调度器，间隔相同时相位取决于注册时刻。BullMQ 的固定间隔是否对齐到整点未查清。错开实际上靠优先级（:99-106）和并发槽，不是设计出来的。

### C6 运行记录入库

| 任务              | 数据库里的运行记录                                                                                                                                                                                                                                                                                                                  |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 榜单抓取 `tiera`  | 有：`arena.leaderboard_acquisition_attempts/_outcomes`（`20260722030000:96`、:181），加 `leaderboard_snapshots`                                                                                                                                                                                                                     |
| 主页抓取 `tierb`  | 部分：`arena.profile_acquisition_attempts/_outcomes`（`20261116215328:115`、:138），只对登记了主页抓取契约的来源。另有每人的游标 `arena.ingest_cursors`（`tier-b-profiles.ts:142`）。任务级的开始、结束、人数没有表                                                                                                                 |
| 序列补抓 `tierbs` | 只有每人游标（`tier-b-series.ts:202`）                                                                                                                                                                                                                                                                                              |
| 持仓 `tierd`      | 没有。只有数据本身的 `snapshot_at`                                                                                                                                                                                                                                                                                                  |
| 按需抓取 `tierc`  | 没有。结果放 Redis（`tier-c-profile.ts:181`、:210），缓存进 `arena.profile_cache`                                                                                                                                                                                                                                                   |
| 派生榜 `derive`   | 有证据表 `arena.derived_leaderboard_evidence`（`20261128211446:170`），不是运行记录                                                                                                                                                                                                                                                 |
| 第一方同步        | 只在授权行上记最近一次结果（`first-party-sync.ts:399-405` 的 `markSync`）                                                                                                                                                                                                                                                           |
| 全部 `maint:*`    | **确认只在 Redis**：键 `arena:ingest:maint-last:<job>:<role>`（`worker/src/ingest/maintenance-standby.ts:102-103`、:157），加 BullMQ 自己的任务记录（保留 24 小时或 500 条，`queues.ts:97`）。涉及 housekeeping、freshness、daily-digest、account-purge、flash-news、grant-expiry、onchain-enrich、avatar-mirror、moderation-expiry |
| 评分发布          | 有：`arena.leaderboard_rank_publications` 等；但排除明细只在日志（见 A5）                                                                                                                                                                                                                                                           |

**`unknown_failure` 在哪一步丢掉错误信息**：

- `worker/src/ingest/processors/tier-a-leaderboard.ts:2091-2092`：进入抓取阶段前把原因预设为 `unknown_failure`。
- `captureLeaderboard` 抛出的错误只要不是 `LeaderboardCaptureUpstreamError`，就原样上抛（:152-161）。
- catch 块 :2421-2431 收尾时只传 `failureStage` 和预设的 `reasonCode`，没有按错误类型映射，也没有把错误文本传进去。
- 结果表没有错误文本列，只有 `failure_stage` 和 `reason_code` 两个枚举（`20260722030000:299-333`）。
- 原因码 `upstream_blocked` 在类型里定义了（`lib/ingest/acquisition-attempts.ts:85`），但全代码没有写入方；`upstream_http_error` 只在已捕获响应的路径写（同文件 :777）。
- 错误文本只进了 `console.error`（:2441）和 BullMQ 的失败原因（Redis）。

修法：在 :2421 之前按错误类型（`BlockedUpstreamError`、`CircuitOpenError`、超时）映射原因码，并给结果表加一个截断的 `error_detail` 文本列。注意结果表在启动门触发器清单里（`attempt-bound-capture-readiness.ts:904-905`），收尾函数 `finish_leaderboard_acquisition_attempt` 是钉住的函数体，改动要连同启动门期望值一起发布。

### C7 备份

- `.github/workflows/backup-db.yml`：每日 15:30 UTC 的定时还在，但 job 写死 `if: ${{ false }}`（:33）。头部说明（:14-18）：main 没有可执行的分支保护，定时任务不应拿到数据库和 R2 凭据，所以全部停用；并写明该产物“尚未通过恢复演练，不能标记成完整灾备恢复点”（:5-6）。
- 脚本：`scripts/maintenance/backup-to-r2.mjs`、`restore-from-r2.mjs`、`backup-critical-tier.mjs`、`backup-restore-contract.mjs` 及测试。`docs/BACKUP_CRITICAL_TIER.md:1-13` 说明关键层备份只含 auth 和 public 的不可重建数据（约 100 MB），手动运行，不是全库灾备。
- 备份新鲜度哨兵在 `openclaw-sentinels.yml`，同样写死 false（:44、:101、:125、:147、:169、:194、:221）。
- 与规格 4.7 的差距：仓库内没有任何启用中的自动备份，也没有定期恢复验证。本地 Mac 的 crontab 备份是否在跑、Supabase 托管备份是否开启都未查清。

### C8 单点

- **确认**：`maint:flash-news` 的 `standby: false`（`maintenance-standby.ts:43-56`），只在 local 队列注册。
- 主备机制（同文件 :1-21、:119-165）：local 队列是主调度器；每个备用区域（目前只有 `vps_sg`，:26）注册一份 `<id>:<region>` 的副本。副本运行前读 Redis 里主任务最近成功的时间，主任务超过 1.5 倍周期没跑才接管，并发接管告警。
- 快讯没有备份节点的理由（注释 :46-50）：侧栏快讯过期不值得跨区接管；SG 上的旧版本不认识这个任务会当未知任务拒绝；第二个节点只会让外部 RSS 请求翻倍。
- 同样只在本地、没有备份的还有：grant-expiry、onchain-enrich、avatar-mirror、moderation-expiry（:57-99）。其中 moderation-expiry 是唯一解除到期封禁的写入方（:91-93），单点后果比快讯重。

---

## D. 频率要求对照调度现状

**结论**：名单层节奏符合。指标层是“只抓每榜前 N，默认 300”，不是“全部在榜的人每天一次”，也没有“前 200 每 6 小时”这一档。明细层的四条都有对应机制，但页数上限写在各适配器里，数值不统一。人数核对有 10% 阈值，但比的是自己的滚动中位数，不是规格第 8 节的人工预计人数。

| 规格                             | 现状                                                                                                                                                                                                                                                                             | 差距                                                                                                                                                                                       |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 名单层每 2–5 小时                | `cadence_tier_a` 默认 5 小时（`20260610223356:71`）；小榜已改 2 小时（`20261215020055:94-96`）。调度按该列注册（`scheduler.ts:237-241`）                                                                                                                                         | 基本符合。`count-check.ts:140-141` 提到最慢的是 12 小时。各来源生产值未查清                                                                                                                |
| 指标层：在榜每天一次             | 主页抓取只抓 `rank <= deep_profile_topn` 的人（`lib/ingest/native-cohort.ts:156-157`），默认 300（`20260610223356:61`）。周期 `cadence_tier_b` 默认 18 小时。每次只抓“超过半个周期没抓”的人，每块 10 分钟让出、续跑（`tier-b-profiles.ts:708-733`），失败 3 次等下一窗口（:157） | **前 N 名以外的在榜交易员不按时抓主页指标**，只靠按需抓取。派生窗口的榜（MEXC、BTCC、OKX）来自主页数据，所以也只覆盖前 N 名，和规格 1.4“所有人三个窗口补齐”有差距                          |
| 前 N=200 每 6 小时               | 没有这一档，只有一个 N 和一个周期                                                                                                                                                                                                                                                | 需要两档：可用 `cadence_tier_b` 作前 N 档，另加“全榜每天一次”的慢档                                                                                                                        |
| 曲线                             | 前 N 名随主页抓取写全量曲线（`tier-b-profiles.ts:980`）。N 以外到 `meta.series_backfill_topn` 的人由 `tierbs` 慢速补，每 30 分钟一批、默认 150 人、每次 2 分钟预算（`scheduler.ts:266-279`；`tier-b-series.ts:49`、:262）。榜单自带的曲线随榜单写                                | 轮一遍的时间取决于带宽大小，各来源配置未查清                                                                                                                                               |
| 明细：按需抓                     | 有：按需抓取队列，页面触发，单飞，优先级高（`tier-c-profile.ts:1-12`）。缓存用 `profile_cache_ttl`，默认 6 小时                                                                                                                                                                  | 符合                                                                                                                                                                                       |
| 明细：前 N 定时                  | 持仓：`positions_topn` 默认 100，`cadence_tier_d` 默认 2 小时（`tier-d-positions.ts:1-7`、:42-58）。历史、成交、划转随主页抓取，同一批人（`tier-b-profiles.ts:1-7`）                                                                                                             | 符合                                                                                                                                                                                       |
| 每人每次 20 页上限，超出下轮续抓 | 有页数上限和续抓：到上限抛 `HistoryPageCapReachedError`，记到 `arena.trader_history_continuation`，后续每次再往回走一个页数预算（`lib/ingest/core/history-page-cap.ts:1-27`；`lib/ingest/core/history-continuation.ts:1-30`）                                                    | 上限不是统一的 20：各适配器默认 5/10/20/25，可用 `meta.history_max_pages` 覆盖。续抓只支持成交和划转，部分适配器标为不支持（同文件 :45-49）。跟单者上限 100 页（`history-page-cap.ts:33`） |
| 历史只追加                       | 写入是 `ON CONFLICT DO NOTHING` 加前向游标（`publish.ts:2091-2128`）                                                                                                                                                                                                             | 抓取侧符合；存储侧长尾 180 天清理（见 A4）                                                                                                                                                 |

**人数核对**（`lib/ingest/staging/count-check.ts`；调用在 `lib/ingest/serving/publish.ts:590-608`）：

- 基线：最近 7 次通过的独立抓取周期的中位数，要有至少 3 次（:446-482）。不足 3 次时用已采纳的水平，再不行才用 `sources.expected_count`。
- 阈值：滚动基线 ±10%（`ROLLING_DEVIATION_PCT`，:175）；用 `expected_count` 兜底时 ±30%（`BOOTSTRAP_DEVIATION_PCT`，:174）；基线不超过 25 人的小榜，增长 3 人以内或 30% 以内也放行（:33-35、:68-76）；0 行永不通过（:57-63）。
- 水平迁移：连续 3 次一致的新水平（彼此相差 10% 以内、7 天内）可以被采纳。向上自动；向下需要“翻页穷尽证明”或“交易所报告的总数”，否则要人工在 `meta.count_shift_ack.<窗口>` 确认（:124-141、:118-123）。
- 不通过时：快照照记（`count_check_passed=false`、`baseline_used`、`expected_count`），榜单行不发布，上一次通过的继续服务，任务失败并走告警（`tier-a-leaderboard.ts:1389-1397`）。

与规格“和第 8 节预计人数比，偏差超过 10% 不发布”的差别：

1. 比的是系统自己的滚动中位数，不是人工预计人数。人工数只在冷启动用，而且放宽到 30%。
2. `expected_count` 是单值，不分窗口；规格要的是范围，每月人工更新。
3. 基线会跟着持续的变化走，所以“一路缓慢下降”不会触发。规格里 bitget_futures 8 天从 1,433 降到 1,174 就是这种情况。
4. 现机制能挡住单次截断，这一点比固定数字更稳。

建议保留滚动基线作为短期闸门，另加一道“对人工预计范围”的慢闸门，只告警、不拦发布，等第 8 节对账完成再决定是否拦。

---

## E. 准确性确认对照现状

**结论**：5.3 有代码但只打日志；5.4 有手动工具和三次结果，不是每日自动、不落库；5.5 没有对应的流程文件。

| 规格                                                 | 现状                                                                                                                                                                                                                                                                                                                                                                                                        | 状态                                                              |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 5.3 榜单与主页互相核对（每天抽样，差异超 1% 记下来） | 主页抓取时比较榜单 ROI 和主页 ROI：只比 ROI，不比 PnL；容差 5%；两次抓取相隔超过 30 分钟就不比（`lib/ingest/staging/validate.ts:209-232`）。结果只是任务返回值里的计数和 `console.warn`（`tier-b-profiles.ts:964-972`），不落库                                                                                                                                                                             | 在跑，但只有日志；阈值和范围都与规格不同                          |
| 5.4 每日自动抽查，结果入表，/status 展示 7 天一致率  | 工具是 `scripts/qa/accuracy-spot-check.ts`（加 `-core.mjs` 和测试），手动运行。已有三次结果：12-05、12-15、12-16（`docs/accuracy-spot-check/*.json`、`docs/ACCURACY_SPOT_CHECK.md`）。CI 只跑它的单元测试（`.github/workflows/ci.yml:435`）。没有调度，不写数据库。展示用的数字是手工抄进常量的（`lib/rankings/accuracy-spot-check-summary.ts:1-12`，日期还是 12-15），注释说给方法论页用                   | 只有工具和手动结果。/status 是否展示未查清（`app/` 不在本次范围） |
| 5.4 的最近结果                                       | 第三次：逐人部分 102 个比对，ROI 严格一致 64%、不一致 7.8%，文档自己写“未达标”；整榜比对 5 个来源约 94% 严格一致。bybit、lbank、phemex、btcc 无法核对（`docs/ACCURACY_SPOT_CHECK.md:10-12`、:33、:47-55）                                                                                                                                                                                                   | —                                                                 |
| 5.5 每月人工抽查 20 人                               | 仓库里没找到对应的流程或记录                                                                                                                                                                                                                                                                                                                                                                                | 没有                                                              |
| 其他相关机制                                         | 新鲜度哨兵每 30 分钟，在跑且有 SG 备份（`worker/src/ingest/processors/freshness-sentinel.ts:1-6`；`maintenance-standby.ts:31`）。`arena.trust_scorecard_daily` 加管理面板（`20260710103004:1-17`），靠夜间脚本落表，脚本是否在跑未查清。`arena.metric_completeness_daily`（`20260718140000`）。GitHub 上的哨兵和健康监控 workflow 全部写死 false（`openclaw-sentinels.yml:44` 等；`health-monitor.yml:23`） | 部分在跑，部分停用                                                |

要补的：一张抽查结果表（来源、交易员、窗口、字段、库里值、交易所值、判定、时间）；把现有脚本包成 worker 的维护任务（每来源每天 5 人）；/status 读这张表。脚本本身已具备抽样、限流（请求上限 600）、数据龄判定，可直接复用。

---

## F. 第 2.5 节和第 6 节的数据层条目

**结论**：品类四个取值已完全符合。头像镜像有实现，但默认关闭、只覆盖公开榜前 2,000 名、镜像后不再检查变化。机器人没有单独的榜，现有的 `rank_board` 是按计价货币分的。

| 项               | 现状                                                                                                                                                                                                                                                                                                                  | 差距                                                                                                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 头像镜像是否启用 | 需要 `AVATAR_MIRROR_ENABLED=1` 才动（`worker/src/ingest/processors/avatar-mirror.ts:25-27`）。生产是否设置未查清；注释提到 12-05 有过第一次生产运行（`lib/ingest/avatar-mirror-policy.ts:26-27`）                                                                                                                     | —                                                                                                                                                                                                   |
| 存哪             | Supabase Storage 桶 `trader-avatars`，公开地址写回 `arena.traders.avatar_url_mirror`（`avatar-mirror.ts:1-6`、:45）。网站只渲染镜像，没有镜像显示首字母                                                                                                                                                               | 符合“链接失效仍显示镜像”                                                                                                                                                                            |
| 多久检查         | 每小时一次，每次最多 200 个，只处理公开榜前 2,000 名里还没有镜像的（:46-49；`maintenance-standby.ts:83-88`）。**已有镜像的人不会再被选中**（`avatar-mirror.ts:21-23`）；失败 24 小时后重试                                                                                                                            | 没有“每周检查头像有没有变”。只在本地节点跑，没有备份。下载域名是精确白名单（`avatar-mirror-policy.ts:19-63`），不在名单的交易所头像不会镜像                                                         |
| 交易员类型       | `arena.traders.trader_kind`（human/bot）、`bot_strategy`（martingale/grid/ai）（`20260610223752:20-23`）；来源级 `trader_kind_scope`                                                                                                                                                                                  | Bitget 机器人的“现货/合约”靠两个来源区分，符合规格 7.7                                                                                                                                              |
| 机器人榜是否分开 | `rank_board` 只有 NULL/usd/usdx，是按计价货币分榜（`lib/rankings/rank-board.ts:1-21`；`20261130114329`）。Bitget 两个机器人来源在发布 SQL 里被整体排除（`20261214033129:135-140`）。其他来源里标成机器人的行与真人同榜、带类型字段（`publish-season.ts:630`；`docs/DATA_CLASSIFICATION_PLAN_2026-11-30.md:81`、:116） | 没有单独的机器人榜。11-30 的规划里“同榜带徽章”和“单独机器人榜”是并列选项，新规格 1.3 明确要单独一榜，需要 owner 确认以新规格为准。实现上可以沿用分榜机制加一个 `bot` 榜，要动 rerank 函数和读侧过滤 |
| 品类             | `product_type` CHECK 为 spot/futures/cfd/onchain（`20260610223356:48-49`）                                                                                                                                                                                                                                            | 符合                                                                                                                                                                                                |
| 缺失不能写成 0   | 解析层原则是缺失写 NULL（`20260610223901:62-63`；多处注释，例如 `lib/ingest/adapters/okx/parsers.ts:12`、`toobit/parsers.ts:35`、`xt/parsers.ts:287`）。已知的 0 相关情况见下                                                                                                                                         | —                                                                                                                                                                                                   |

**已知的“0 与缺失”情况**（文档和注释里写明的）：

1. **交易次数**：评分函数注释写明有些来源用 0 表示“未提供”，评分时当作未知处理；只有 gmx、gtrade、hyperliquid 的 0 是真 0（`20261114101514_arena_score_true_zero_trades_confidence.sql:4-10`）。也就是说库里存在把“未提供”存成 0 的交易次数，名单在评分函数里，不在能力表里。
2. **胜率**：blofin 在没有成交的窗口上报 "0"，解析器已改为保留 NULL（`lib/ingest/adapters/blofin/parsers.ts:122`、:244）；bitget 同理（`lib/ingest/adapters/bitget/profile-capture-contract.ts:51`）。
3. **回撤**：gate CFD 的 `max_drawdown` 整个样本都是 "0"，含义没确认，解析器不当回撤用（`lib/ingest/adapters/gate/parsers.ts:111`、:329；`lib/ingest/adapters/expected-metrics.ts:51-54`）。历史数据清理见 `20261125183157_clear_gate_cfd_unverified_mdd.sql`。
4. **ROI=0 且 PnL=0 的空窗行**：公开榜一半以上是这种行（`docs/data-plan-2026-11-30/03-publication-funnel.md:17`）。按现规则它是“窗口内没交易的真 0”，不是缺失（`lib/rankings/publication/score-traders.ts:225-236`）。XT 96% 为 0 是否属于“缺失被写成 0”，规格说等阶段 3 结论，这里未查清。
5. **站内关注数**：公开的 `followers` 是 Arena 站内关注数，没有时填 0（`docs/SOURCE_FIELD_MATRIX.md:44`），不是交易所字段。
6. **“该交易所不提供”的提示**：依据是写死的清单（`lib/rankings/source-field-availability.ts:36-76`），没登记的平台一律不显示该提示（:78-85）。

---

## 未查清

1. 生产上各来源实际的 `fetch_region`、`cadence_tier_a/b/d`、`deep_profile_topn`、`positions_topn`、`expected_count`、`meta.*`（没连库；迁移多为“仅生成”）。
2. 生产 worker 的环境变量：`SOURCE_PUBLICATION_RANK_LIMITS`、`AVATAR_MIRROR_ENABLED`、`INGEST_REGIONS`、`INGEST_CONCURRENCY`、`INGEST_FAST_LANE`。
3. 日本 VPS 是否有 worker 在跑、是否有来源指到 vps_jp；SG 节点现在是否在跑（`20261117204948` 写的是当时没在跑）。
4. 本地 Mac 的出口是否经过 VPN 或代理。
5. 1,000 上限最初为什么定为 1000 的原始说明。
6. 搜索索引在放开上限后的影响；站点地图、交易所页人数现在是否已改成读发布计数（`app/` 不在范围，只有 11-30 文档的旧状态）。
7. BullMQ 固定间隔调度的相位是否对齐，即同间隔的来源是否会同一分钟触发。
8. 给 `arena.sources` 加列是否会让启动门的列契约检查失败（看代码只核对预期列，需在隔离库实跑确认）；启动门是否还钉了 `sources` 的 CHECK 约束。
9. /status 页面现在展示什么；`trust-scorecard-snapshot.mjs` 夜间脚本是否在跑。
10. 本地 Mac 的备份 crontab 和 Supabase 托管备份的状态。
11. 规格引用的 `docs/audit/Arena_audit_data_v1.md` 在这个 worktree 的 `docs/audit/` 下不存在（只有 phase4A 的两个文件和 `phase4a/` 目录），审计原始读数没能核对。
12. XT 96% 行为 0 的原因。
13. 11-30 那次内存耗尽在 `docs/postmortems/` 下没有复盘文件，只在 `docs/data-plan-2026-11-30/` 里被引用。
