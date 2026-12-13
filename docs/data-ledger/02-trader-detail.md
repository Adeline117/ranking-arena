# 台账 B：交易员详情与围绕单个交易员的功能（issue #955）

代码基线：仓库（main，2a5c9e279）。只读代码；没有访问生产库、没有发网络请求。凡是“生产里是否如此”的判断都只依据仓库里的迁移与 `lib/supabase/database.types.ts`，已标「疑似」。
本文件由两部分合成：A 部分（详情页、traders/trader/compare 接口、ID 形态、分数同源）与 B 部分（认领/关注/自选/收藏/避雷/提醒/跟单/账户连接）。混乱点编号 T 开头属于 A，S 开头属于 B。

## 〇、先说结论：详情页今天实际能显示什么

详情页有两条并存的渲染路径，由 `arena.sources.serving_mode`（RPC `arena_serving_sources`，`lib/constants/serving-cutover.ts:49`）按来源决定：

- **serving 路径**（`page.tsx:679-916`）：身份来自 `arena_resolve_trader`，头部数字来自 `public_ranked_leaderboard`。
- **legacy 路径**（`page.tsx:933-1089`）：身份来自 `trader_sources` 等旧表，头部数字同样来自 `public_ranked_leaderboard`。

两条路径下，**真正有数据的只有**：昵称/头像、排名、Arena Score 与三项子分、ROI、PnL、胜率、最大回撤（全部来自同一张视图 `public_ranked_leaderboard`）、相似交易员、以及 serving 来源的当前持仓 / 订单 / 划转 / 跟单聚合（`arena_records_page`、`arena_copier_aggregate`）。

**其余全部是空的**：权益曲线、日收益、回撤图、夏普/索提诺等指标格、资产偏好、持仓时长分布、交易统计、历史仓位、排名走势、百分位、链上洞察。原因不是没数据，而是 2026-08-17 的封存（`7300c7913`）一直没解：serving 路径用本地常量空投影代替 `/core`（`useServingTabData.ts:87-89,115-117`），legacy 路径所有调用方都传 `publicProfileHistoryQuarantine: true`。界面统一显示“核验中”。

## 一、功能台账表

### A. 详情页元素

| 功能/页面元素                                                     | 前端取数                                                                                                                                             | 接口                                             | 数据函数                                                                                                                                       | 表/视图/RPC                                                                                                                                          | 写入方                                                                                                                                 | 状态                                                                    |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------- | ---- |
| 身份解析（URL → 哪个交易员）                                      | 服务端 `page.tsx:247 resolveIdentity` → `profile-identity.ts`                                                                                        | 无（SSR）                                        | serving：`resolveServingTraderOutcome`（`lib/data/serving/resolve.ts:62`）；legacy：`resolveTrader`（`lib/data/trader/queries.ts:1233`）       | serving：RPC `arena_resolve_trader` → `arena.traders`+`arena.sources`；legacy：`trader_sources` → `public_ranked_leaderboard` → `trader_profiles_v2` | `arena.traders`：worker（`lib/ingest/serving/publish.ts`、`profile-identity-sql.ts`）；`trader_sources`：全仓找不到身份写入方（见 T3） | 在用；两套并存，serving 命中优先                                        |
| 昵称                                                              | `TraderHeader`（`TraderProfileClient.tsx:1568`）                                                                                                     | SSR；切换账户时 `/api/traders/{id}/first-screen` | `getPublicFirstScreen`（`first-screen.ts:241`）                                                                                                | `arena_first_screen.nickname`（`arena.traders`）；legacy：`trader_sources.handle` → `trader_profiles_v2.display_name`                                | worker；legacy 无人写                                                                                                                  | 在用                                                                    |
| 头像                                                              | `TraderHeader`、迷你头部（`TraderProfileClient.tsx:1537`）                                                                                           | 同上                                             | `getTraderAvatarSrc`（`lib/utils/avatar.ts:514`）、`avatarSrc`（`lib/utils/avatar-proxy.ts`）                                                  | `arena.traders.avatar_mirror_url / avatar_origin_url`；legacy：`trader_sources.avatar_url`                                                           | origin：worker；**mirror：全仓无写入方**（见 T11）                                                                                     | 在用但大面积回退为渐变首字母；`/api/avatar`、`/api/cdn-proxy` 为 410    |
| 排名（含 USDx 分榜标记）                                          | 头部副标题、`TraderHeadlineMetrics`                                                                                                                  | SSR                                              | `fetchPublicProfileRankingRows`（`lib/data/trader/public-profile-ranking.ts:162`）→ `overlayPublicFirstScreenRanking`（`first-screen.ts:122`） | 视图 `public_ranked_leaderboard`（底表 `leaderboard_ranks`）                                                                                         | 评分发布：`lib/rankings/publication/publish-season.ts:710`，由 `worker/src/index.ts` 调用                                              | 在用；与榜单同源                                                        |
| Arena Score（当前周期）                                           | `TraderHeadlineMetrics`（`:1640`）、`TraderServerSummary`                                                                                            | SSR                                              | `getCurrentPublicServingScores`（`page.tsx:345`）；legacy：`getTraderDetail` → `mapLeaderboardRow`                                             | `public_ranked_leaderboard.arena_score`（V4 百分位分）                                                                                               | `score-traders.ts:436-530`                                                                                                             | 在用；与榜单同源；闲置窗口或读取失败时不显示                            |
| 三项子分（盈利/风控/执行）                                        | `ScoreBreakdownSection`（经 `OverviewPerformanceCard`）                                                                                              | SSR                                              | `applyServingScoresToPerformance`（`legacy-adapter.ts:278`）                                                                                   | `public_ranked_leaderboard.profitability_score / risk_control_score / execution_score`                                                               | `score-traders.ts:516-521`                                                                                                             | 在用；字段命名三代并存（见 T4）                                         |
| ROI / PnL（7D/30D/90D）                                           | `TraderHeadlineMetrics`；周期切换 `useTraderPeriodSync` + `header-period.ts`                                                                         | SSR                                              | `overlayPublicFirstScreenRanking`（headlineRoi/headlinePnl）；`publishedPnlMoney`（`first-screen.ts:48`）                                      | `public_ranked_leaderboard.roi / pnl / pnl_currency`                                                                                                 | 评分发布                                                                                                                               | 在用；PnL 没有已核验结算币种时显示“—”                                   |
| 胜率 / 最大回撤                                                   | 同上                                                                                                                                                 | SSR                                              | `withPublishedRiskMetrics`（`first-screen.ts:66`）：用发布值覆盖交易所原始值                                                                   | `public_ranked_leaderboard.win_rate / max_drawdown / win_rate_basis`                                                                                 | 评分发布                                                                                                                               | 在用                                                                    |
| 夏普/索提诺/卡玛/盈亏比等指标格                                   | `MetricGrid`、`MetricBadgesGrid`、`AdvancedMetricsCard`                                                                                              | 无请求（本地空投影）                             | `quarantinedPublicCoreModules`（`core-quarantine.ts:8`）                                                                                       | 本应读 RPC `arena_core_modules`（`arena.trader_stats`）                                                                                              | worker 在写（`headline-stats-sql.ts`、`profile-stats-sql.ts`）                                                                         | **被隔离**：有数据不显示                                                |
| 权益曲线 / 日收益 / 回撤图 / 盈亏日历                             | `OverviewTab`、`StatsTab`、`EquityCurveSection`                                                                                                      | 无请求                                           | 同上；legacy 分支读 `trader_equity_curve` 但不可达                                                                                             | `arena.trader_series`；旧表 `trader_equity_curve`                                                                                                    | `lib/ingest/serving/series.ts`；旧表由未调度的 cron 写                                                                                 | **被隔离**；`/api/traders/[handle]/equity`、`/indicators` 恒空          |
| 资产偏好 / 持仓时长分布 / 能力雷达 / 信号标签 / 跟单卡 / 元信息条 | `AssetPreference`、`HoldingDistribution`、`AbilityRadar`、`SignalChips`、`CopyTradingCard`、`TraderMetaStrip`（`TraderProfileClient.tsx:1781-1869`） | 无请求                                           | 读 `servingTab.metaExtras`，恒为 `{}`                                                                                                          | 本应来自 `arena_core_modules.extras`                                                                                                                 | worker                                                                                                                                 | **被隔离**：组件挂载但恒不渲染                                          |
| 当前持仓                                                          | `PortfolioTab` ← `useServingTabData.ts:98` ← `useTraderRecords`                                                                                      | `GET /api/traders/{id}/records?kind=positions`   | `getRecordsPage`（`records.ts:332`）                                                                                                           | RPC `arena_records_page` → `arena.positions_current`                                                                                                 | `lib/ingest/serving/publish.ts`                                                                                                        | 在用（仅 serving 且来源能力表声明有该面）                               |
| 历史仓位                                                          | `PortfolioTab`、`StatsTab`                                                                                                                           | `…/records?kind=position_history`                | `requestTierC`（`tier-c.ts:101`）→ `recordsPageFromTierC`                                                                                      | 热数据不返回（`records/route.ts:132`），只走 Tier-C 队列预览；需环境变量 `REDIS_URL`                                                                 | DB 函数 `arena.publish_verified_position_history`                                                                                      | 半隔离：没有 `REDIS_URL` 时恒为 pending/空（疑似，见 T10）              |
| 订单 / 划转 / 跟单人聚合                                          | `ServingRecordsSection`（`:1898`）、`RecentActivityCard`                                                                                             | `…/records?kind=orders                           | transfers                                                                                                                                      | copiers`                                                                                                                                             | `getRecordsPage`、`getCopierAggregate`（`records.ts:376`）                                                                             | `arena.order_records`、`arena.transfer_history`、`arena.copier_records` | `publish.ts`；跟单走 `arena.publish_copier_snapshot*` | 在用 |
| 相似交易员                                                        | `OverviewTab` ← `serverSimilarTraders`（`page.tsx:799`）                                                                                             | SSR                                              | `fetchSimilarTraders`（`lib/data/trader/similar.ts:39`）                                                                                       | `public_ranked_leaderboard`                                                                                                                          | 评分发布                                                                                                                               | 在用                                                                    |
| 排名走势小图                                                      | `RankSparkline`（`TraderProfileClient.tsx:1619`）、`RankTrendSparkline`（头部徽章）                                                                  | `GET /api/trader/rank-history`                   | 无                                                                                                                                             | 无                                                                                                                                                   | 无                                                                                                                                     | **空壳**：接口恒返回 `history: []`（见 T8）                             |
| 跨所百分位徽章                                                    | `CrossExchangePercentileBadge`                                                                                                                       | `/api/hero-stats`                                | 用排名 ÷ 总数现算                                                                                                                              | 榜单总数                                                                                                                                             | —                                                                                                                                      | 在用；与 `/api/traders/[handle]/percentile`（恒 null）无关              |
| 徽章                                                              | `BadgeDisplay.tsx:112`                                                                                                                               | `GET /api/traders/{handle}/badges`               | `calculateBadges`；缓存 `getOrSetWithLock`                                                                                                     | `public_ranked_leaderboard`、`user_profiles`；用 legacy 解析器                                                                                       | 评分发布                                                                                                                               | 在用；serving 独有的交易员可能解析不到（疑似，见 T3）                   |
| Arena 关注数（头部副标题）                                        | `TraderHeader.tsx:226-227`                                                                                                                           | SSR                                              | serving：`servingToTraderProfile` 不设 `followers`；legacy：`primaryData.followers`                                                            | `leaderboard_ranks.followers`（发布时用 `count_trader_account_followers` 改写为站内关注数）                                                          | 评分发布                                                                                                                               | serving 路径下恒不显示（见 T5）                                         |
| 更新时间                                                          | 头部 `lastUpdated`（`TraderProfileClient.tsx:1195`）                                                                                                 | SSR                                              | `resolveHeaderDataTime`                                                                                                                        | serving：榜单抓取时间 `provenance.asOf`；legacy：`leaderboard_source_freshness.source_as_of`                                                         | worker / 评分发布                                                                                                                      | 在用；与榜单行的口径不同（见 T14）                                      |
| 数据来源标签（Tracked / Verified）                                | `DataProvenanceBadge`（`:1760`）                                                                                                                     | SSR                                              | `getVerifiedTraderKeys`（`lib/data/verified-traders.ts:27`）                                                                                   | 无：函数恒返回空集                                                                                                                                   | 无                                                                                                                                     | 恒为 “Tracked”（见 T13）                                                |
| 认领徽章 / 认领资料                                               | `TraderHeaderBadges`、`VerifiedTraderEditor`                                                                                                         | `GET /api/traders/claim/status`                  | 路由内直查                                                                                                                                     | `verified_traders`                                                                                                                                   | 认领审核 RPC                                                                                                                           | 在用（详见 B 部分）                                                     |
| 机器人头部卡                                                      | `BotHeaderCard` ← `useBotHeader`                                                                                                                     | `GET /api/traders/{id}/bot`                      | `getBotHeader`（`bot-header.ts:26`）                                                                                                           | RPC `arena_bot_header`                                                                                                                               | worker                                                                                                                                 | 只在 `?threetab=0` 逃生口面板里渲染（见 T15）                           |
| 多账户切换 / 聚合                                                 | `LinkedAccountTabs.tsx:93`、`useLinkedAccounts.ts:78`                                                                                                | `/first-screen`、`/api/traders/aggregate`        | `getAggregatedStats`、`findUserByTrader`（`linked-traders.ts:436,458`）                                                                        | `user_linked_traders`（回退 `trader_links`）、`public_ranked_leaderboard`                                                                            | 认领审核 RPC                                                                                                                           | 在用                                                                    |
| 链上洞察 + 即看即算                                               | `OnchainInsights` ← `useOnchainEnrichTrigger`                                                                                                        | `POST /api/trader/onchain-enrich`                | 无                                                                                                                                             | 无                                                                                                                                                   | 无                                                                                                                                     | 接口硬编码 410，web3 来源每次进页仍会发请求（见 T9）                    |
| 对比页                                                            | `ComparePageClient.tsx:348`                                                                                                                          | `GET /api/compare`                               | `resolveTrader` + `fetchPublicProfileRankingRows`                                                                                              | `public_ranked_leaderboard`；身份走 legacy 解析器                                                                                                    | 评分发布                                                                                                                               | 在用；分数与详情页同源                                                  |
| 第二个交易员视图 `/u/[handle]`                                    | `TraderProfileView`、`useUserProfile`                                                                                                                | `/api/users/[handle]/full`                       | `lib/data/trader/public-full-profile.ts:105`                                                                                                   | `trader_sources`、`public_ranked_leaderboard`                                                                                                        | —                                                                                                                                      | 在用；与 `/trader/[handle]` 重复一套（见 T16）                          |

