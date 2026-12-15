# 台账 A：榜单与发现类功能（issue #955）

调研对象：仓库（main @ 2a5c9e279）。只读；未访问生产库、未发网络请求、未跑 check/diagnose/qa:schema。
下文所有路径相对该工作树根目录。「无调用方」均经全仓 grep（app / lib / worker / e2e / scripts / proxy.ts / next.config.ts / vercel.json，含模板字符串路径）核实；拿不准的标「疑似」。
重要前提：本台账描述的是**仓库源码**。生产实际部署的版本、生产库里实际存在的表，源码无法证明，凡涉及处都单独注明。

---

## 〇、先看结论：这一块的数据到底怎么流

**唯一真在用的榜单主链路（首页 = 榜单页，`/rankings` 301 到 `/`，`next.config.ts:725`）：**

```
写入：worker（BullMQ，worker/src/scheduler.ts:46-60，每 2 小时 × 7D/30D/90D）
      → lib/rankings/publication/publish-season.ts（评分 score-traders.ts，V4 分位数算法）
      → SQL RPC 写 public.leaderboard_ranks（分区 lr_7d/30d/90d）+ leaderboard_source_freshness
读取：视图 public.public_ranked_leaderboard（security barrier，封存/新鲜度/隔离都在视图里判）
      ├─ 首屏 SSR：app/page.tsx:220 → lib/getInitialTraders.ts:642 → lib/data/trader/queries.ts:150 getLeaderboard
      └─ 客户端翻页/筛选：app/components/home/hooks/useTraderData.ts:673 → GET /api/traders（app/api/traders/route.ts:588）
```

除这条链之外，同一张视图还有 **20 多个各写各的读取点**（见第三节 R-02），以及 3 个没人调用的「榜单列表接口」（R-01）。

---

## 一、功能台账表

状态图例：在用 / 隔离（返回空或 401/410/503 的占位）/ 墓碑（RETIRED）/ 无写入方 / 无调用方。

### 1. 首页（三栏）

| 功能/页面元素                       | 前端取数                                                                   | 接口                                  | 数据函数                                                                                                             | 表/视图/RPC                                                                                                                                                                         | 写入方                                                                                                                                                                                       | 状态                                       |
| ----------------------------------- | -------------------------------------------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| 中栏榜单首屏（50 行）               | `app/page.tsx:220`（SSR，force-dynamic，`:52`）                            | 无（服务端直读）                      | `lib/getInitialTraders.ts:459` → `fetchLeaderboardFromDB:545` → `getLeaderboard`（`lib/data/trader/queries.ts:150`） | 视图 `public_ranked_leaderboard`；Redis `public-rank-policy-v7:home-initial-traders-v8:{range}:n50:p{page}` TTL 300s（`getInitialTraders.ts:417,457`）                              | worker `publish-season`                                                                                                                                                                      | 在用                                       |
| 中栏榜单翻页/切周期/排序/筛选       | `app/components/home/hooks/useTraderData.ts:673`                           | `GET /api/traders`                    | `app/api/traders/route.ts:588-660`（路由内直接查）                                                                   | 同一视图；Redis `leaderboard:v6:public-cohort…` TTL 300s（`route.ts:460,478,557`）；客户端内存缓存 60s（`useTraderData.ts:28`）+ 5 分钟自动刷新（`:25`）                            | 同上                                                                                                                                                                                         | 在用                                       |
| 榜单总数「共 N 人」                 | `RankingControls` props                                                    | —                                     | `getInitialTraders.ts:608`、`traders/route.ts:685`                                                                   | **永远是 null**（两处都写死 `totalCount = null`）                                                                                                                                   | —                                                                                                                                                                                            | 实际不显示；只有 hasMore                   |
| 分类计数（合约/现货/链上徽标）      | `HomePageLoader` props                                                     | —                                     | `getInitialTraders.ts:233,380`                                                                                       | 永远是 null（`UNKNOWN_CATEGORY_COUNTS`）                                                                                                                                            | —                                                                                                                                                                                            | 实际不显示                                 |
| 「数据更新于」时间                  | `RankingControls.tsx:87`、`RankingFooter.tsx:40`                           | SSR / `/api/traders`                  | `getInitialTraders.ts:678`（只看本页出现的来源）；`traders/route.ts:804`（查该周期全部来源再按相关来源汇总）         | 表 `leaderboard_source_freshness.source_as_of`                                                                                                                                      | publish-season 的封存 RPC                                                                                                                                                                    | 在用；两条路口径略有差别（R-10）           |
| 空窗尾行数量「另有 N 个无交易账户」 | `IdleWindowTail.tsx:33`                                                    | `GET /api/traders/idle-count`         | 路由内直接 count                                                                                                     | 同一视图 `idle_window = true`                                                                                                                                                       | 同上                                                                                                                                                                                         | 在用                                       |
| Hero 文案「N 个交易所榜单」         | `HomeHeroSSR.tsx:28` ← `app/page.tsx:222`                                  | 无（SSR）                             | `lib/data/hero-stats.ts:65 getHeroStats`                                                                             | RPC `get_hero_stats`（`supabase/migrations/20261124225312…sql:165-177`：90D、非空窗行，`count(DISTINCT source)` 与 `count(*)`）；Redis `hero-stats:v3` 1 小时（`hero-stats.ts:46`） | 无（纯读视图）                                                                                                                                                                               | 在用                                       |
| 来源条（交易所 chips + 每家人数）   | `ExchangePartners.tsx:22` → `lib/hooks/useVisibleLeaderboardSources.ts:26` | `GET /api/sources/visible?timeRange=` | 路由内 `rpc('arena_visible_sources')`（`app/api/sources/visible/route.ts:23`）                                       | RPC `arena_visible_sources`（`20261124114140…sql:493-534`，`trader_count = published_rank_count`，**含空窗行**）                                                                    | publish-season 封存                                                                                                                                                                          | 在用；人数口径与 Hero/交易所页不同（R-03） |
| 高级筛选里的交易所下拉              | `app/components/premium/AdvancedFilter.tsx:55`                             | 无                                    | 无                                                                                                                   | **硬编码数组** `SOURCES_WITH_DATA`（`lib/constants/exchanges.ts:285-325`）                                                                                                          | 手工维护                                                                                                                                                                                     | 在用；与来源条不是一个来源（R-06）         |
| 榜内搜索「其它页也有匹配」          | `useRankingFilters.ts:1041`                                                | `GET /api/search?q=`                  | 见 §3                                                                                                                | 见 §3                                                                                                                                                                               | —                                                                                                                                                                                            | 在用                                       |
| 保存筛选                            | `useRankingFilters.ts:876,909`                                             | `/api/saved-filters`                  | （不在本块范围）                                                                                                     | —                                                                                                                                                                                   | —                                                                                                                                                                                            | 在用                                       |
| 左栏 热门讨论                       | `app/components/sidebar/HotDiscussions.tsx:76-86`                          | **无接口，浏览器直连 Supabase**       | 组件内                                                                                                               | 表 `posts`（`hot_score > 0`）、`translation_cache`（`:108,114`）；翻译走 `/api/translate`                                                                                           | hot_score 写入方属社交块                                                                                                                                                                     | 在用；绕过接口层（R-17）                   |
| 右栏 自选行情                       | `WatchlistMarket.tsx:121`                                                  | `GET /api/market/spot`                | 路由内                                                                                                               | 外部 CoinGecko / Binance（`app/api/market/spot/route.ts:63,106`）+ Redis；CDN 30s                                                                                                   | 外部                                                                                                                                                                                         | 在用；出错返回 `[]` + 200（`:193`）        |
| 右栏 热门话题                       | `TrendingHashtags.tsx:24`                                                  | `GET /api/hashtags/trending`          | （属社交块）                                                                                                         | —                                                                                                                                                                                   | —                                                                                                                                                                                            | 在用                                       |
| 右栏 快讯                           | `NewsFlash.tsx:85`（60s staleTime，2 分钟轮询）                            | `GET /api/flash-news?limit=5`         | 路由内                                                                                                               | 表 `flash_news`（`app/api/flash-news/route.ts:94`）                                                                                                                                 | `app/api/cron/flash-news-fetch/route.ts:211`，但该路由走 `withCron`，源码里 V1 一律 410（`lib/cron/v1-execution-publication.ts:13,36-47`）；另有管理员手动 POST（`flash-news/route.ts:285`） | **在读，源码里没有自动写入方**（R-05）     |
| JSON-LD 榜单 ItemList / 组织描述    | `app/page.tsx:227-245,253`                                                 | 无                                    | 同首屏数据                                                                                                           | 同上                                                                                                                                                                                | 同上                                                                                                                                                                                         | 在用                                       |
| 首页 OG 图                          | `app/page.tsx:33`                                                          | `GET /api/og/homepage`                | 静态文案 `HOMEPAGE_TRUST_COPY`                                                                                       | 无数据                                                                                                                                                                              | —                                                                                                                                                                                            | 在用（无数字）                             |