### B. 认领 / 关注 / 自选 / 收藏 / 避雷 / 提醒 / 跟单 / 账户连接

| 功能                       | 前端取数                                                                                                                                           | 接口                                                                                          | 数据函数                                                                                                                                        | 表/视图/RPC                                                                                                                                                           | 写入方                                                                             | 状态                                                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 关注交易员（按钮）         | `app/components/ui/TraderFollowButton.tsx:127,170,345`（由 `TraderHeaderActions.tsx:234` 传 traderId+source）                                      | `GET/POST /api/follow`                                                                        | 路由内直查                                                                                                                                      | `trader_follows(user_id, trader_id, source)`；读 `subscriptions`、`verified_traders`（通知认领人）                                                                    | 接口自身（`follow/route.ts:140-142`）；DB 触发器 `trader_follows_enforce_cap` 限额 | 在用                                                                                                                 |
| 关注列表页                 | `following/FollowingPageClient.tsx:292`；对比页也读 `compare/ComparePageClient.tsx:236`                                                            | `GET /api/following`                                                                          | `fetchFollowingCandidates`、`materializeFollowingItems`（`following/route.ts:311,379`）                                                         | `trader_follows` + `user_follows` + `user_profiles` + 视图 `public_ranked_leaderboard`（固定 90D）；Redis `following:v4:candidates:{userId}`                          | 关注边由 `/api/follow`、`/api/users/follow` 写；指标来自榜单发布                   | 在用；`roi_7d/roi_30d` 恒为 null                                                                                     |
| 取消关注（列表页）         | `FollowingPageClient.tsx:250-256`                                                                                                                  | 交易员走 `/api/follow`，用户走 `/api/users/follow`                                            | 同上                                                                                                                                            | 同上                                                                                                                                                                  | 接口自身                                                                           | 在用                                                                                                                 |
| 自选（星标按钮、首页右栏） | `lib/hooks/useWatchlist.ts:28`（React Query）                                                                                                      | `GET/POST/DELETE /api/watchlist`                                                              | `enrichWatchlistWithPublicRankings`（`watchlist/route.ts:131`）                                                                                 | `trader_watchlist(user_id, source, source_trader_id, handle)` + `public_ranked_leaderboard`（90D）                                                                    | 接口自身                                                                           | 在用；表缺失时返回 503（见 S6）                                                                                      |
| 自选页                     | `watchlist/WatchlistClient.tsx:129,170`（自己 fetch，不用 hook）                                                                                   | 同上                                                                                          | 同上                                                                                                                                            | 同上                                                                                                                                                                  | 同上                                                                               | 在用；与 hook 两套缓存                                                                                               |
| 收藏页 `/favorites`        | `favorites/FavoritesPageClient.tsx:200,269,370`、`[folderId]/page.tsx:116-313`                                                                     | `/api/bookmark-folders/**`、`/api/posts/{id}/bookmark`                                        | 不在本范围                                                                                                                                      | `bookmark_folders`、`post_bookmarks`（帖子收藏）                                                                                                                      | 帖子接口                                                                           | 在用；与交易员无关                                                                                                   |
| 合集 collections           | 无前端调用方                                                                                                                                       | `/api/collections/**`                                                                         | `lib/collections/atomic.ts`                                                                                                                     | `user_collections`、`collection_items(item_type ∈ post/activity)`；RPC `ensure_default_collections`、`mutate_user_collection_atomic`、`mutate_collection_item_atomic` | 接口自身                                                                           | 无人调用（仅 e2e 探一次 GET）                                                                                        |
| 提醒铃铛 / 提醒配置        | `AlertBellButton.tsx:96-100,118`、`alerts/AlertConfig.tsx:165,317,407,477,537`、`TraderAlertsManager.tsx:163,230`、`useHasSavedTraderAlerts.ts:33` | `GET/POST/DELETE /api/trader-alerts`                                                          | 路由内直查                                                                                                                                      | `trader_alerts(user_id, trader_id, source, …阈值列)`                                                                                                                  | POST 恒 503，现无写入方                                                            | 隔离：只能列出/删除旧行                                                                                              |
| 提醒触发历史               | `AlertConfig.tsx:345`                                                                                                                              | `GET /api/alerts`                                                                             | 路由内直查                                                                                                                                      | `alert_history`                                                                                                                                                       | 全仓无写入方                                                                       | 隔离 + 无人写                                                                                                        |
| 提醒评估与投递引擎         | 无                                                                                                                                                 | `/api/cron/check-trader-alerts`（410 墓碑）                                                   | `lib/alerts/run-trader-alerts.ts:338`、`trader-alert-engine.ts`、`trader-alert-delivery.ts`                                                     | `trader_alerts`、`trader_alert_states`、`trader_alert_deliveries`、RPC `finalize_trader_alert_delivery`、`public_ranked_leaderboard`                                  | 无（引擎无生产调用方）                                                             | 死代码（仅测试引用）                                                                                                 |
| 认领：状态查询（按钮）     | `ClaimTraderButton.tsx:61`                                                                                                                         | `GET /api/traders/claim`                                                                      | `getUserClaimForTrader`、`getVerifiedTrader`（`lib/data/trader-claims.ts:310,288`）                                                             | `trader_claims`、`verified_traders`、`user_linked_traders`                                                                                                            | 见下                                                                               | 在用                                                                                                                 |
| 认领：钱包签名提交         | `claim/components/DexVerifyForm.tsx:50,117`                                                                                                        | `POST /api/traders/claim/wallet-challenge` → `POST /api/traders/claim`                        | `createWalletClaimChallenge`、`verifyWalletOwnership`（`lib/services/wallet-verification.ts:170,356`）、`submitClaim`（`trader-claims.ts:409`） | `wallet_claim_challenges`；RPC `submit_trader_claim_v2` → `trader_claims`                                                                                             | 接口经 RPC                                                                         | 在用；仅钱包类来源（Hyperliquid/GMX 等），CEX 一律 unsupported（`lib/constants/trader-claim-platforms.ts:16,45-51`） |
| 认领：人工审核             | `admin/components/TraderClaimsTab.tsx:177`                                                                                                         | `POST /api/traders/claim/review`                                                              | `reviewClaim`→`activateClaim`（`trader-claims.ts:440,506`）                                                                                     | RPC `activate_trader_claim_v2` 写 `verified_traders` + `user_linked_traders`（迁移 `20260803214000:1702,1748`）；`reject_trader_claim_v2`                             | 管理员经 RPC                                                                       | 在用                                                                                                                 |
| 认领：公开认证状态         | `TraderProfileClient.tsx:985`                                                                                                                      | `GET /api/traders/claim/status`                                                               | 路由内直查                                                                                                                                      | `verified_traders`                                                                                                                                                    | 同上                                                                               | 在用                                                                                                                 |
| 认领：编辑认证资料         | `VerifiedTraderEditor.tsx:194`                                                                                                                     | `PUT /api/traders/claim/profile`                                                              | `updateVerifiedTrader`（`trader-claims.ts:552`）                                                                                                | `verified_traders`                                                                                                                                                    | 接口自身                                                                           | 在用                                                                                                                 |
| 认证资料（重复接口）       | 无                                                                                                                                                 | `GET/PUT /api/traders/verified`                                                               | `getVerifiedTrader`、`getVerifiedTraderLinks`、`updateVerifiedTrader`                                                                           | `verified_traders`                                                                                                                                                    | 接口自身                                                                           | 无人调用                                                                                                             |
| 已关联账户管理             | `claim/page.tsx:59`、`settings/components/TraderLinksSection.tsx:154,272,310,375`                                                                  | `GET/PATCH/DELETE /api/traders/linked`                                                        | 路由内；`invalidateLinkedTraderCache`                                                                                                           | `user_linked_traders`；RPC `set_primary_linked_trader_v2`、`update_linked_trader_metadata_v1`、`unlink_linked_trader_v2`                                              | 接口经 RPC                                                                         | 在用；`stats` 恒为 null（`linked/route.ts:154`）                                                                     |
| 详情页多账户切换           | `LinkedAccountTabs.tsx:93`（切换时取 first-screen）、`LinkedAccountStatus` 只显示加载/错误                                                         | `/api/traders/[handle]`、`/api/traders/aggregate`                                             | `getLinkedTraders`、`getAggregatedStats`、`findUserByTrader`（`lib/data/linked-traders.ts:285,436,458`）                                        | `user_linked_traders`，回退读已退役 `trader_links`（`:329,486`）；`public_ranked_leaderboard`                                                                         | 同认领                                                                             | 在用（主接口归父任务）                                                                                               |
| 账户连接（API Key 绑定）   | `exchange/auth/api-key/page.tsx:120`                                                                                                               | `POST /api/trader/authorize`                                                                  | `bindApiKey`（`lib/services/api-key-binder.ts:125`）                                                                                            | RPC `bind_trader_account_connection_v1` 同时写 `trader_authorizations` 与 `user_exchange_connections`                                                                 | 接口经 RPC                                                                         | 在用；GET/DELETE 无调用方                                                                                            |
| 账户连接列表 / 同步 / 断开 | `components/exchange/ExchangeConnection.tsx:94,216,273`、`settings/components/ExchangeBindingBanner.tsx:56`                                        | `GET /api/exchange/connections`、`POST /api/exchange/sync`、`DELETE /api/exchange/disconnect` | `disconnectApiKey`（`api-key-binder.ts:276`）                                                                                                   | `user_exchange_connections`；RPC `revoke_trader_account_connection_v1`                                                                                                | 接口自身                                                                           | 在用；sync 的统计只返回不落库（`exchange/sync/route.ts:150-152`）                                                    |
| 交易所 OAuth 回调页        | `exchange/auth/callback/page.tsx:52`                                                                                                               | `POST /api/exchange/oauth/callback`                                                           | —                                                                                                                                               | —                                                                                                                                                                     | —                                                                                  | 墓碑 410，但页面仍在并调用                                                                                           |
| 旧组合页 `/portfolio`      | `portfolio/page.tsx:42,102`                                                                                                                        | `GET/DELETE /api/portfolio`                                                                   | 路由内                                                                                                                                          | `user_portfolios`；RPC `delete_legacy_portfolio_v1`                                                                                                                   | 无新增写入（POST 410）                                                             | 隔离：只做旧连接清理                                                                                                 |
| 组合建议                   | 无                                                                                                                                                 | `GET /api/portfolio/suggestions`                                                              | `getLeaderboard`、`generateAllPortfolioSuggestions`                                                                                             | 榜单（90D，usd 榜）+ `subscriptions`                                                                                                                                  | —                                                                                  | 无人调用                                                                                                             |
| 跟单配置 / 日志            | 无                                                                                                                                                 | `/api/copy-trade/config`、`/api/copy-trade/logs`                                              | 路由内直查                                                                                                                                      | `copy_trade_configs(user_id, trader_id, exchange, settings, active)`、`copy_trade_logs`                                                                               | config 由接口写；logs 全仓无写入方                                                 | 无人调用 + logs 无人写                                                                                               |
| 跟单模拟器                 | `tabs/OverviewTab.tsx:356-364` 传入权益曲线                                                                                                        | 无                                                                                            | 纯前端计算（`CopyTradeSimulator.tsx:16-40`）                                                                                                    | 无                                                                                                                                                                    | —                                                                                  | 在用；依赖权益曲线（接口现为隔离，归父任务）                                                                         |
| 避雷榜                     | 无                                                                                                                                                 | `GET/POST /api/avoid-list`                                                                    | `lib/data/avoid-list.ts:77-359`                                                                                                                 | `avoid_votes(user_id, trader_id, source, …)`、视图 `trader_avoid_scores`、`public_ranked_leaderboard`                                                                 | 接口自身                                                                           | 无人调用（仅 e2e）                                                                                                   |
| 保存筛选条件               | `components/home/useRankingFilters.ts:876,909`                                                                                                     | `POST/DELETE /api/saved-filters`（GET/PUT 无调用）                                            | 路由内直查                                                                                                                                      | `saved_filters`、`subscriptions`                                                                                                                                      | 接口自身                                                                           | 半残：写了读不回（见 S1）                                                                                            |
| 链上认证徽章               | `OnChainBadge.tsx:4-16`（占位，不取数）                                                                                                            | `GET/POST /api/attestation/mint`、`/api/attestation/[uid]`                                    | 路由内                                                                                                                                          | `trader_attestations`                                                                                                                                                 | 无（POST 503）                                                                     | 无人调用 + 无人写                                                                                                    |

## 二、接口清单

### A. traders / trader / compare 等

| 接口                                               | 前端调用方                                                                   | 读写的库对象                                                                                                                                                                               | 状态                                        |
| -------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| `GET /api/traders`（913 行）                       | `useTraderData.ts:673`（首页榜单）                                           | 读 `public_ranked_leaderboard`、`leaderboard_source_freshness`、`public_ranked_leaderboard_source_evidence`；RPC `arena_avatar_mirrors`；`verified_traders`；共享缓存 `getOrSetWithLock`   | 在用（榜单主接口，细节归榜单台账）          |
| `GET /api/traders/[handle]`                        | `TraderProfileClient.tsx:472,810`（仅 legacy 来源与关联账户回退）            | legacy 解析器三表 + `public_ranked_leaderboard` + `trader_sources`/`trader_profiles_v2`/`leaderboard_source_freshness`；`include=claim` 读 `verified_traders`；`include=rank_history` 恒空 | 在用；3 秒超时按 404 返回（`route.ts:225`） |
| `GET /api/traders/[handle]/first-screen`           | `TraderProfileClient.tsx:416,695`、`LinkedAccountTabs.tsx:93`                | RPC `arena_resolve_trader`、`arena_first_screen`、`arena_source_capabilities`；`public_ranked_leaderboard`                                                                                 | 在用                                        |
| `GET /api/traders/[handle]/records`                | `lib/hooks/useTraderRecords.ts:43`                                           | RPC `arena_records_page`、`arena_copier_aggregate`；Tier-C 队列（BullMQ + Redis）                                                                                                          | 在用；`position_history` 只走队列           |
| `GET /api/traders/[handle]/core`                   | 无（`useTraderCore` 无人调用；仅 `scripts/qa/render-coverage-check.mjs:52`） | 无                                                                                                                                                                                         | 隔离：恒返回空投影                          |
| `GET /api/traders/[handle]/equity`                 | 无（仅 e2e 契约测试）                                                        | 无                                                                                                                                                                                         | 隔离：恒空                                  |
| `GET /api/traders/[handle]/indicators`             | 无                                                                           | 无                                                                                                                                                                                         | 隔离：恒空                                  |
| `GET /api/traders/[handle]/positions`              | 无（仅 e2e）                                                                 | 无                                                                                                                                                                                         | 隔离：恒空                                  |
| `GET /api/traders/[handle]/full`                   | 无                                                                           | 同 `[handle]` 主接口                                                                                                                                                                       | 无人调用（112 行活代码）                    |
| `GET /api/traders/[handle]/percentile`             | 无                                                                           | 读 `subscriptions`；返回值恒为 null                                                                                                                                                        | 无人调用 + 空壳（还要求 Pro）               |
| `GET /api/traders/[handle]/badges`                 | `BadgeDisplay.tsx:112`                                                       | `public_ranked_leaderboard`、`user_profiles`                                                                                                                                               | 在用                                        |
| `GET /api/traders/[handle]/bot`                    | `useBotHeader.ts:24`（仅逃生口面板）                                         | RPC `arena_bot_header`                                                                                                                                                                     | 实际只在 `?threetab=0` 时被调用             |
| `GET /api/traders/aggregate`                       | `useLinkedAccounts.ts:78`                                                    | `user_linked_traders`、`trader_links`、`public_ranked_leaderboard`                                                                                                                         | 在用                                        |
| `GET /api/traders/idle-count`                      | `IdleWindowTail.tsx:33`（首页）                                              | `public_ranked_leaderboard`                                                                                                                                                                | 在用                                        |
| `POST /api/traders/sparklines`                     | 无                                                                           | 无                                                                                                                                                                                         | 空壳：恒返回 `{}`                           |
| `GET /api/trader/rank-history`                     | `TraderProfileClient.tsx:1050`、`RankTrendSparkline.tsx:47`                  | 无                                                                                                                                                                                         | 空壳：恒返回空数组，仍被调用                |
| `GET /api/trader/[platform]/[trader_key]`          | 无（只有测试按文件路径引用）                                                 | `trader_profiles_v2`、`trader_sources`、`leaderboard_source_freshness`、`public_ranked_leaderboard`                                                                                        | 无人调用（257 行活代码）                    |
| `GET /api/trader/[platform]/[trader_key]/history`  | 无                                                                           | 无                                                                                                                                                                                         | 隔离：恒空                                  |
| `POST /api/trader/[platform]/[trader_key]/refresh` | 无                                                                           | 无                                                                                                                                                                                         | 墓碑 410                                    |
| `POST /api/trader/onchain-enrich`                  | `useOnchainEnrichTrigger.ts:64`                                              | 无                                                                                                                                                                                         | 墓碑 410，仍被调用                          |
| `GET /api/compare`                                 | `ComparePageClient.tsx:348`（经 `lib/compare/identity.ts:40`）               | legacy 解析器 + `public_ranked_leaderboard`                                                                                                                                                | 在用（需登录；限免期间不要求 Pro）          |
| `GET /api/avatar`、`GET /api/cdn-proxy`            | 无（`avatarSrc` 遇到旧代理路径直接换占位图）                                 | 无                                                                                                                                                                                         | 墓碑 410                                    |
| `GET /api/proxy/phemex`                            | 无                                                                           | 无                                                                                                                                                                                         | 墓碑：401/410                               |
| `GET /api/export/rankings`                         | 无                                                                           | 无                                                                                                                                                                                         | 墓碑：401/410                               |