### 2. /rankings 下的两个子页

| 功能/页面元素                                                                | 前端取数                                                                            | 接口 | 数据函数                                   | 表/视图/RPC                                                                                                                                                                                                                                         | 写入方                                                    | 状态                                         |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------- |
| `/rankings/exchanges` 交易所对比（中位 ROI、盈利占比、跟单者 PnL、上榜人数） | `app/(app)/rankings/exchanges/page.tsx:71`（SSR，`unstable_cache` 1800s，`:29-33`） | 无   | `lib/data/serving/exchange-rankings.ts:53` | RPC `arena_exchange_rankings(p_timeframe 7/30/90)`，读 **`arena.*` 原始层**：`arena.sources/exchanges/trader_stats/leaderboard_snapshots/leaderboard_entries/traders`（`20261128165939…sql:148-255`），并 join `arena.public_sealed_rank_sources()` | ingest worker（`worker/src/ingest-worker.ts`）写 arena.\* | 在用；与首页不是同一数据层（R-04）           |
| `/rankings/weekly` 周榜（各所 7 日 ROI 前 50）+ BitMart 官方周赛             | `app/(app)/rankings/weekly/page.tsx:73`（`unstable_cache` 1800s）                   | 无   | `lib/data/serving/weekly-leaders.ts:129`   | RPC `arena_weekly_leaders`，读 `arena.leaderboard_snapshots(count_check_passed)/leaderboard_entries/traders/sources/exchanges`（`20261115013558…sql:543-660`）                                                                                      | ingest worker                                             | 在用；同 R-04                                |
| 两页的「来源数不足 3 个则空态」门槛                                          | 两页 `MIN_SERVING_SOURCES = 3`                                                      | —    | `nonLegacyCount`                           | 同上 RPC                                                                                                                                                                                                                                            | —                                                         | 在用                                         |
| `/rankings`、`/rankings/traders`、`/rankings/bots`、`/rankings/tokens`       | —                                                                                   | —    | —                                          | —                                                                                                                                                                                                                                                   | —                                                         | 全部 301（`next.config.ts:678,697,725,729`） |

### 3. 搜索

| 功能/页面元素                     | 前端取数                                                                                                                                                        | 接口                            | 数据函数                                                                                                                                                                                                                                                                                                               | 表/视图/RPC                                                                                                                                                                                                | 写入方                                                                                                                                   | 状态                                 |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| 搜索结果（交易员/帖子/用户/小组） | `app/(app)/search/SearchPageClient.tsx`、`app/components/search/useSearchData.ts`、`SearchDropdown`、对比页 `ComparePageClient.tsx:274`、认领页 `SearchSection` | `GET /api/search?q=`            | 交易员走三路提名再统一回查：① Meilisearch（`app/api/search/route.ts:807-832`）② `searchTraders`（`lib/data/trader/queries.ts:1013`：RPC `search_traders_fuzzy`，失败退 `trader_sources` ILIKE，`:1068,1106`）③ `nominatePublicCohortByName`（`:873`）；最后 `materializePublicSearchTraders`（`:922`）从视图取当前指标 | 视图 `public_ranked_leaderboard`；表 `trader_sources`；RPC `search_traders_fuzzy`（`20260404b…sql:63` 读 `trader_sources LEFT JOIN leaderboard_ranks`）；表 `posts`、`groups`、视图 `public_user_profiles` | Meili 索引：worker `meilisearch-sync` 每 2 小时（`worker/src/scheduler.ts:63-67`）；`trader_sources`：**源码里没有在跑的写入方**（R-07） | 在用                                 |
| 热搜词（trending）                | `SearchPageClient.tsx:273`、`useSearchData.ts:92`                                                                                                               | `GET /api/search?type=trending` | `route.ts:452-523`                                                                                                                                                                                                                                                                                                     | 表 `search_analytics`（读 `:459`，写 `:650,1135`）；Redis 300s + CDN `s-maxage=1800`（`:524`）                                                                                                             | 搜索接口自身                                                                                                                             | 在用；不足 5 条时返回空（`:515`）    |
| 「hot」热搜                       | 无调用方                                                                                                                                                        | `GET /api/search?type=hot`      | `route.ts:574-624`                                                                                                                                                                                                                                                                                                     | 表 `posts`；兜底硬编码 BTC 1000 / ETH 800 / SOL 500（`:616-621`）                                                                                                                                          | —                                                                                                                                        | **无调用方**，且带假数据兜底（R-18） |
| 搜索建议                          | 无前端调用（仅 `lib/contracts` 类型和 e2e 契约）                                                                                                                | `GET /api/search/suggestions`   | `searchTraders`                                                                                                                                                                                                                                                                                                        | 同上 + 写 `search_analytics`（`suggestions/route.ts:103`）                                                                                                                                                 | —                                                                                                                                        | 无前端调用方（疑似给外部/旧客户端）  |

### 4. 交易所落地页 `/exchange/[slug]`

| 功能/页面元素                                          | 前端取数                                                                            | 接口                                | 数据函数                                     | 表/视图/RPC                                                                                   | 写入方                    | 状态                                   |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------- | -------------------------------------- |
| 前 10 名                                               | `app/(app)/exchange/[slug]/page.tsx:157-166`（SSR，自建 service-role 客户端 `:47`） | 无                                  | 页面内直接查                                 | 视图 `public_ranked_leaderboard`（90D、非空窗、按 arena_score）                               | publish-season            | 在用；未套用统一的 cohort 过滤（R-02） |
| 「N 位上榜交易员」                                     | `:167-181,216`                                                                      | 无                                  | `lib/rankings/published-source-counts.ts:32` | RPC `arena_published_source_rank_counts`（active = published − idle）；缺失时退回对视图 count | publish-season 封存后记录 | 在用；第三种人数口径（R-03）           |
| OG 图                                                  | `page.tsx` metadata                                                                 | `GET /api/og/exchange`              | 路由内                                       | 视图（`app/api/og/exchange/route.tsx`）                                                       | 同上                      | 在用                                   |
| `/exchange/auth`（绑定入口）、`/exchange/auth/api-key` | `api-key/page.tsx:120`                                                              | `POST /api/trader/authorize`        | （属账户绑定块）                             | `user_exchange_connections` 等                                                                | —                         | 在用                                   |
| `/exchange/auth/callback`（OAuth 回调页）              | `callback/page.tsx:52`                                                              | `POST /api/exchange/oauth/callback` | `app/api/exchange/oauth/retired.ts`          | 无                                                                                            | —                         | **页面还在，接口是墓碑**（R-19）       |

### 5. 对比 / 方法论 / 状态 / 快照分享 / 排名分享

| 功能/页面元素                         | 前端取数                                                         | 接口                | 数据函数                                                                                  | 表/视图/RPC                                                                                                                                                                                                                                | 写入方                                                                       | 状态                                                                  |
| ------------------------------------- | ---------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `/compare` 对比表                     | `ComparePageClient.tsx:314`                                      | `GET /api/compare`  | `resolveTrader`（`queries.ts:1233`）+ `lib/data/trader/public-profile-ranking.ts:178,230` | 视图 `public_ranked_leaderboard`（7D/30D/90D 三行，`app/api/compare/route.ts:29`）；解析身份用 `trader_sources`、`trader_profiles_v2`                                                                                                      | publish-season；`trader_profiles_v2` 只有 `cron/generate-profiles` 写（410） | 在用                                                                  |
| `/compare` 分享元数据                 | `app/(app)/compare/layout.tsx:99-109`                            | `/api/og/compare`   | layout 内直查                                                                             | 同一视图（90D）                                                                                                                                                                                                                            | 同上                                                                         | 在用                                                                  |
| `/methodology` 权重数字               | `MethodologyPageClient.tsx:289-293,317-319`                      | 无                  | 直接 import 常量                                                                          | `ARENA_V4_CONFIG.W`、`ARENA_CONFIG.OVERALL_WEIGHTS`（`lib/utils/arena-score.ts:101,726`）                                                                                                                                                  | 代码常量                                                                     | 在用；正文与线上算法有出入（R-08）                                    |
| `/status` 组件状态 + 各来源新鲜度     | `app/(app)/status/page.tsx:177`（30s 轮询 `:204`）               | `GET /api/health`   | `lib/rankings/build-freshness-report.ts:462-481`                                          | RPC `arena_freshness_expected_sources`、`arena_publication_source_isolations`、`arena_count_gate_pending_windows`、`arena_visible_sources`；表 `leaderboard_source_freshness`；DB 探活读 `trader_sources`（`app/api/health/route.ts:146`） | publish-season / ingest                                                      | 在用；阈值与首页不同（R-09）                                          |
| `/s/[token]` 榜单快照分享页           | `app/(app)/s/[token]/page.tsx:42,115,151`（ISR 300s）            | 无                  | 页面内直查                                                                                | 表 `ranking_snapshots`、`snapshot_traders`；RPC `increment_snapshot_view_count`（`:199`）                                                                                                                                                  | 只有 `POST /api/ranking-snapshot`，而它**没有任何调用方**                    | 读端在，写端没人调；三个库对象在迁移里找不到建表语句（R-11）          |
| `/share/rank/[trader_key]` 排名分享卡 | `app/(app)/share/rank/[trader_key]/page.tsx:171-187`（ISR 300s） | `/api/og/rank` 出图 | `resolveTrader` + 页面内直查                                                              | 视图 `public_ranked_leaderboard`                                                                                                                                                                                                           | publish-season                                                               | 在用；裸链接默认周期是 7D（`:154,166`），全站其它地方默认 90D（R-13） |

### 6. 其它在用的小部件（不在首页，但用到本块接口）

| 功能                                                   | 前端取数                                                                             | 接口                                         | 表/视图/RPC                                                                                 | 状态                                          |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------ | -------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `/hot` 页的 Top 10 交易员                              | `app/components/sidebar/TopTraders.tsx:45`（只被 `app/(app)/hot/HotContent.tsx` 用） | `GET /api/sidebar/top-traders`               | 视图，90D，`arena_score > 50`（`app/api/sidebar/top-traders/route.ts:107-118`）；Redis 300s | 在用；分数门槛自成一套（R-02）                |
| 小组页推荐小组                                         | `app/components/sidebar/RecommendedGroups.tsx:99`                                    | `GET /api/recommendations/groups`            | 表 `groups`、RPC `recommend_groups_for_user`（迁移里找不到定义）                            | 在用                                          |
| 交易员页「超过 X% 交易员」徽章                         | `app/components/trader/CrossExchangePercentileBadge.tsx`                             | `GET /api/hero-stats[?by=rank_board]`        | RPC `get_hero_stats`、`get_hero_stats_by_rank_board`                                        | 在用                                          |
| 登录/关于/定价/API 文档页上的「N 位交易员 / N 个榜单」 | `lib/hooks/useProductFacts.ts:19`（staleTime 1 小时 `:23`）                          | `GET /api/hero-stats`                        | 同上                                                                                        | 在用                                          |
| 交易员页能力矩阵                                       | `lib/hooks/useSourceCapabilities.ts`                                                 | `GET /api/sources/capabilities`              | RPC `arena_source_capabilities`                                                             | 在用                                          |
| `/market` 页实时价格                                   | `lib/hooks/useRealtimePrices.ts:88,129`                                              | `/api/market/realtime`、`/api/stream/prices` | TradingView WS；Redis 哈希 `arena:latest`                                                   | 在用；`arena:latest` 仓库里没有写入方（R-20） |
| 交易员分享徽章 SVG                                     | `ShareRankCardButtons.tsx`                                                           | `GET /api/badge/trader/[handle]`             | 视图（经 `lib/data/serving/resolve`）                                                       | 在用                                          |

---

## 二、接口清单（范围内全部路由）

「前端调用方」只算 app/ 与 lib/ 里的运行时代码；测试、QA 脚本、OpenClaw 脚本、API 文档单列。

### 榜单类

| 路由                                                                      | 前端调用方                                                                                                                       | 读/写的库对象                                                                                                                        | 状态                                                              |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `GET /api/traders`                                                        | 有：`useTraderData.ts:673`                                                                                                       | 读 视图、`leaderboard_source_freshness`、`public_ranked_leaderboard_source_evidence`、`verified_traders`、RPC `arena_avatar_mirrors` | **在用（首页主接口）**                                            |
| `GET /api/traders/idle-count`                                             | 有：`IdleWindowTail.tsx:33`                                                                                                      | 读 视图                                                                                                                              | 在用                                                              |
| `GET /api/rankings`（626 行）                                             | **无**。只有 e2e（`e2e/hermetic/api-contract.spec.ts:13` 等）、QA 脚本、`scripts/check_status.mjs:77`、`scripts/load-test.js:50` | 读 视图、`leaderboard_source_freshness`                                                                                              | 无前端调用方；唯一提供 `window=composite`（70/25/5 综合榜）的入口 |
| `GET /api/v2/rankings`（534 行）                                          | **无**（仅测试里按文件路径引用）                                                                                                 | 读 视图、`leaderboard_source_freshness`                                                                                              | 无调用方                                                          |
| `GET /api/rankings/live`（259 行）                                        | **无**                                                                                                                           | 读 视图、`leaderboard_source_freshness`                                                                                              | 无调用方                                                          |
| `GET /api/v3?endpoint=rankings\|trader\|search\|platforms\|bulk\|history` | 站内无；`/api-docs` 页当作对外开发者 API 展示                                                                                    | 读 视图（经 `getLeaderboard`）、`getTraderDetail`、`countPublicRankedTradersBySource`；写 RPC `increment_api_key_usage`              | 在用（对外）；`history` 隔离                                      |
| `GET /api/rankings/platform-stats`                                        | 无（仅 `lib/harness/health-checks.ts:125` 探测；`vercel.json:194` 有头配置）                                                     | 不读库，固定返回 `platforms: []`                                                                                                     | 隔离占位                                                          |
| `GET /api/rankings/movers`                                                | 无（仅 `health-checks.ts:131`）                                                                                                  | 不读库，固定 `available:false`                                                                                                       | 隔离占位                                                          |
| `GET /api/rankings/by-token`                                              | 无                                                                                                                               | 不读库，固定 503                                                                                                                     | 隔离占位                                                          |
| `POST /api/rankings/rank-history`                                         | 无                                                                                                                               | 不读库，固定 `series: {}`                                                                                                            | 隔离占位                                                          |
| `POST /api/traders/sparklines`                                            | 无                                                                                                                               | 不读库，固定 `{}`                                                                                                                    | 隔离占位                                                          |
| `POST /api/ranking-snapshot`                                              | **无**                                                                                                                           | 写 `ranking_snapshots`、`snapshot_traders`（客户端传什么数字就存什么，`route.ts:55-91`）                                             | 无调用方                                                          |
| `GET /api/hero-stats`                                                     | 有                                                                                                                               | RPC `get_hero_stats`、`get_hero_stats_by_rank_board`                                                                                 | 在用                                                              |
| `GET /api/sources/visible`                                                | 有                                                                                                                               | RPC `arena_visible_sources`                                                                                                          | 在用                                                              |
| `GET /api/sources/capabilities`                                           | 有                                                                                                                               | RPC `arena_source_capabilities`                                                                                                      | 在用                                                              |
| `GET /api/platforms`                                                      | **无**                                                                                                                           | 不读库，返回硬编码 `SOURCES_WITH_DATA`（`route.ts:19-29`）                                                                           | 无调用方                                                          |
| `GET /api/platforms/health`                                               | **无**                                                                                                                           | 读 `platform_health`（迁移里无此表、仓库里无写入方）、`pipeline_logs`                                                                | 无调用方                                                          |
| `GET /api/sidebar/top-traders`                                            | 有（`/hot`）                                                                                                                     | 读 视图                                                                                                                              | 在用                                                              |
| `GET /api/sidebar/trending`                                               | **无**                                                                                                                           | 读 `posts`、`groups`                                                                                                                 | 无调用方                                                          |
| `GET /api/compare`                                                        | 有                                                                                                                               | 读 视图、`trader_sources`、`trader_profiles_v2`                                                                                      | 在用                                                              |