### B. 认领 / 关注 / 提醒 / 账户连接等

| 接口                                                                            | 前端调用方                                                                 | 读写对象                                                                                 | 状态                                            |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `GET/POST /api/follow`                                                          | TraderFollowButton、FollowingPageClient                                    | 读写 `trader_follows`；读 `subscriptions`、`verified_traders`                            | 在用                                            |
| `GET /api/following`                                                            | FollowingPageClient、ComparePageClient                                     | 读 `trader_follows`、`user_follows`、`user_profiles`、`public_ranked_leaderboard`        | 在用                                            |
| `GET/POST/DELETE /api/watchlist`                                                | useWatchlist、WatchlistClient                                              | 读写 `trader_watchlist`；读 `public_ranked_leaderboard`                                  | 在用                                            |
| `GET/POST/DELETE /api/trader-alerts`                                            | AlertBellButton、AlertConfig、TraderAlertsManager、useHasSavedTraderAlerts | 读/删 `trader_alerts`                                                                    | 隔离（POST 503）                                |
| `GET /api/alerts`                                                               | AlertConfig:345                                                            | 读 `alert_history`                                                                       | 隔离；表无人写                                  |
| `GET/POST /api/avoid-list`                                                      | 无（仅 e2e）                                                               | 读写 `avoid_votes`；读 `trader_avoid_scores`                                             | 无人调用，但可写                                |
| `GET/POST /api/collections`、`/[id]`、`/[id]/items`                             | 无（仅 e2e）                                                               | `user_collections`、`collection_items` + 3 个 RPC                                        | 无人调用                                        |
| `GET/POST/DELETE /api/copy-trade/config`                                        | 无                                                                         | 读写 `copy_trade_configs`                                                                | 无人调用，但可写                                |
| `GET /api/copy-trade/logs`                                                      | 无                                                                         | 读 `copy_trade_logs`                                                                     | 无人调用；表无人写                              |
| `GET/DELETE /api/portfolio`                                                     | portfolio/page.tsx                                                         | 读 `user_portfolios`；RPC 删除                                                           | 隔离（清理用）                                  |
| `POST /api/portfolio`、`/sync`、`GET /snapshots`、`/positions`、`/[address]`    | 无                                                                         | —                                                                                        | 墓碑 410                                        |
| `GET /api/portfolio/suggestions`                                                | 无                                                                         | 榜单 + `subscriptions`                                                                   | 无人调用                                        |
| `GET /api/exchange/connections`                                                 | ExchangeConnection、ExchangeBindingBanner                                  | 读 `user_exchange_connections`                                                           | 在用                                            |
| `POST /api/exchange/sync`                                                       | ExchangeConnection:216                                                     | 读写 `user_exchange_connections`（仅同步状态）                                           | 在用                                            |
| `DELETE /api/exchange/disconnect`                                               | ExchangeConnection:273                                                     | RPC `revoke_trader_account_connection_v1`                                                | 在用                                            |
| `POST /api/exchange/oauth/callback`                                             | exchange/auth/callback/page.tsx:52                                         | —                                                                                        | 墓碑 410，仍被调用                              |
| `/api/exchange/connect`、`verify-ownership`、`oauth/authorize`、`oauth/refresh` | 无                                                                         | —                                                                                        | 墓碑 410                                        |
| `POST /api/trader/authorize`                                                    | exchange/auth/api-key/page.tsx:120                                         | RPC `bind_trader_account_connection_v1`                                                  | 在用                                            |
| `GET/DELETE /api/trader/authorize`                                              | 无                                                                         | 读 `trader_authorizations`；RPC 撤销                                                     | 无人调用                                        |
| `/api/trader/bind-api-key`、`bind-wallet`、`sync`、`/api/traders/link`          | 无                                                                         | —                                                                                        | 墓碑 410                                        |
| `GET/POST /api/traders/claim`                                                   | ClaimTraderButton、DexVerifyForm                                           | `trader_claims`、`verified_traders`、`user_linked_traders`；RPC `submit_trader_claim_v2` | 在用                                            |
| `POST /api/traders/claim/wallet-challenge`                                      | DexVerifyForm:50                                                           | `wallet_claim_challenges`                                                                | 在用                                            |
| `GET /api/traders/claim/status`                                                 | TraderProfileClient:985                                                    | 读 `verified_traders`                                                                    | 在用                                            |
| `PUT /api/traders/claim/profile`                                                | VerifiedTraderEditor:194                                                   | 写 `verified_traders`                                                                    | 在用                                            |
| `POST /api/traders/claim/review`                                                | admin TraderClaimsTab:177                                                  | RPC activate/reject                                                                      | 在用                                            |
| `POST /api/traders/claim/verify-wallet`                                         | 无（仅 e2e）                                                               | —                                                                                        | 墓碑 410                                        |
| `GET/PATCH/DELETE /api/traders/linked`                                          | claim/page.tsx、TraderLinksSection                                         | `user_linked_traders` + 3 个 RPC                                                         | 在用                                            |
| `GET/PUT /api/traders/verified`                                                 | 无                                                                         | `verified_traders`                                                                       | 无人调用（与 claim/status、claim/profile 重复） |
| `POST/DELETE /api/saved-filters`                                                | useRankingFilters                                                          | 读写 `saved_filters`                                                                     | 在用（有缺陷）                                  |
| `GET/PUT /api/saved-filters`                                                    | 无                                                                         | 读写 `saved_filters`                                                                     | 无人调用                                        |
| `GET/POST /api/attestation/mint`、`GET /api/attestation/[uid]`                  | 无                                                                         | 读 `trader_attestations`                                                                 | 无人调用；POST 503、[uid] 410                   |

## 三、混乱点清单

### A 部分（T 编号）

**T1（P1）详情页正文整体被 8 月的封存挡住，而入库和数据库函数一直在维护。**

- 现象：serving 来源的指标格、权益曲线、资产偏好、元信息条等约 10 个组件永远收到空对象；legacy 来源的统计、持仓、曲线同样被清空。用户只看到“核验中”。与此同时 worker 仍在写 `arena.trader_stats` / `arena.trader_series`，`arena_core_modules` 在 11-29 还专门做过一次修复（#657），采集开关也已在 11-16 打开。读侧没人接。
- 证据：`lib/data/serving/core-quarantine.ts:8-22`；`app/(app)/trader/[handle]/hooks/useServingTabData.ts:11-16,87-89,115-117`；`app/api/traders/[handle]/core/route.ts`（恒返回空投影）；`TraderProfileClient.tsx:1291-1295`；`lib/ingest/v1-execution-publication.ts:15`（已为 true）；`supabase/migrations/20261129221307_core_modules_board_backed_freshness.sql:1-40`；`lib/data/serving/core.ts:1-8`（该 RPC 唯一读者只取一个整数）。
- 根源解法：owner 定一次——要么按 11-29 迁移里“榜单背书”的口径把 `/core` 解封并接回 `useTraderCore`，要么承认正文不做，删掉这十来个恒空组件和 legacy 分支。现在是两头都占着。
- 改动：解封为中（读侧已有 hook 与适配器）；删除为中。

**T2（P1，疑似）来源名有三套，详情页用的那套和其它页面不一样，关注/自选/提醒/认领状态可能对不上。**

- 现象：同一来源有 arena 内部名（如 `blofin_futures`、`gate_futures`、`bitunix_futures`）、公开榜单名（`blofin`、`gateio`、`bitunix`，来自 `arena.sources.meta.legacy_platform`）、以及 `SOURCE_ALIASES` 第三张映射表。详情页把内部名传给关注按钮、自选按钮、提醒铃铛和认领状态查询；榜单、关注页、自选页、认领搜索用公开名。这些接口全是按 `source` 精确匹配，没有任何别名归一。结果：在详情页加的自选存成内部名，自选页拿它去公开榜单里查不到，显示成“未上榜”；从搜索认领的记录存公开名，详情页用内部名查不到认证徽章。
- 证据：`page.tsx:759-762`（`source` 用内部名，公开名只放进 `source_aliases`）；`TraderProfileClient.tsx:1117-1119,1578`；`TraderHeaderActions.tsx:236,248,288,296`；`app/api/traders/claim/status/route.ts:38-39`；`app/api/watchlist/route.ts:146-153`；`lib/identity/claimed-trader.ts:24-27`；`lib/data/trader/mappers.ts:81-119`；别名存在的说明见 `first-screen.ts:247-251`、`TraderProfileClient.tsx:430-439`、`page.tsx:658-662`。
- 不确定处：内部名≠公开名的来源到底有几个，需要 `arena.sources` 的真实数据。
- 根源解法：定一个对外唯一的来源名（公开名），在写入接口入口统一归一；详情页对外一律传公开名，内部名只用于 arena RPC。
- 改动：中；存量数据需一次性改名迁移。

**T3（P1）两套身份解析器并存，旧的那套依赖一张没人写的表。**

- 现象：详情页、first-screen、records、bot 用 `arena_resolve_trader`；对比、徽章、百分位、`/full`、搜索、分享卡、`/u/[handle]` 用旧解析器，第一步查 `trader_sources`。全仓找不到向 `trader_sources` 写身份的代码：唯一的 upsert 在 `lib/pipeline/storage.ts:92`，这个文件没有任何导入方；最后一次批量写入是 4 月的回填迁移。`trader_profiles_v2` 的写入方是未调度的 cron。新上线的交易员只能靠旧解析器第二步（公开榜单）被找到，未上榜的 serving 交易员在对比/徽章里解析不到（疑似）。旧解析器查询出错时只写日志然后当“找不到”继续。
- 证据：`lib/data/trader/queries.ts:1233,1381-1399,1462`；`lib/data/serving/resolve.ts:62`；`lib/pipeline/storage.ts:92`（无导入方）；`supabase/migrations/20260416162636_backfill_trader_sources_from_leaderboard_ranks.sql:23`；`app/api/cron/generate-profiles/route.ts:175`；调用方：`app/api/compare/route.ts:9`、`traders/[handle]/badges/route.ts:4`、`percentile/route.ts:16`、`full/route.ts:19`。
- 根源解法：所有入口统一走一个解析函数（arena 解析器 + 公开榜单兜底），`trader_sources` 只留作历史。
- 改动：中到大。

**T4（P1）Arena Score 的说明、字段名、接口字段分属三代，互相对不上。**

- 现象：项目说明写的是“收益分 0–60 + 盈亏分 0–40 再乘系数”；实际发布和排序用的是 V4 百分位分，旧分数另存 `arena_score_v3` 备用。三项子分列 `profitability_score / risk_control_score / execution_score` 现在是 0–100 的百分位，但映射层仍把它们叫 `returnScore`、`pnlScore`，注释写“0–40”。对比接口对外返回 `return_score`（实为盈利维度）以及恒为 null 的 `drawdown_score`、`stability_score`。
- 证据：`CLAUDE.md:253-262`；`lib/rankings/publication/score-traders.ts:45-47,359-361,436-440,516-521`；`lib/data/trader/mappers.ts:172-175`；`app/api/compare/route.ts:106-108`；`app/components/trader/OverviewPerformanceCard.tsx:133,159,187`；`lib/utils/arena-score.ts`（1096 行，V3/V4 同文件）。
- 好消息：详情页、榜单、搜索、对比的分数都读同一列 `public_ranked_leaderboard.arena_score`，不存在“两处分数不同源”。
- 根源解法：更新说明文档；映射层删掉旧别名；对比接口去掉恒空字段。
- 改动：小到中。

**T5（P2）serving 来源的详情页永远不显示 Arena 关注数。**

- 现象：头部读 `traderProfile.followers`，serving 适配器只填 `copiers` 不填 `followers`，头部默认 0 且 0 不显示。榜单行的 `followers` 是站内关注数，两处因此不一致。单独的计数函数 `getTraderArenaFollowersCount` 只有死代码和测试在用。
- 证据：`lib/data/serving/legacy-adapter.ts:190-202`；`TraderProfileClient.tsx:1577`；`app/components/trader/TraderHeader.tsx:105,226-227`；`score-traders.ts:407`；`lib/data/trader-followers.ts:8`。
- 根源解法：first-screen 的公开榜单覆盖层顺带带出 `followers`，适配器填上。
- 改动：小。

**T6（P2）数据层有三层同名模块，其中一层只剩测试在用。**