### 搜索 / 推荐

| 路由                                         | 前端调用方 | 库对象                                    | 状态                            |
| -------------------------------------------- | ---------- | ----------------------------------------- | ------------------------------- |
| `GET /api/search`                            | 有（6 处） | 见 §3                                     | 在用（`type=hot` 分支无调用方） |
| `GET /api/search/suggestions`                | 无前端     | 同 `searchTraders`；写 `search_analytics` | 疑似无人用                      |
| `GET /api/recommendations/groups`            | 有         | `groups`、RPC `recommend_groups_for_user` | 在用                            |
| `GET /api/recommendations/personal`          | **无**     | 视图、`user_follows`                      | 无调用方                        |
| `GET /api/recommendations/content`（585 行） | **无**     | `posts`、`groups`、`user_profiles`、视图  | 无调用方                        |
| `GET /api/recommendations/hot`               | **无**     | 设计上返回空（等历史变化数据）            | 隔离 + 无调用方                 |

### /api/traders 下（榜单相关部分；详情页归另一块，这里只标状态）

| 路由                                                                    | 前端调用方                            | 状态                                                                                                                        |
| ----------------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `[handle]`、`[handle]/core`、`first-screen`、`records`、`bot`、`badges` | 有                                    | 在用                                                                                                                        |
| `[handle]/full`                                                         | 只有 `vercel.json:203` 的头配置和自身 | 疑似无前端调用方；路由自己设 `private, no-store`（`route.ts:29`），`vercel.json:203-207` 却配 `public, s-maxage=60`（R-12） |
| `[handle]/indicators`、`equity`、`positions`                            | 无                                    | 隔离占位（固定空数组）                                                                                                      |
| `[handle]/percentile`                                                   | 无                                    | 隔离（`published_percentile_cohort_unavailable`）+ 无调用方                                                                 |
| `aggregate`、`linked`、`claim/*`                                        | 有                                    | 在用（账户认领块）                                                                                                          |
| `verified`                                                              | 无                                    | 无调用方                                                                                                                    |
| `link`                                                                  | 无                                    | 墓碑（RETIRED）                                                                                                             |

### exchange / og / badge / 行情 / 快讯

| 路由                                                                                                                                                | 前端调用方                                                            | 状态                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------- |
| `exchange/connections`、`sync`、`disconnect`                                                                                                        | 有（`ExchangeConnection.tsx`）                                        | 在用                       |
| `exchange/connect`                                                                                                                                  | 无                                                                    | 墓碑 410                   |
| `exchange/verify-ownership`                                                                                                                         | 无                                                                    | 墓碑                       |
| `exchange/oauth/authorize`、`refresh`                                                                                                               | 无                                                                    | 墓碑                       |
| `exchange/oauth/callback`                                                                                                                           | 有（回调页）                                                          | 墓碑，但页面仍在调（R-19） |
| `og`、`og/homepage`、`og/exchange`、`og/trader`、`og/compare`、`og/rank`                                                                            | 有（各页 metadata）                                                   | 在用                       |
| `badge/trader/[handle]`                                                                                                                             | 有                                                                    | 在用                       |
| `market/spot`                                                                                                                                       | 有（首页右栏、行情页）                                                | 在用                       |
| `market/realtime`、`stream/prices`                                                                                                                  | 有（`/market` 页）                                                    | 在用（见 R-20）            |
| `market`（根路由，377 行）                                                                                                                          | **无**（`WatchlistMarket.tsx:112` 注释说明已改走 `/api/market/spot`） | 疑似无调用方               |
| `ws/market`                                                                                                                                         | 只有 `lib/hooks/useMarketFeed.ts:92`，而该 hook 没有任何组件使用      | 整条链无人用               |
| `market/sparklines`、`sectors`、`futures`、`arbitrage`、`exchanges`、`candles`、`fear-greed`、`overview`、`alpha`、`defi`、`ohlc/[id]`、`coin/[id]` | 无                                                                    | 全部 410 墓碑（12 个）     |
| `flash-news` GET                                                                                                                                    | 有                                                                    | 在用（数据见 R-05）        |
| `flash-news` POST/PUT/DELETE                                                                                                                        | 管理端                                                                | 在用                       |

### 运维类

| 路由                                         | 调用方                                                         | 库对象                                                                                                             | 状态                                                             |
| -------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| `GET /api/health`                            | `/status` 页、proxy                                            | 见 §5                                                                                                              | 在用                                                             |
| `GET /api/health/pipeline`                   | 管理页 `admin/monitoring/pipeline/page.tsx:340`、OpenClaw 脚本 | `pipeline_logs`、RPC `get_platform_freshness`（读 `arena.sources`）                                                | 在用（需密钥）；`pipeline_logs` 的写入方在 V1 下基本不跑（R-14） |
| `GET /api/health/detailed`                   | 无运行时调用方（仅注释提及）                                   | `leaderboard_ranks`、`cron_logs`、`pipeline_logs`                                                                  | 需密钥；读的是旧任务名（R-14）                                   |
| `GET /api/health/supabase-pool`              | 无                                                             | RPC `get_active_connections`、`get_connection_stats`、`pipeline_logs`                                              | 无调用方                                                         |
| `GET /api/health/worker-release-readiness`   | 无（CI 脚本对的是契约常量，不是这个路由）                      | Redis                                                                                                              | 疑似无调用方                                                     |
| `health/heartbeat`、`health/evaluate-report` | proxy 白名单                                                   | —                                                                                                                  | 401/410 占位                                                     |
| `pipeline/ingest`                            | 无                                                             | —                                                                                                                  | 墓碑 410                                                         |
| `monitoring/freshness`                       | 无                                                             | —                                                                                                                  | 墓碑 410（指向 `/api/admin/data-freshness`）                     |
| `GET /api/sitemap-xml`                       | `app/robots.ts`、`next.config.ts` rewrite                      | 视图、`leaderboard_source_freshness`、`posts`、`groups`、`user_profiles`、RPC `arena_published_source_rank_counts` | 在用                                                             |

**合计**：范围内 90 个路由文件，其中约 22 个是隔离/墓碑占位，另有约 17 个是「功能完整但没有任何前端调用方」。

---

## 三、混乱点清单

严重度：P0 = 用户会看到错的数；P1 = 同一个数不同页面对不上 / 数据会悄悄停更；P2 = 结构性混乱，改一处漏一处；P3 = 死代码与文档漂移。

### R-01｜P2｜榜单列表接口有 5 个版本，前端只用 1 个