- 现象：`lib/data/trader.ts` + `trader-queries.ts`（660 行）+ `trader-utils.ts`（225 行）+ `trader-followers.ts` 的函数没有任何生产调用方，只被当作类型来源和测试对象。`getTraderDetail` 里 5 个旧表查询（`trader_equity_curve`、`trader_asset_breakdown`、`trader_stats_detail`、`trader_portfolio`、`trader_position_summary`）不可达，因为 4 个调用方全部传了隔离参数；注释说“对比接口还在用”，但对比接口并不调用它。`mapV1Snapshot`、`mapV2Snapshot`、`useTraderPositionsRealtime`、`useTraderCore`（只被借用一个常量）、`ShareRankCardButtons`、`lib/pipeline/storage.ts` 均无调用方。
- 证据：全仓 grep `getTraderByHandle|getTraderPerformance|getTraderStats|getTraderPortfolio|getTraderFeed|getSimilarTraders|findTraderAcrossSources` 只命中自身与测试；`lib/data/trader/queries.ts:321-336,523-605`；调用方 `page.tsx:144-147`、`traders/[handle]/route.ts:209-212`、`full/route.ts:78-81`、`app/api/v3/route.ts:402-405`；`lib/data/trader/mappers.ts:217,254`。
- 根源解法：类型搬到一个纯类型文件，其余删除；`getTraderDetail` 去掉隔离参数和死分支。
- 改动：中（删除为主，测试要跟着删）。

**T7（P2）范围内的 trader/traders 接口一半是墓碑、空壳或无人调用。**

- 现象：`app/api/trader` 与 `app/api/traders` 下共 33 个路由，14 个是 410 或恒空（bind-api-key、bind-wallet、sync、onchain-enrich、refresh、history、rank-history、link、claim/verify-wallet、core、equity、indicators、positions、sparklines），另有 3 个活代码无前端调用（`/api/trader/[platform]/[trader_key]` 257 行、`/full` 112 行、`/percentile`）。其中 `rank-history`、`onchain-enrich` 还在被前端调用。
- 证据：见第二节接口清单逐行。
- 根源解法：无调用的直接删；有调用的空壳先摘掉前端调用再删。
- 改动：小（纯删除，约 1500 行）。

**T8（P2）排名走势有两个组件、一个恒空的接口。**

- 现象：详情页自己取一次 7 天走势，头部徽章里的 `RankTrendSparkline` 再取一次 30 天走势，两者都打 `/api/trader/rank-history`，该接口恒返回空数组。每次进详情页白发 1–2 个请求，小图永不出现。
- 证据：`app/api/trader/rank-history/route.ts:21-29`；`TraderProfileClient.tsx:1044-1064,1611-1619`；`app/components/trader/RankTrendSparkline.tsx:46-47`。
- 根源解法：在有可发布的排名历史之前，两处都不取数；之后只留一个组件。
- 改动：小。

**T9（P2）web3 来源的详情页每次都向一个 410 接口发 POST。**

- 现象：触发钩子靠采集开关判断要不要发请求，开关 11-16 已打开；但接口本身硬编码返回 410。又因为 extras 恒空，钩子永远认为“还没有链上数据”。结果是来源名含 `solana` 或 `_bsc` 的交易员每次打开都发一次必败请求，链上洞察区拿到 failed 状态。钩子顶部注释说“不会发请求”，已过期。
- 证据：`app/(app)/trader/[handle]/hooks/useOnchainEnrichTrigger.ts:5-9,19-21,34,44,64-76`；`app/api/trader/onchain-enrich/route.ts`（恒 410）；`lib/ingest/v1-execution-publication.ts:15`。
- 根源解法：接口与钩子用同一个开关；或在链上洞察恢复前把钩子摘掉。
- 改动：小。

**T10（P2）出错、超时、没数据在界面上是同一个样子。**

- 现象与证据：
  - `/api/traders/[handle]` 3 秒超时按 404 “找不到交易员”返回（`route.ts:223-226`）。
  - 旧解析器两处查询出错只写日志，随后返回 null（`queries.ts:1392-1399,1461-1466`）。
  - `arena_first_screen` 出错返回 null，页面合成一个空的 first-screen 继续渲染，头部所有数字变“—”（`first-screen.ts:192-197`；`page.tsx:718-732`）。
  - 分数读取 2 秒超时返回空数组，分数与子分不显示（`page.tsx:693-704`）。
  - 来源能力表 2 秒超时返回 `{}`，持仓/订单等记录面全部不请求（`page.tsx:326-335`；`useServingTabData.ts:103,110`）。
  - Tier-C 队列没有 `REDIS_URL` 时静默返回 null，历史仓位恒为 pending（`tier-c.ts:60-61`）；项目记忆记载生产已不再使用 Upstash，生产是否配置了 `REDIS_URL` 未核对（疑似）。
  - “交易所不提供”与“被隔离”也没有区分：指标格对两者都是不渲染。
- 根源解法：每个头部数字带一个状态（已发布 / 未上榜 / 来源不提供 / 读取失败），界面按状态显示不同文案；超时返回 503 而不是 404。`public_ranked_leaderboard` 读取已经有 `rankingVisibilityReason`，可以沿用到其它读取。
- 改动：中。

**T11（P2）头像：镜像列没人写，白名单有两套，兜底样式有两种。**

- 现象：全仓没有任何代码写 `avatar_mirror_url`（与 #951 “镜像已停”一致），但解析、first-screen、榜单、侧栏、首屏数据都还在读它，`/api/traders` 每次还额外调一次 `arena_avatar_mirrors`。可直连域名白名单有两份（`avatar-proxy.ts` 的 `DIRECT_DOMAINS` 与 `avatar.ts` 的 `DIRECT_LOAD_DOMAINS` + `PROXY_REQUIRED_DOMAINS`）。同一个“加载不了的头像”，走 `avatarSrc` 得到灰色人形占位图，走 `getTraderAvatarUrl` 得到 null 再变成渐变首字母。凡是需要代理的交易所 CDN 头像现在一律不显示。
- 证据：grep `avatar_mirror_url` 在 `worker/`、`lib/ingest/`、`scripts/`、`app/api/cron/` 无写入；`lib/data/avatar-mirrors.ts:85`；`lib/utils/avatar-proxy.ts:21,60-89`；`lib/utils/avatar.ts:230,252,303-311,451-500,514-530`；`app/api/avatar/route.ts`（410）。
- 根源解法：定一条头像规则（镜像恢复，或彻底放弃镜像只留直连白名单 + 首字母），合并成一个函数、一份白名单、一种兜底。
- 改动：中。

**T12（P2）交易员身份键和详情页链接到处手写。**

- 现象：具名的身份键函数有 6 个、5 种编码（`platform:id` 小写、`source|id`、`JSON[id,source]`、`JSON[source,id]` 两个、`JSON[platform,traderKey]`）；另有约 80 处手写模板，分隔符有 `:`、`|`、`/`、`-`、`\u0000`。详情页链接有统一函数 `traderCanonicalPath`，但只有 10 处用，28 处手写；其中有用昵称而非 ID 的（`app/(app)/following/identity.ts:30`、`app/api/cron/weekly-digest/personalization.ts:108`、`app/api/search/route.ts:131` 的回退），也有不带 `platform` 的（`app/components/Providers/CapacitorProvider.tsx:85`、`lib/services/push-notification.ts:435`、`app/api/cron/broadcast-trader-events/notification-identity.ts:2`）。同一 ID 在多个来源都存在，不带 `platform` 可能落到别人页面或 404。
- 证据：`lib/data/verified-traders.ts:12`、`lib/data/claimed-trader-badges.ts:19`、`lib/data/trader-utils.ts:20`、`lib/compare/identity.ts:21`、`lib/data/linked-traders.ts:128`、`lib/data/trader/queries.ts:1279`；`lib/seo/trader-url.ts:20`。
- 根源解法：一个 `traderKey()`、一个 `traderHref()`，加 lint 规则禁止手写 `/trader/${`。
- 改动：中（机械替换）。

**T13（P2）“已验证”有两个含义，其中一个永远为假。**

- 现象：`is_verified_data` 指“数字来自用户绑定的只读 API”，判断函数被改成恒返回空集，所以详情页的来源标签永远是 “Tracked”；`isVerifiedTrader` 指“主页已被认领”，读 `verified_traders`。两者在同一个页面相邻出现，词都是 verified。恒空函数在详情页、first-screen 接口、榜单接口、首屏数据里每次请求仍被调用。
- 证据：`lib/data/verified-traders.ts:1-8,27-32`；`page.tsx:692,772-774,951,958`；`app/components/trader/DataProvenanceBadge.tsx:34-40`；`TraderHeaderBadges.tsx:136`。
- 根源解法：V1 期间删掉 `is_verified_data` 这条线，来源标签只表达“公开榜单数据”；认领徽章改叫“已认领”。
- 改动：小。

**T14（P3）“更新时间”有三种口径。**

- 榜单行用评分重算时间 `computed_at`（`mappers.ts:208`）；legacy 详情用来源抓取水位 `leaderboard_source_freshness.source_as_of`（`queries.ts:438-446,499`）；serving 详情用 90D 榜单快照时间（`TraderProfileClient.tsx:1195-1198`）。同一交易员在榜单和详情页可能显示不同的“更新于”。
- 根源解法：统一为来源抓取时间。改动：小。

**T15（P3）`?threetab=0` 逃生口还留着整套旧面板，而且机器人头部卡只在旧面板里。**

- 现象：`ServingProfilePanel`（367 行）及 `CoreCharts`、`DrawdownModule`、`BotHeaderCard` 只在逃生口下渲染；默认三页签路径没有接入机器人头部卡，所以 `/api/traders/[handle]/bot` 正常用户永远调不到。两套界面现在拿的是同一份空投影，逃生口已无回滚意义。
- 证据：`TraderProfileClient.tsx:1254-1257,1698-1703`；`app/components/trader/serving/ServingProfilePanel.tsx:28,174,183`；`lib/hooks/useBotHeader.ts:24`。
- 根源解法：机器人头部卡接进默认路径，删除逃生口和旧面板。改动：小到中。