- 现象：`/api/traders`（首页在用）、`/api/rankings`、`/api/v2/rankings`、`/api/rankings/live`、`/api/v3?endpoint=rankings`（对外）都读同一视图返回榜单。前三个「旧版」合计 1,419 行，没有任何前端调用方。
- 参数叫法各不相同：周期是 `timeRange=90D`（traders）/ `window=90d`（rankings、v2）/ `period=90D`（live、v3）；交易所是 `ex`/`exchange`（首页 URL，`app/page.tsx:87-88`）/ `platform`（rankings、v2、v3）/ `source`（库列名）；品类是 `category=onchain`（`rankings/route.ts:165` 再翻成 `web3`）/ `market_type=web3`（v2）/ `source_type`（库列名）。
- 证据：调用方 grep 结果见第二节；`app/api/rankings/route.ts:65,149-165`、`app/api/v2/rankings/route.ts:32-33`、`app/api/rankings/live/route.ts:25-37`。
- 根源解法：只留 `/api/traders`（站内）和 `/api/v3`（对外）。`/api/rankings` 若 QA 脚本和 `check_status.mjs` 还要用，改成对 `/api/traders` 同一查询函数的薄封装；`v2`、`live` 直接删。把「周期 / 来源 / 品类」三个参数的解析收成一个共享模块。
- 改动：中（删约 1,400 行 + 改 5 个脚本/测试）。

### R-02｜P1｜同一张视图有 20 多个读取点，行过滤条件各写各的

- 现象：`lib/rankings/public-cohort.ts:1-26` 明确写了「所有公共读者必须选同一行集」，并提供 `applyPublicCohortFilters`（分数 > 0、|ROI| ≤ 50000、48 小时内）。但实际只有 4 处用了它：`getLeaderboard`、`/api/traders`、`/api/traders/idle-count`、`/api/rankings`。其余读取点各自为政：
  - `/api/sidebar/top-traders`：`arena_score > 50`（`route.ts:112`）
  - `/exchange/[slug]`：不过滤分数/ROI/时效，只排空窗（`page.tsx:157-166`）
  - `/api/v2/rankings`、`/api/rankings/live`：不套 cohort 过滤
  - `get_hero_stats`：只排空窗（迁移 `:174-176`）
  - 另有 og/exchange、og/trader、badge、share/rank、compare layout、sitemap、recommendations、following、watchlist、telegram-bot、alerts 等
- 是否排除空窗行（`idle_window`）也不统一：`/api/traders` 默认排除（`route.ts:606`），`/api/rankings` 注释写明不排除（`public-cohort.ts:60-62`）。
- 是否限定美元榜（`rank_board`，#728）也不统一：`getLeaderboard`、`/api/rankings`、`live`、sidebar 限定；`/exchange/[slug]` 列表不限定。
- 证据：见上；全量清单由 `grep public_ranked_leaderboard` 得到 49 个非测试文件。
- 根源解法：把「公共榜单行集」做成一个数据库视图或一个唯一的 TS 读函数（周期、来源、是否含空窗、哪个榜 四个显式参数），其余读取点全部改调它；加一条测试，禁止在该函数之外出现 `.from('public_ranked_leaderboard')`。
- 改动：大（20+ 文件），但都是机械替换。

### R-03｜P1｜「交易员人数」至少 5 个口径，同屏就对不上

| 位置                                                            | 来源                                                              | 口径                                                                                                   |
| --------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Hero、登录页、关于页、百分位徽章分母                            | RPC `get_hero_stats`                                              | 90D、非空窗、不看分数/时效                                                                             |
| 首页来源条每家人数、搜索里的来源排序、`/status` 的 record_count | RPC `arena_visible_sources.trader_count`                          | 当前周期、**含空窗行**（`lib/data/served-ranking-sources.ts:19` 自己写着 "idle-window rows included"） |
| `/exchange/[slug]` 的「N 位上榜交易员」、sitemap 分片数         | RPC `arena_published_source_rank_counts`                          | 90D、published − idle                                                                                  |
| `/api/v3?endpoint=platforms`、Telegram 机器人                   | `lib/data/public-ranked-source-counts.ts:54-61` 逐来源 count 视图 | 非空窗、rank 非空                                                                                      |
| 首页榜单「共 N 人」                                             | 写死 null                                                         | 不显示                                                                                                 |
| `/rankings/exchanges` 每家人数                                  | RPC `arena_exchange_rankings`（arena.\* 原始层）                  | 另一数据层                                                                                             |

- 后果：迁移 `20261124225312` 的注释自己说了「全榜一半以上是空窗行」——所以首页来源条上某家显示的人数，可能是点进 `/exchange/该家` 后看到人数的两倍左右（前者含空窗，后者不含）。
- 另：字段名 `exchange_count` / `exchangeCount` 实际含义是「在榜的来源榜单数」而不是交易所数（`hero-stats.ts:130-131`、`app/api/hero-stats/route.ts:36-39`），一个交易所的合约榜和现货榜算两个。
- 根源解法：定一个唯一的人数口径（建议「有业绩的上榜人数」= published − idle），由发布器在封存时一次写好每周期每来源的数，所有页面只读这一份；`arena_visible_sources` 增加 active 列，来源条改用它。字段统一改名 `sourceBoardCount`，删掉 `exchangeCount` 兼容字段。
- 改动：中（1 个迁移 + 约 8 个读取点）。
- 处理（#1210）：口径定为「有业绩的上榜人数」= 已发布 − 空窗，按页面周期（无周期用 90D）；空窗行仍上榜。没有新迁移，直接复用已有的 `arena_published_source_rank_counts`（20261130122719，7D/30D/90D 都返回 published/idle/active）。
  - 首页来源条：`/api/sources/visible` 新增 `activeTraderCount`（只增不改；`traderCount` 仍是含空窗的发布行数，只作排序回退和发布凭据），来源条只展示 `activeTraderCount`，未记录时不显示数字。
  - 搜索来源药丸：按 active 排序。
  - `/api/v3?endpoint=platforms`、Telegram：先读封存计数，读不到再逐来源 count 视图（口径本来就一致，现在来源也一致）。Telegram「活跃交易所」改称「交易所榜单」。
  - `/api/hero-stats` 删掉 `exchangeCount` 兼容字段（只留 `sourceBoardCount`）。
  - 已符合、未改：Hero / 百分位徽章（`get_hero_stats`）、`/exchange/[slug]`、sitemap、OG 交易所卡片。
  - 有意不改：`/rankings/exchanges` 的人数列按 R-04 已标为「交易所榜单人数」（交易所自家完整榜单，不是 Arena 人数），和同行其它聚合列同一数据集；`/status` / `/api/health` 的 `record_count`、后台 stats / 富化完整度用的是发布行数（发布凭据，运维面），不是对外人数。

### R-04｜P1｜`/rankings/exchanges` 和 `/rankings/weekly` 读的是另一层数据

- 现象：首页读已封存、经评分和隔离规则过滤的 `public.leaderboard_ranks`；这两页的 RPC 直接读 `arena.leaderboard_snapshots / leaderboard_entries / trader_stats`。同一个交易员的 7 日 ROI，周榜页显示的是交易所榜单原值，首页 7D 榜显示的是评分管线处理后的值；代码侧的来源隔离名单（`lib/rankings/publication-policy.ts:107-141`）对这两页不生效，只有 SQL 里各自的条件（周榜是 `source.status='active'` + `count_check_passed`）。
- 周期参数类型也不同：这里是整数 `7/30/90`，别处是字符串 `'7D'`。
- 缓存也不同：这两页是 30 分钟 `unstable_cache`（`page.tsx:29-33`），首页是 5 分钟 Redis。
- 证据：`supabase/migrations/20261128165939…sql:148-255`、`20261115013558…sql:543-660`、`lib/data/serving/exchange-rankings.ts:53`、`weekly-leaders.ts:129`。
- 不确定：这两个 RPC 内部是否已完全等价地排除了被隔离来源，我只核对了 FROM/JOIN，没有逐条比对谓词（见第四节）。
- 根源解法：两页改为从 `public_ranked_leaderboard`（或同一封存 cohort）聚合；或者在页面上明确标注「交易所榜单原始值」。
- 改动：中（2 个 RPC 重写）。

### R-05｜P1｜首页快讯在源码里没有自动写入方

- 现象：右栏快讯读表 `flash_news`。唯一的自动写入方是 `app/api/cron/flash-news-fetch/route.ts`（文件头写「每 30 分钟由 Vercel cron 运行」），但它包在 `withCron` 里，`lib/api/with-cron.ts:85` 先过 V1 闸门，而 `V1_CRON_EXECUTION_PUBLISHED = false`（`lib/cron/v1-execution-publication.ts:13`）使所有 cron 路由直接 410；`vercel.json` 也没有 `crons`。worker 调度里没有快讯任务（`worker/src/scheduler.ts` 只注册评分和 Meili 同步）。
- 后果（按源码推断）：快讯不再更新，页面仍每 2 分钟轮询并显示旧新闻；i18n 文案还写着「Real-time updates」（`lib/i18n/en.ts:3355`，该键当前是否仍被渲染未核实）。
- 源码无法证明生产上是否有别的调度在跑。
- 根源解法：二选一——把快讯抓取挪到 worker 调度；或者明确下线快讯卡片。接口应返回最新一条的时间，前端超过阈值就显示「已暂停更新」。
- 改动：小到中。

### R-06｜P2｜「有哪些交易所」至少 12 份名单，其中多份是手工硬编码

- 名单：`ALL_SOURCES`、`PUBLIC_ACTIVE_RANKING_SOURCES`（= ALL_SOURCES）、`PRIORITY_SOURCES`、`SOURCES_WITH_DATA`、`DEAD_BLOCKED_PLATFORMS`、`EXCHANGE_CONFIG`、`EXCHANGE_NAMES`、`EXCHANGE_SLUG_ALIASES`、`SOURCE_TO_CONNECTOR_MAP`（均在 `lib/constants/exchanges.ts:111-845`）；`RETIRED_SOURCES`（`retired-sources.ts:15`）；`TOP_EXCHANGE_SLUGS`（`exchange-slugs.ts:11`）；`PLATFORM_LABELS`（`platform-labels.ts:12`）；`SOURCE_CONFIG`（`app/components/trader/TraderHeaderHelpers.tsx:6`）；`SOURCE_ALIASES`（`lib/data/trader/mappers.ts:81`）；代码侧隔离名单 `PUBLIC_RANKING_SOURCE_QUARANTINES`（`publication-policy.ts:107`）；再加数据库里的 `arena.sources` 注册表和 RPC `arena_visible_sources`。
- 具体对不上的地方：
  - 首页来源条来自数据库（实时在榜的来源），高级筛选下拉来自硬编码 `SOURCES_WITH_DATA`（注释写「按实际库内数量更新」，`exchanges.ts:281-284`）。下拉里包含 `bitget_bots_futures`、`bitget_bots_spot`、`okx_web3_solana`（`:291,312,322`），而这三个正在代码侧隔离名单里（`publication-policy.ts:108-125`）——用户选了只会得到空榜。
  - `/api/platforms` 也返回这份硬编码名单（无调用方）。
  - 命名层级混用：`platform` / `source` / `exchange` / `slug` / `registry_slug` / `filter_source` 六种叫法指向三种不同的东西（榜单来源键如 `binance_futures`、交易所公司、URL 短名如 `binance-futures`）。
  - 无外部使用的导出：`PRIORITY_SOURCES`、`SOURCE_TO_CONNECTOR_MAP`、`SOURCE_RELIABILITY`、`SOURCE_TRUST_WEIGHT`、`SOURCE_ALIASES`（只被 barrel 转出）。
- 根源解法：以数据库注册表为唯一事实来源，启动/构建时生成一份类型化清单；筛选下拉、来源条、状态页都读 `arena_visible_sources`；显示名只留 `EXCHANGE_CONFIG.name` 一处；术语定死为「来源（source）= 一张榜」「交易所（exchange）= 公司」「slug = URL」。
- 改动：大。

### R-07｜P1（疑似）｜搜索的模糊匹配依赖一张已无人写入的旧表

- 现象：`searchTraders` 的主路径 RPC `search_traders_fuzzy` 读 `trader_sources LEFT JOIN leaderboard_ranks`（`20260404b…sql:63-64`），兜底也是 `trader_sources` ILIKE（`queries.ts:1106`）。`resolveTrader`（对比页、分享页、徽章都用）同样先查 `trader_sources`（`queries.ts:1381`）。仓库里对 `trader_sources` 的写入只有 `lib/pipeline/storage.ts:92`（没有任何文件 import 它）和 `lib/services/schedule-manager.ts`（只 update 调度字段）；最近一次批量回填是迁移 `20260416162636`。ingest worker 写的是 `arena.traders`。
- 后果（推断）：4 月以后新出现的交易员按名字搜不到，只能靠 Meilisearch 或 `nominatePublicCohortByName`（`route.ts:955-979` 的补位逻辑）兜住。Meili 不可用时（`route.ts:896`）搜索会退化。
- 标「疑似」是因为可能有触发器或 SQL 函数在同步这张表，我没有逐个迁移排查。
- 根源解法：搜索提名统一从 `public_ranked_leaderboard`（或 `arena.traders`）走，退役 `trader_sources` 在搜索/解析路径上的角色。
- 改动：中。

### R-08｜P1｜方法论页描述的算法与线上实际算法不一致

- 线上评分是 V4：五个维度的队内分位数（`lib/rankings/publication/score-traders.ts:434-497`，权重 `ARENA_V4_CONFIG.W`，`arena-score.ts:732`）。且显示分的映射系数取决于发布器环境变量 `PUBLIC_RANKING_ROW_ELIGIBILITY`：`roi_pnl` 时为 0.4，默认 `four_metrics` 时为 0.7（`score-traders.ts:215,223-236`；`publication-policy.ts:61-63`）。
- 方法论页第 3 节用的是 V4 权重（对），但：
  - 第 6 节仍写「Tanh 归一化压制极端 ROI」（`lib/i18n/en.ts:6175`）——那是 V3 的机制；
  - 第 5 节写「各交易所得分还会按数据质量加权」（`:6171`）——V4 评分路径里没有任何 trust weight 的使用（`score-traders.ts`、`arena-score.ts` V4 段 grep 无结果；`SOURCE_TRUST_WEIGHT` 无外部引用）；
  - 第 4 节展示 70/25/5 综合权重，但首页榜单按单周期分数排名，综合分只出现在交易员详情的 `overall_score`（`lib/data/trader/bridge.ts:84-90`）和没人调用的 `/api/rankings?window=composite`；
  - 第 2 节写「超过 48 小时（CEX）或 72 小时（DEX）的数据被排除」（`en.ts:6151`），代码里所有来源统一 48 小时（`lib/rankings/source-freshness.ts:10`）。
- 项目根 `CLAUDE.md` 的「Arena Score Formula」一节也还是 V3 公式（ReturnScore 60 + PnlScore 40 × trustWeight）。
- 评分逻辑有 TS 和 PG 两份实现需同步（`arena-score.ts:744-745` 注释），另有 `computeArenaScoresV5`（`:1070`）和无调用方的 `calculateArenaScoreV3Legacy`（`:595`）。
- 根源解法：方法论页正文从评分配置常量生成，删掉 V3 描述；CLAUDE.md 同步；V3/V5 代码若只为回滚保留，集中到一个标了用途的文件。
- 改动：小（文案 4 语言 + 文档）。

### R-09｜P2｜「数据多旧算过期」有 5 套阈值