**T16（P3）`/u/[handle]` 里还有第二套交易员详情视图。**

- `TraderProfileView` + `useUserProfile` + `/api/users/[handle]/full` + `public-full-profile.ts`（读 `trader_sources`）与 `/trader/[handle]` 平行存在，复用同一批统计/持仓组件。本次未逐行审。
- 证据：`app/(app)/u/[handle]/components/TraderProfileView.tsx`；`lib/data/trader/public-full-profile.ts:105-115`。
- 根源解法：已认领用户页只嵌入 `/trader` 的同一个组件。改动：中。

**T17（P3）客户端文件过大，状态机难以推理。**

- `TraderProfileClient.tsx` 2028 行，一个组件里有 6 个查询（账户覆盖、legacy 覆盖、主数据、认领状态、排名历史、关联账户）和 40 多个派生布尔量；`page.tsx` 1090 行里 serving 与 legacy 两个分支各拼一遍头部数据。
- 根源解法：T1、T3 定了之后只保留一条路径，自然缩到一半以下。改动：大（随 T1/T3）。

**T18（P3）项目说明里的表和公式已过期。**

- `CLAUDE.md:103` 写 `trader_details` 是核心表，类型文件里没有这张表；`CLAUDE.md:253-262` 的评分公式是 V3（见 T4）。
- 改动：小。

### B 部分（S 编号）

**S1（P1）保存筛选条件：保存后刷新即消失，且保存当下列表里插入的是空值。**

- 现象：前端只调 POST 与 DELETE，从不调 GET，`savedFilters` 初值恒为空数组；POST 成功后读 `data.filter`，而 `withAuth` 把返回值包成 `{success, data:{filter}}`，所以追加进列表的是 `undefined`。
- 证据：`app/components/home/useRankingFilters.ts:292,876-887,909`；`app/api/saved-filters/route.ts:180`（返回普通对象）；`lib/api/middleware.ts:257-261`（包装）。全仓无其他 `/api/saved-filters` 调用。
- 根源解法：在 hook 挂载时读取 GET，并统一按 `data.data.filter` 解包；或下线该入口。
- 改动：小。

**S2（P1）“提醒”有两组接口、三套表，功能整体停用，但残留一整套无调用方的引擎。**

- 现象：`/api/trader-alerts` 管配置（`trader_alerts`），`/api/alerts` 管历史（`alert_history`）；新引擎用的却是 `trader_alert_states` / `trader_alert_deliveries`，不写 `alert_history`。全仓没有任何代码写 `alert_history`，也没有任何生产代码调用 `runTraderAlerts`；cron 路由是 410。
- 证据：`app/api/trader-alerts/route.ts:34,69-85`；`app/api/alerts/route.ts:37`；`lib/alerts/run-trader-alerts.ts:271-314,338`；`app/api/cron/check-trader-alerts/route.ts`（410）；`lib/alerts/trader-alert-publication.ts:8`。
- 根源解法：确定唯一的历史表（投递表），删除 `/api/alerts` 与 `alert_history` 读路径，或把引擎与两张新表一并归档；两组接口合并为一组。
- 改动：中。

**S3（P1）跟单配置接口可写、可设 `active: true`，但没有界面、没有执行器、日志表无人写。**

- 现象：`/api/copy-trade/config` 接受任意 traderId/exchange 写入并可标记启用；全仓无前端调用，无 worker 读取，`copy_trade_logs` 无写入方。表里交易员只有 `trader_id + exchange`，没有 `source`，与其他表的身份口径不同。
- 证据：`app/api/copy-trade/config/route.ts:55-127`；`app/api/copy-trade/logs/route.ts:43`；全仓 grep `copy_trade_` 仅命中这两个路由与 `app/api/settings/export/route.ts:727`。
- 根源解法：改为 410 墓碑或删除路由与表。
- 改动：小。

**S4（P1）“followers”一词两义，关注页把 Arena 关注数标成“跟单人数”。**

- 现象：榜单行的 `followers` 在评分阶段被改写成 Arena 站内关注数（来自 `trader_follows`），交易所跟单人数另存 `copiers`；关注页取 `followers` 却用 `t('copiers')` 作标签。
- 证据：`lib/rankings/publication/scoring-helpers.ts:170-173,186-190`；`supabase/migrations/20260401c_followers_to_arena_copiers_column.sql:1-13`；`app/api/following/route.ts:454,506`；`app/(app)/following/FollowingPageClient.tsx:838-840`。
- 根源解法：接口字段改名为 `arena_followers` 与 `copiers` 两个明确字段，界面按含义取用。
- 改动：小到中（牵涉榜单契约，需与榜单组对齐）。

**S5（P2）认证资料有两组重复接口，校验口径不同。**

- 现象：`/api/traders/verified`（GET/PUT）与 `/api/traders/claim/status` + `/api/traders/claim/profile` 功能相同；前者无调用方。昵称上限 100 对 50，简介 500 对 280；前者对未改动的旧链接跳过校验，后者不跳过。另外 `claim/status` 不对钱包地址做规范化，而 `claim` GET 与 `claim/profile` 会做。
- 证据：`app/api/traders/verified/route.ts:125-127,136-139`；`app/api/traders/claim/profile/route.ts:80,88`；`app/api/traders/claim/status/route.ts:39-40` 对比 `app/api/traders/claim/route.ts:90-93`。
- 根源解法：删除 `/api/traders/verified`；`claim/status` 复用同一规范化函数。
- 改动：小。

**S6（P2）自选接口的“表不存在”说明与类型文件互相矛盾。**

- 现象：路由注释写明 `trader_watchlist` 在生产不存在、迁移从未应用，因此三种方法都可能 503；但由生产生成的类型文件里有这张表。两者必有一个过期。
- 证据：`app/api/watchlist/route.ts:213-224`；`lib/supabase/database.types.ts:8300`；`supabase/migrations/20260310000000_add_trader_watchlist.sql`。
- 根源解法：经 owner 授权做一次只读核对后，删掉过期的注释与守卫，或补应用迁移。
- 改动：小（疑似，需生产只读证据）。

**S7（P2）多个 RPC 只在迁移里有、类型文件里没有，全靠强制类型转换调用。**

- 现象：认领、关联账户、账户连接、旧组合删除共 10 个 RPC 不在类型文件中：`submit/reject/activate/cancel_trader_claim_v2`、`set_primary_linked_trader_v2`、`update_linked_trader_metadata_v1`、`unlink_linked_trader_v2`、`bind/revoke_trader_account_connection_v1`、`delete_legacy_portfolio_v1`。代码注释自称“超前于生产类型”。若这些迁移未应用到生产，认领提交、审核、解绑、API Key 绑定、断开连接全部会失败。
- 证据：`lib/services/api-key-binder.ts:203-206,301-304`；`app/api/traders/linked/route.ts:200,237,275`；`app/api/portfolio/route.ts:80-81`；`lib/data/trader-claims.ts:414,472,511,606`（用未带类型的 `SupabaseClient`）；迁移 `20260803211500`、`20260803212000`、`20260803213000`、`20260803214000`。
- 根源解法：迁移上线后重新生成类型并去掉转换；上线前把这些功能标为不可用而不是让它 500。
- 改动：中（依赖发布窗口）。

**S8（P2）`withAuth` 中间件把数据库客户端整体转成无类型客户端。**

- 现象：所有经 `withAuth` 的路由（follow、following、trader-alerts、saved-filters、watchlist 等）拿到的 `supabase` 不受生成类型约束，表名列名写错编译不报。
- 证据：`lib/api/middleware.ts:250`（`getSupabaseAdmin() as SupabaseClient`）；同类写法 `app/api/attestation/mint/route.ts:52`。
- 根源解法：中间件上下文改用带类型的客户端，逐路由修编译错误。
- 改动：大（影响面广，需隔离工作树验证）。

**S9（P2）关注页与自选页拿到了“为什么没有指标”的原因，却没有展示。**

- 现象：两个接口都返回 `ranking_visibility` 与 `ranking_visibility_reason`（来源不可上榜 / 榜单读取失败 / 未上榜 / 身份冲突），界面完全不读，四种情况都显示成同一种空值，用户无法区分“交易所不提供”“未上榜”“出错”。
- 证据：`app/api/following/route.ts:474-492,511-512`；`app/api/watchlist/route.ts:172-209`；`FollowingPageClient.tsx` 与 `WatchlistClient.tsx` 中 `ranking_visibility` 出现 0 次。
- 根源解法：两个页面统一用一个小组件按原因显示提示。
- 改动：小。

**S10（P2）交易员身份在各表的列名与口径不一致。**