| 位置                            | 阈值                                       | 证据                                              |
| ------------------------------- | ------------------------------------------ | ------------------------------------------------- |
| 首页/榜单接口判 isStale         | 48 小时                                    | `lib/rankings/source-freshness.ts:10`             |
| 视图服务窗口 / cohort 过滤      | 48 小时（按 computed_at）                  | `public-cohort.ts:29`、`publication-policy.ts:37` |
| `/status` 页判 stale / critical | 8 小时 / 24 小时，个别来源 12、48、72 小时 | `lib/rankings/build-freshness-report.ts:19-31`    |
| 方法论页文案                    | 48 小时 CEX / 72 小时 DEX                  | `en.ts:6151`                                      |
| 产品事实常量                    | 来源 3–6 小时刷新、榜单 2 小时             | `lib/config/product-facts.ts:19-21`               |

- 另有过期注释：`getInitialTraders.ts:408-410` 说首页用「6 小时 cohort 窗口」，实际已是 48 小时。
- 后果：状态页显示某来源「严重过期」（> 24 小时）时，首页仍把它当新鲜数据正常展示（< 48 小时）。
- 根源解法：一份阈值表（按来源可覆盖），状态页、榜单、文案都从它读。
- 改动：小。

### R-10｜P2｜榜单缓存叠了 5 层，且「发布后失效」那一环在源码里没人调用

- 层次：① Redis 首屏页缓存 300s；② Redis `/api/traders` cohort 缓存 300s；③ 客户端内存 60s + 5 分钟自动刷新；④ Hero 人数 Redis 1 小时 + CDN `s-maxage=3600, swr=86400`（`app/api/hero-stats/route.ts:49`）+ React Query 1 小时；⑤ `/rankings/*` 两页 `unstable_cache` 30 分钟、`/s`、`/share/rank` ISR 5 分钟。
- 人数（④）最长可比榜单（①②）旧 1 小时以上，且 Hero 的 key 不在榜单 epoch/fence 体系内。
- 「发布后推进 write fence、删 Redis tag、`revalidateTag('rankings')`、重验 `/exchange/*`」这套动作只存在于 `app/api/cron/compute-leaderboard/post-processing.ts:56-73` 的 `revalidateRankingPages`，它**没有任何调用方**（同目录 `route.ts` 是 410 墓碑；`lib/rankings/publication/publish-season.ts` 和 `worker/src` 里 grep 不到 fence / revalidate）。所以设计文档里的「发布即失效」目前等价于「等 TTL 到期」；`getInitialTraders` 靠每次命中缓存再查一次成员资格（`:497`）兜底。
- `app/api/cron/compute-leaderboard/` 目录共 1,669 行，除被 `lib/` 转出的部分外，基本是旧 cron 实现的残留。
- 两条路的「更新时间」取法也不同：SSR 只看本页出现的来源（`getInitialTraders.ts:575-581`），`/api/traders` 取整周期水位再按相关来源汇总（`route.ts:804-845`）。
- 根源解法：worker 发布成功后调用一次失效（直接在 worker 里推进 fence，或调一个受保护的 revalidate 接口）；Hero 人数并入同一 epoch；把缓存层数和 TTL 写成一张表放进 `docs/ARCHITECTURE.md`。
- 改动：中。

### R-11｜P2｜榜单快照分享：读端在、写端没人调、库对象在仓库里无定义

- `/s/[token]` 读 `ranking_snapshots`、`snapshot_traders` 并调 RPC `increment_snapshot_view_count`；唯一写入方 `POST /api/ranking-snapshot` 没有任何前端调用方（grep `ranking-snapshot` 为空）。
- 三个库对象在 `lib/supabase/database.types.ts` 里有，但 `supabase/migrations/` 里找不到 CREATE（说明是历史上手工建的，仓库无法重建）。
- 写接口把客户端传来的 ROI/PnL/分数原样入库（`route.ts:78-88`），不与榜单核对；并用 `as SupabaseClient` 绕过生成类型（`:49`）。
- QA 脚本把 `/s/BTC` 当成这个页面的样例（`scripts/qa/button-sweep.mjs:83`），说明连内部也把它误当成「代币页」。
- 根源解法：确认产品上是否还要这个功能。不要 → 删页面、接口、三个库对象；要 → 写端改为服务端按 token 从视图取数，并补迁移。
- 改动：小。

### R-12｜P2｜`vercel.json` 的缓存头与路由自己设的头相反

- `/api/rankings`：`vercel.json:7-11` 配 `s-maxage=120, stale-while-revalidate=300`；路由自己设 `private, no-store`（`app/api/rankings/route.ts:60,373`），并在注释里强调不能有第二个 CDN 世代。
- `/api/traders/(.*)/full`：`vercel.json:203-207` 配 `public, s-maxage=60`；路由设 `private, no-store`（`full/route.ts:29`）。
- `vercel.json:16,25` 还给不存在的 `/api/reviews`、`/api/stats` 配了头。
- 两边谁生效取决于平台合并规则，我没有实测（见第四节）；无论谁赢，配置本身自相矛盾。
- 根源解法：榜单类接口的缓存头只在路由里设，删掉 `vercel.json` 里对应条目和失效条目。
- 改动：小。

### R-13｜P3｜默认周期不统一

- 全站默认 90D（首页 `app/page.tsx:163`、Hero、sidebar、搜索、徽章、交易所页、v3）。`/share/rank/[trader_key]` 不带参数时默认 7D（`page.tsx:154,166`）；站内分享按钮会显式带 `window=90d`（`TraderShareActions.tsx:138,160`），所以只有手敲或旧链接会落到 7D。
- `/api/rankings` 的 `window` 是必填、没有默认值。
- 根源解法：共享一个 `DEFAULT_PERIOD` 常量和一个周期解析函数（顺带解决 R-01 的参数叫法）。
- 改动：小。

### R-14｜P2｜运维健康接口有 4 套，其中 2 套读的是已停写的日志

- `/api/health`（状态页用）：读 arena RPC + `leaderboard_source_freshness`——是当前权威。
- `/api/health/pipeline`：读 `pipeline_logs`。`PipelineLogger` 只被 cron 包装器使用，而 cron 在 V1 下全 410；worker 不写 `pipeline_logs`（`worker/src`、`lib/ingest`、`lib/rankings` 里 grep 不到）。
- `/api/health/detailed`：读 `cron_logs` 里名为 `fetch-traders-<平台>` 的旧任务（`route.ts:128-138`），查不到时 `success` 默认 true（`:142-146`）——即「没数据 = 健康」。
- `/api/platforms/health`：读 `platform_health` 表（迁移里无定义、仓库里无写入方），无调用方。
- `lib/harness/health-checks.ts:124-134` 把已隔离的 `platform-stats`、`movers` 当健康探针，其中 movers 期望 `available: true`，而该接口恒为 false。
- 根源解法：只保留 `/api/health` 一套，其余并入或删除；worker 的运行记录若需要可见，单独设计一张表。
- 改动：中。

### R-15｜P2｜数据层文件命名三套并存，互相遮蔽

- `lib/data/trader.ts`（旧，转出 `trader-queries.ts` 660 行 + `trader-utils.ts` + `trader-types.ts`）、`lib/data/trader/`（新，`index.ts` + `queries.ts` 1,506 行）、`lib/data/unified.ts`（9 行转出壳）三者并存。
- `import '@/lib/data/trader'` 解析到的是旧的 `trader.ts` 而不是 `trader/index.ts`（文件优先于目录），所以 `trader/index.ts` 实际上无法通过这个路径被引用到；现有 13 处这样的 import 全部只取类型。
- 旧文件里的 8 个查询函数（`getTraderByHandle`、`getTraderPerformance`、`getTraderStats`、`getTraderPortfolio`、`getTraderPositionHistory`、`getTraderFeed`、`getSimilarTraders`、`getTraderFrequentlyTraded`）和 `findTraderAcrossSources` 系列只有测试在调用。
- `getLeaderboard` 等处用 `.from(PUBLIC_RANKED_LEADERBOARD as never)`（`queries.ts:229,882,953,1437`、`sitemap-xml/route.ts:318,462`，范围内共 8 处），而该视图其实已在生成类型里——这是违反项目「禁止 cast 绕过生成类型」规则的多余绕过。另有 `as SupabaseClient` 14 处（v3、flash-news、health、ranking-snapshot）。
- 根源解法：类型搬到 `lib/data/trader/types.ts`，删 `trader.ts`、`trader-queries.ts`、`trader-utils.ts`、`unified.ts`，import 统一指向目录；去掉 `as never`。
- 改动：中（机械替换）。