- 现象：`trader_follows`、`trader_alerts`、`avoid_votes`、`trader_claims`、`verified_traders`、`user_linked_traders` 用 `trader_id + source`；`trader_watchlist` 用 `source_trader_id + source`（另存 handle）；`copy_trade_configs` 用 `trader_id + exchange`；`trader_authorizations` 用 `trader_id + platform`，且这里的 trader_id 是交易所账户 UID，不是榜单身份；`trader_attestations` 以 `trader_handle` 为查询键。钱包地址的规范化只在认领链路做，关注、自选、提醒按原样存，同一地址大小写不同会成为两条记录（疑似）。旧迁移还给 `trader_follows` 建了不存在的列 `source_trader_id` 的索引。
- 证据：类型文件各表定义（`database.types.ts:7598,8300,7148,447,7460,9151,8630,1076,7385,7337`）；`lib/constants/trader-claim-platforms.ts:9-14`；`app/api/attestation/mint/route.ts:65`；`supabase/migrations/20260305000003_drop_dead_tables.sql:58-60`；规范化仅见 `app/api/traders/claim/route.ts:91-93,177`。
- 根源解法：定一个统一的身份类型（source + source_trader_id，钱包类入库前规范化），所有写入接口共用一个解析函数；列名在后续迁移中逐步统一。
- 改动：大。

**S11（P2）账户凭据散在三张表，旧同步入口说法互相矛盾。**

- 现象：`trader_authorizations` 与 `user_exchange_connections` 由同一个 RPC 双写；`user_portfolios` 是第三张只读待清理的凭据表。`/api/trader/sync` 以“V1 不提供第一方同步”为由返回 410，但 `/api/exchange/sync` 仍在用用户密钥向交易所拉成交并计算统计，结果不落库、只回给前端。设置页用 exchange 那一组接口，`/api/trader/authorize` 的 GET/DELETE 无人调用。
- 证据：`lib/services/api-key-binder.ts:203-224`；`app/api/exchange/sync/route.ts:103-125,150-152`；`app/api/trader/sync/route.ts`（410）；`app/api/portfolio/route.ts:43`；`app/api/trader/authorize/route.ts:196,238`。
- 根源解法：凭据只保留一张表；明确 V1 是否允许同步，二选一；删除无调用的列表/撤销入口或让设置页改用它。
- 改动：中。

**S12（P2）避雷榜：无界面、接口可写，读取出错被吞成“即将上线”。**

- 现象：全仓无前端调用；POST 可写投票；GET 捕获到的错误只要消息里带 `avoid_votes` 等字样（包括权限错误）就返回 200 空列表加“Feature coming soon”。
- 证据：`app/api/avoid-list/route.ts:107-120,129-170`；全仓 grep `avoid-list` 仅命中路由自身与 `e2e/user-operations.spec.ts:297,303`。
- 根源解法：下线为墓碑，或补界面并把错误改为如实返回。
- 改动：小。

**S13（P2）“收藏”三套概念并存。**

- 现象：`/favorites` 页实际是帖子收藏夹（`bookmark_folders`）；`/api/collections`（`user_collections`、`collection_items`，条目只允许 post/activity）是另一套收藏体系且无前端调用；交易员的“收藏”实际是自选（`trader_watchlist`）与关注（`trader_follows`）。`bookmark_folders`、`user_collections`、`collection_items`、`trader_follows` 在仓库迁移里都找不到建表语句，只存在于类型文件。
- 证据：`FavoritesPageClient.tsx:200,269,370`；`app/api/collections/[id]/items/route.ts:26`；`grep "CREATE TABLE"` 对上述四表在 `supabase/migrations/` 无命中。
- 根源解法：删除 collections 接口与表，或以它取代 bookmark-folders；为无建表迁移的表补基线迁移。
- 改动：中。

**S14（P3）关注与自选高度重叠，且页面各写一套取数。**

- 现象：两者都是“用户 ↔ 交易员（source+id）”的边，都用同一视图补 90D 指标，几乎相同的两份校验代码；自选页不用 `useWatchlist` 而是自己 fetch，只好手动让另一份缓存失效。
- 证据：`app/api/following/route.ts:418-516` 对比 `app/api/watchlist/route.ts:75-211`；`WatchlistClient.tsx:129,170,184-186`；`lib/hooks/useWatchlist.ts:28`。
- 根源解法：抽出一个“用榜单发布数据补全交易员列表”的公共函数；自选页改用 hook；产品上决定两者是否合并。
- 改动：中。

**S15（P3）关注页回滚用快照，违反项目规定的增量回滚模式。**

- 证据：`FollowingPageClient.tsx:242,264,269`（`const snapshot = items` → `setItems(snapshot)`）。
- 根源解法：失败时把该条目按身份插回，而不是整体恢复。
- 改动：小。

**S16（P3）残留的空壳与永不成立的分支。**

- `/api/following` 的 `roi_7d`、`roi_30d` 恒为 null，页面仍有 7D 展示分支：`following/route.ts:502-503`，`FollowingPageClient.tsx:824`。
- `/api/traders/linked` 的 `stats` 恒为 null，认领页侧栏仍按 stats 取头像、昵称、分数：`linked/route.ts:154`，`claim/components/LinkedAccountsSidebar.tsx:47-78`。
- 认领页取已关联账户失败时静默：`claim/page.tsx:66-68`。
- OAuth 回调页仍调用 410 接口：`exchange/auth/callback/page.tsx:52`。
- `OnChainBadge` 与 badges 路由注释称 `trader_attestations` 表尚未创建，但类型文件与两个迁移里都有：`OnChainBadge.tsx:6,16`，`traders/[handle]/badges/route.ts:194`，`database.types.ts:7337`。
- `lib/data/trader-claims.ts` 中 `isTraderVerified`、`getUserVerifiedTrader`、`getUserVerifiedTraders`、`getPendingClaims`、`cancelClaim` 无调用方（`:265,337,358,378,601`）。
- `/api/portfolio/suggestions`、`/api/attestation/mint`、`/api/collections/**` 无前端调用方。
- 根源解法：逐项删除。改动：小。

**S17（P3）跟单模拟器的收益算法是 ROI 相减，不是复利换算（疑似）。**

- 现象：从中途某天起算时用 `endRoi - startRoi` 当收益率；若曲线是累计收益率，正确值应为 `(1+end)/(1+start)-1`，起点收益越高偏差越大。
- 证据：`app/components/trader/CopyTradeSimulator.tsx:19-28`。
- 根源解法：确认曲线口径后改公式。改动：小。

**S18（P3）关注通知链接把 `traderId` 当作详情页 handle 使用。**

- 证据：`app/api/follow/route.ts:192`（`/trader/${traderId}?platform=${source}`）；关注页则用榜单 handle 拼链接（`following/identity.ts:30`）。两处口径不同，是否都能解析取决于详情页解析器（归父任务核对）。
- 改动：小。

## 四、没查完 / 不确定的地方

### A 部分

1. 当前哪些来源是 serving、哪些还是 legacy，取决于 `arena.sources.serving_mode` 的真实值，没有查生产。legacy 分支今天是否还有任何来源在走，无法从代码判断。
2. T2 里内部名≠公开名的来源数量未知；影响面需要 `arena.sources.meta.legacy_platform` 的数据。
3. 生产是否配置了 `REDIS_URL`（决定历史仓位和冷启动跟单数据是否恒为 pending）未核对。
4. `trader_sources` “无身份写入方”是按全仓 grep 得出的（app、lib、worker、scripts）；数据库触发器或仓库外的任务是否在写没有查。
5. `app/api/traders/route.ts`（913 行）只看了读哪些对象，逐行逻辑归榜单台账。
6. `OverviewTab`、`StatsTab`、`PortfolioTab` 内部各小卡片只核对了数据入口和隔离开关，没有逐卡片核对缺失值的显示文案。
7. `public_ranked_leaderboard` 视图的定义（过滤规则、来源水位）没有读，只确认它是所有头部数字的唯一来源。
8. `arena.position_history` 的写入只确认到数据库函数 `arena.publish_verified_position_history` 这一层，没有追到 worker 的调用点。
9. `/u/[handle]` 那套视图（T16）没有逐行审。

### B 部分

1. 所有“生产是否有这张表 / 这个 RPC”的判断只依据仓库迁移与类型文件，未做生产只读核对（S6、S7、S13 需要）。
2. `admin/components/TraderClaimsTab.tsx` 的待审列表从哪个接口取数没有追（`getPendingClaims` 无调用方，说明另有路径）。
3. `/api/users/follow`、`/api/bookmark-folders/**`、`/api/users/[handle]/collections` 不在指定范围内，只确认了它们与本范围的关系，没有逐行审。
4. `TraderHeaderActions` 收到的 `traderId` 是否始终等于榜单的 `source_trader_id`、`OverviewTab.tsx:527` 里 `traderProfile?.id` 是哪种 ID，取决于详情页身份解析，留给父任务。
5. 钱包地址大小写导致关注/自选重复记录（S10）是按代码推断，没有数据证据。
6. `trader_follows_enforce_cap` 触发器、`trader_avoid_scores` 视图的定义只确认了存在，没有读触发器函数体。
7. `app/components/alerts/AlertConfig.tsx` 第 165 行之后的旧逻辑在停用状态下是否完全不可达，只看了开关判断，没有逐行确认。
8. `lib/data/trader-followers.ts`（`getTraderArenaFollowersCount`）在详情页的使用归父任务。