### R-16｜P2｜读着但没人写的表（详情/搜索链路上）

- `getTraderDetail`（被 `/api/v3?endpoint=trader`、`/api/traders/[handle]`、`/full`、交易员页使用）读 `trader_equity_curve`、`trader_asset_breakdown`、`trader_stats_detail`、`trader_portfolio`、`trader_position_summary`（`queries.ts:527-597`）。这 5 张表在 app/lib/worker/scripts 里没有任何 insert/upsert；公开路径上用 `publicProfileHistoryQuarantine` 开关跳过读取（`:507-524`），但开关关闭时仍会去读这些冻结的旧数据。
- `trader_profiles_v2`：唯一写入方是 cron `generate-profiles`（410）。
- `leaderboard_count_cache`：TS 侧已无读者（`lib/data/leaderboard-count-cache.ts` 只有测试在用），只剩 SQL 函数还在写。
- 详情页细节归另一块台账，这里只登记与对比/搜索/v3 共用的部分。
- 根源解法：确认这些表不再需要后，删读取代码并归档表。
- 改动：中。

### R-17｜P2｜首页左栏热门讨论绕过接口，浏览器直连数据库

- `HotDiscussions.tsx:76-86` 在浏览器里用 anon 客户端直接 `from('posts')`，还直接读 `translation_cache`。而仓库里已有功能相同的接口 `/api/sidebar/trending`（Redis 180s 缓存）——它没有任何调用方。
- 后果：这一栏不经过服务端缓存、限流和受众过滤（`lib/data/service-post-audience` 在接口版里有用到，组件版没有）。
- 根源解法：组件改调接口（或删接口、把受众过滤补进组件），二者留一。
- 改动：小。

### R-18｜P3｜带假数据兜底的无人分支

- `/api/search?type=hot`：没有调用方；热帖为空时返回硬编码 `BTC 1000 / ETH 800 / SOL 500` 及趋势箭头（`route.ts:616-621`）。
- `aboutStatExchanges: '20+'`（`en.ts:3126`）：键还在，已无组件引用（有测试专门防止它被重新接上）。
- 正面结论：我扫了 app/、lib/i18n、lib/seo、lib/config，没有再发现「45+ exchanges / 34,000 traders / 9,600 / 28 boards」之类硬编码数字在渲染路径上；Hero、登录、关于、定价页的人数都走 `buildProductFactsSnapshot`，取不到就不显示数字（`lib/config/product-facts.ts:60-78`）。仅 `CLAUDE.md` 的项目简介仍写「34,000+ traders across 32+ exchanges」。
- 改动：小。

### R-19｜P3｜交易所 OAuth 回调页还在，后端已是墓碑

- `app/(app)/exchange/auth/callback/page.tsx:52` 仍 POST `/api/exchange/oauth/callback`，后者恒返回「V1 不可用」（`app/api/exchange/oauth/retired.ts`）。`connect`、`verify-ownership`、`oauth/authorize`、`oauth/refresh` 四个墓碑无调用方。
- 根源解法：删回调页和 5 个墓碑路由（或保留一个统一的 410）。
- 改动：小。

### R-20｜P2｜行情实时价格读一个仓库里没人写的 Redis 键

- `/api/stream/prices` 读 Redis 哈希 `arena:latest`，注释写「由 VPS bridge 写入」（`route.ts:3,32`）；全仓 grep `arena:latest` 只有这一处。写入方在仓库之外，或已不存在。
- `/api/ws/market` + `lib/hooks/useMarketFeed.ts` + `lib/ws/feed-manager` 整条链没有任何组件使用；`/api/market` 根路由（377 行）的唯一使用者已改走 `/api/market/spot`。
- 属行情块，这里只登记首页右栏相邻部分。
- 改动：小到中。

### R-21｜P3｜范围内的死代码清单（均已 grep 核实仅测试引用或零引用）

- 接口：`/api/v2/rankings`、`/api/rankings/live`、`/api/platforms`、`/api/platforms/health`、`/api/sidebar/trending`、`/api/ranking-snapshot`、`/api/recommendations/personal`、`/content`、`/hot`、`/api/traders/verified`、`/api/traders/[handle]/percentile`、`/api/health/supabase-pool`、`/api/ws/market`、`/api/market`（疑似）、`/api/search/suggestions`（疑似）、`/api/traders/[handle]/full`（疑似）。
- lib：`lib/data/leaderboard-count-cache.ts`；`lib/rankings/canonical-public-cache.ts`、`daily-publication-contract.ts`、`read-publication-proofs.ts`、`token-ranking-api-contract.ts`、`token-ranking-snapshot.ts`（1,300+ 行）及只被它用的 `token-traders.ts`；`lib/hooks/useMarketFeed.ts`、`useTraderPositionsRealtime.ts`；`lib/constants/trader-thresholds.ts`；`lib/pipeline/storage.ts`；`lib/data/trader-queries.ts` 的全部查询函数；`lib/data/trader/mappers.ts` 的 `mapV1Snapshot` / `mapV2Snapshot`。
- 组件：`app/components/ranking/LeaderboardChangelog.tsx`。
- 目录：`app/api/cron/compute-leaderboard/` 下除被 `lib/` 转出的文件外（见 R-10）。
- 占位路由（隔离/墓碑）约 22 个，都无调用方：若只为防旧客户端，可合并成 `proxy.ts` 里的一张 410 路径表。
- 改动：中（纯删除，需同步删对应测试）。

---

## 四、没查完 / 不确定的地方

1. **生产实际状态**：以上都是源码结论。生产部署的是哪个版本、cron 是否由别的调度在触发、`flash_news` / `trader_sources` / `pipeline_logs` 实际是否还在更新、`platform_health` / `ranking_snapshots` 等表在生产是否存在——都需要 owner 授权的只读取证才能确认。
2. **R-04**：`arena_exchange_rankings` 与 `arena_weekly_leaders` 我只核对了 FROM/JOIN 的表，没有逐条比对它们对隔离来源、空窗行、ROI 上限的处理是否与公共视图等价。
3. **R-07**：没有逐个迁移排查是否有触发器/SQL 函数在同步 `trader_sources`；结论标为疑似。
4. **R-12**：`vercel.json` 头与路由头冲突时谁生效，没有实测。
5. **R-10**：只确认了源码中 `revalidateRankingPages` 无调用方、worker 侧 grep 不到 fence/revalidate；没有通读 `publish-season.ts`（1,500+ 行）全文，不排除经由 SQL 侧机制间接通知。
6. **`/api/traders` 的筛选参数**（`lib/rankings/leaderboard-filters.ts`）与首页 URL 参数（`fcat/fex/roi_min/…`）的一一对应关系没有逐项核对。
7. **`useRankingFilters.ts`（1,220 行）与 `useTraderData.ts`（1,056 行）** 只看了取数和缓存部分，没有通读状态机。
8. **OG / badge 路由**（`og/trader` 907 行、`og/rank` 692 行、`badge/trader` 441 行）只确认了读的是视图并经 `lib/data/serving/resolve`，没有核对它们各自的行过滤是否与榜单一致（已在 R-02 里按「各写各的」登记）。
9. **`/api/search` 主流程**（1,149 行）只梳理了提名与回查的结构，没有核对帖子/用户/小组三类结果的受众过滤。
10. **交易员详情相关**（`/api/traders/[handle]/*`、`getTraderDetail`、认领流程）归另一块台账，本文件只登记状态与和本块共用的部分。
11. **`/api/v3` 的 API key 体系**（`api_keys` 表、配额）没有展开。
12. **i18n 的 zh/ja/ko 文案**没有逐条对照英文版核查方法论页的同类问题。
