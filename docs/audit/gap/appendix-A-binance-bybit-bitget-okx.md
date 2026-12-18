# 逐来源对照：Binance / Bybit / Bitget / OKX（11 个来源）

只读完成：没有改动、联网、连库。路径前缀 `A/` = `/Users/adelinewen/arena-worktrees/phase4a-launch-scope/`，适配器前缀 `AD/` = `A/lib/ingest/adapters/`，迁移前缀 `M/` = `A/supabase/migrations/`。

三条对全部 11 个来源都成立的结论：

- **规格的"预计人数"就是 2026-06 建库时的调查值。** 种子迁移里的 `expected_count` 是 9640 / 2520 / 29424 / 8800 / 1860 / 5550 / 210，与规格第 7 节逐个相同（`M/20260610223356_arena_schema_and_dimensions.sql:147-197`）。所以偏差首先是"统计时间不同、预计人数过期"。
- **11 个来源的 `fetch_region` 都是 `local`。** 迁移注释写明 local 是本地 Mac（`M/20261117204948_move_binance_sources_to_local_region.sql:9-12`）。这与规格 4.1"生产抓取一律跑在海外 VPS"不一致。
- **跟单者抓的是逐人名单，不是汇总。** 凡有 copiers 能力的来源都如此，与规格 2.4 的默认相反。

## 0. 共用机制（各来源不再重复）

- **主页（Tier B）**：只抓每个榜前 `deep_profile_topn` 名（列默认 300，`M/20260610223356…:61`），窗口为原生加派生（`A/lib/ingest/sources.ts:61-64`），逐窗口调用 `getProfile`（`A/worker/src/ingest/processors/tier-b-profiles.ts:799`）。
  - 前 N 名以外靠 `meta.series_backfill_topn` 的滴灌（`tier-b-series.ts:239-277`）和按需抓取（`tier-c-profile.ts`）。
  - 规格要求"在榜交易员每天一次、前 200 名每 6 小时"；列默认是 `cadence_tier_b` 18 小时、只覆盖前 300。
- **明细**：历史种类按适配器能力决定（`tier-b-profiles.ts:225-232`），只对同一批前 N 名抓。当前持仓（Tier D）抓前 `positions_topn` 名（默认 100，2 小时一次，`tier-d-positions.ts:101`）。
- **限速**：每个会话一个 `PacedGate`，间隔为 `rate_budget_ms`（默认 2500）加 0 到一半的随机抖动；遇 401/403/429 指数退避，5 秒起、上限 120 秒（`A/lib/ingest/fetch/rate-limiter.ts:39-86`）。
- **熔断**：连续 2 次被拦就打开，10 分钟后半开试探（`A/lib/ingest/fetch/circuit.ts:44-46,73-86`）。
- **重试**：BullMQ 3 次，指数退避 30 秒起（`A/worker/src/ingest/queues.ts:95-96`）；被拦类错误单独归类（`tier-a-retry-classifier.ts:57-64`）。
- **没有找到"连续 3 轮被拦自动把来源降为暂停"的代码**：在 `worker/src` 和 `lib/ingest` 里搜不到由 worker 改 `arena.sources.status` 的写入。
- **派生榜**：对最近一次通过的原生榜成员，用有主页采集证据的 `trader_stats` 排序；有证据的成员不足 90% 就不发布、保留上一版；统计超过 48 小时不参与（`derive-boards.ts:1-41,84-88`）。

## 1. binance_futures（规格 7.2）

1. **入口与列表**：`POST https://www.binance.com/bapi/futures/v1/friendly/future/copy-trade/home-page/query-list`（`A/lib/ingest/leaderboard-request-evidence.ts:33-37`）。
   - 请求体含 `portfolioType:'ALL'`、`useAiRecommended:false`、`dataType:'ROI'`、`order:'DESC'`、`hideFull:false`（同文件 `:281-293`）。
   - 抓的是 All Portfolios 并且取消了 Smart Filter，不是 Recommend 页（`AD/binance/index.ts:17-20`）。按 ROI 降序。
2. **窗口**：7/30/90 全部原生，`timeRange=${tf}D`（`index.ts:163-165`；`M/20260611235015…:7-8`）。无派生。
3. **翻页与人数**：
   - 每页 30（服务端上限，`M/20261118113319…:13-21,64-67`），按页号翻。
   - 读到不满页或空页结束，允许榜单总数漂移 1%、重复行不超过 200（`index.ts:121-147`）。
   - `meta.max_pages` 只是试跑用的开关（`index.ts:294`）。
   - **偏差 +42% 的原因：统计时间不同（预计人数过期）。** 代码与迁移记录的 `data.total`：6 月约 9.8k（`index.ts:20`），11-18 为 13,127（`M/20261117204948…:14`），11-23 为 12,845（`AD/binance/parsers.ts:172`）。审计的 13,715 与上游自报总数同一量级，不是多抓。
   - 次要可能（需实测）：网页上若没取消 Smart Filter，看到的页数会更少。
4. **榜单字段**（`parsers.ts:112-180`）：
   - 已解析：ROI、PnL、胜率、MDD、AUM、跟单者收益、当前跟单人数、昵称、头像 `avatarUrl`。
   - 只留在 raw：`sharpRatio`（榜上多为 null）、`maxCopyCount`、徽章、AI 摘要。`chartItems` 曲线在入库条目里删掉，只留在 RAW 页（`:99-102,170-176`）。
   - 百分比字段已是百分数，不换算。
5. **主页**：按窗口抓，每窗口 4 个请求，detail 每会话缓存一次（`index.ts:358-413`）。
   - 接口：`lead-portfolio/detail`、`performance?timeRange=`、`chart-data?dataType=ROI|PNL`、`performance/coin`。
   - 已抓：ROI、PnL、Sharpe、MDD、胜率、盈利笔数、总笔数、跟单者收益、跟单人数、AUM、分润、币种偏好、ROI 与 PnL 曲线（`parsers.ts:213-296`）。
   - Sharpe 是终身值，不是窗口值（`A/docs/SOURCE_FIELD_MATRIX.md:102`）。
   - 没抓："其余统计模块"里除币种偏好外的内容（持仓时长等，`holdingDurationAvgHours:null`）。
6. **明细**（`index.ts:467-760`）：
   - positions：有，Tier D 定时抓（`:415-448`）。
   - position_history：有，CLOSING 排序每页 50；首次再抓 OPENING 排序（`:639-682`）。
   - orders（Latest Records）：有，按时间窗口，默认回补 90 天（`:700-728`）。
   - transfers：有（`:731-745`）。
   - 上限 `meta.history_max_pages`，默认 25 页（`:500`）；orders 和 transfers 超限后可下轮续抓（`:624-628,774-785`）。只追加，游标重叠即停。
   - copiers：逐人名单，每页 50，默认最多 10 页（`:747-759`）。
7. **抓取方式**：浏览器上下文内的同源请求。先开一次页面预热，再停在 `robots.txt`（`index.ts:175-196`）。出口 `local`。
8. **身份与展示**：ID 是 `leadPortfolioId`（`index.ts:22-23`）。逐人链接 `…/lead-details/${traderId}?type=um`（`A/lib/utils/copy-trade.ts:17`）。
9. **现状标记**：7D 准确性抽查有"差距大"的行，推断为 UTC 零点窗口滚动，未逐条证实（`A/docs/ACCURACY_SPOT_CHECK.md:265`）。交易笔数公开值 46% 为空，属覆盖问题（`SOURCE_FIELD_MATRIX.md:108`）。
10. **差距**：
    - 上线前：把预计人数改成上游 `data.total` 的现值范围（约 12.8k 到 13.7k）；出口从本地 Mac 迁到 VPS。
    - 上线后：主页覆盖从前 300 扩到全榜；copiers 改为只取汇总；历史页数上限 25 对 20 需对齐。

## 2. binance_spot（规格 7.1）

与 binance_futures 同一适配器，只列差异。

1. **入口**：`POST …/friendly/future/spot-copy-trade/common/home-page-list`，请求体相同（`leaderboard-request-evidence.ts:36`）。
2. **窗口**：7/30/90 原生。
3. **翻页**：每页 100（`M/20261118113319…:64-67`）。走"总数模式"，已读行数须等于上游自报总数（`index.ts:131-133,314`）。实测 2,420 对预计 2,520，偏差 -4%，无需解释。
4. **榜单字段**：现货榜行没有胜率（`parsers.ts:139`），其余同合约。
5. **主页**：按窗口抓。
   - 现货 `performance.winRate` 三个窗口相同，是终身盈利天数占比，只存 `extras.lifetime_win_rate`，不当窗口胜率（`parsers.ts:233-241,268`）。
   - 盈利笔数、总笔数：抓不到（现货主页只有 `winDays`）。
6. **明细**（`index.ts:477-484`）：
   - positions：有（当前持有资产，单页 100 行，`:424-438`）。
   - orders：有（成交历史）。
   - copiers：逐人名单。
   - position_history、transfers：没有。代码注释写现货"only orders + copiers"，未见"接口不存在"的实测记录。**未查清**是接口确实没有，还是没接。
     7–8. 同合约。逐人链接 `…/lead-details/${traderId}`（`copy-trade.ts:18`）。
7. 曾因契约登记被置为 shadow 后恢复（`M/20261111191927…`、`M/20261111191928…`）。
8. **差距**：上线前同合约的出口问题。上线后核实现货 Position History 与 Transfer History 是否有公开接口；胜率按"交易所不提供"展示。

## 3. bybit_mt5（规格 7.3）

1. **入口与列表**：`GET https://www.bybit.com/x-api/fapi/copymt5/public/v1/common/dynamic-provider-list?pageNo&pageSize&dataDuration=DATA_DURATION_{SEVEN|THIRTY|NINETY}_DAY&providerTag=&countryCode=`（`AD/bybit-mt5/index.ts:161-170`）。
   - `providerTag` 留空即 All Traders（`:8-10`）。请求里没有排序参数，按服务端默认顺序。
2. **窗口**：7/30/90 原生（`:76-80`）。
3. **翻页与人数**：
   - 每页固定 16，服务端忽略 `pageSize`（`:55-57`）。
   - 读到不满页结束，允许总数漂移 0.1%、重复不超过 100 行（`:63-74`）。
   - **偏差 +12% 的原因：统计时间不同。** 上游自报总数：6 月夹具 29,572；11 月 32,603 到 32,615（`M/20261120190124…:7-10`）。
   - 一个窗口约 2,040 个请求。间隔已从 2500 降到 1000 毫秒，目标每榜约 50 分钟（`M/20261202191203…:5-21,50-52`）。
4. **榜单字段**（`AD/bybit-mt5/parsers.ts:71-120`）：
   - 已解析：ROI（`roeE4`÷100）、PnL（`masterPnlE8`÷1e8，单位 USDx）、胜率、MDD、Sharpe、等级 `providerLevel`。
   - 榜上有但没提升：`followersPnlE8`（跟单者收益）、`profitToLossE2`（盈亏比），见夹具 `leaderboard-p1.json`。
5. **主页**：`pub-provider/info` 与 `provider-income-detail` 一次返回三个窗口，每会话缓存；只有曲线 `dynamic-yield-trend?dayCycleType=` 逐窗口请求（`index.ts:193-241`）。
   - 已抓：ROI、PnL、Sharpe、MDD、胜率、盈利笔数、总笔数（胜加负）、跟单者收益、跟单人数、AUM、分润、平均持仓时长；extras 里有 Sortino、盈亏比、周交易次数等（`parsers.ts:157-232`）。
   - 曲线：累计 ROI、累计 PnL、日 ROI，按窗口（`:234-243`）。
   - 交易偏好：没抓（`tradingPreferences:null`）。
6. **明细**：
   - positions：有（`index.ts:243-258`）。
   - position_history：有，但公开接口只给最新 10 条，游标无法翻页，靠多次抓取累积（`:260-286`）。规格要求"已平仓翻页"在匿名状态下抓不到。
   - copiers：没有，接口需登录（`:152-153`）。orders、transfers：没有。
7. **抓取方式**：浏览器同源请求。外部重放被 Akamai 拒绝；自带 Chromium 被 TLS 指纹拦截，需真实 Chrome 通道 `meta.browser_channel='chrome'`（`index.ts:17-22`）。出口 `local`。
8. **身份与展示**：ID 是 `providerMark`，头像 `profilePhoto`。**`copy-trade.ts` 里没有 `bybit_mt5` 这个键**（`:16-45`），按来源 slug 查不到链接。
9. **现状标记**：7D 榜曾因抓取耗时 1 小时 50 分、重复 96 行超出容差而长期不被采纳（`M/20261202191203…:5-11`）。
10. **差距**：
    - 上线前：预计人数改为约 32.6k 到 33k；补 MT5 的逐人链接；单榜约 2,040 个请求从本地 Mac 发出，需迁 VPS。
    - 上线后：已平仓只能拿最新 10 条；榜上的跟单者收益可提升。

## 4. bybit_copytrade（规格 7.4）

1. **入口与列表**：`GET https://www.bybit.com/x-api/fapi/beehive/public/v1/common/dynamic-leader-list?pageNo&pageSize&userTag=&dataDuration=…&leaderTag=&code=&leaderLevel=`（`AD/bybit-copytrade/index.ts:157-166`）。
   - `leaderTag` 留空即"全部交易达人"（`:9-12`）。
   - 请求不带排序参数；夹具里服务端回显的默认排序是跟单者收益降序（`leaderboard-p1.json` 的 `sortField=LEADER_SORT_FIELD_SORT_FOLLOWERS_YIELD`）。
2. **窗口**：7/30/90 原生。
3. **翻页与人数**：
   - 每页 16。没有声明耗尽契约，走总数模式，已读行数须等于 `result.totalCount`（`index.ts:133-139,159-184`）。
   - **偏差 -20% 的原因：统计时间不同，不是翻页没翻完。** 上游自报总数：6 月夹具 8,781（549 页）；11-21 生产每个窗口 7,054 行（`AD/bybit-copytrade/parsers.ts:102`）；审计 6,999。榜在缩小。
4. **榜单字段**（`parsers.ts:128-199`）：
   - 已解析：ROI（显示字符串转数字）、PnL（`leaderPnlE8`）、胜率、回撤、Sharpe、当前跟单人数。
   - extras：跟单者收益、最大名额、盈亏比。
   - 进 `traders.meta`：等级、国家、用户标签。
5. **主页**：`pub-leader/info` 缓存；`leader-income` 一次返回三个窗口但每次都重抓；曲线 `v2/leader/dynamic-yield-trend` 逐窗口（`index.ts:196-247`）。
   - 已抓：ROI、PnL、Sharpe、MDD、胜率、盈利笔数、总笔数（胜加负）、跟单者收益、跟单人数、AUM、分润、持仓时长；extras 里有 Sortino、稳定性评分、终身 ROI 和 PnL 等（`parsers.ts:283-349`）。
   - 曲线：累计 ROI、累计 PnL、日 ROI；机器人范围有信号时另存 `_trading` 和 `_bot` 版本（`:352-374`）。
   - 交易偏好：没抓。
6. **明细**：
   - positions：有；开启"未结仓位保护"的交易员会抛错，不当作空仓。
   - position_history：有，匿名只能拿最新 50 条，不能翻页（`index.ts:266-299`）。
   - copiers：逐人名单，最新 50 条。
   - orders、transfers：没有公开接口。
7. **抓取方式**：与 MT5 相同（浏览器同源、真实 Chrome 通道，`index.ts:25-33`）。出口 `local`。
8. **身份与展示**：ID 是 `leaderMark`（base64，区分大小写）。`copy-trade.ts` 的键是 `bybit`（公开名），逐人链接 `…/copyTrade/trade-center/detail?leaderMark=${traderId}`（`:20`）。
9. **现状标记**：种子登记为 `trader_kind_scope='mixed'`、`meta.product_subtype='mixed_ui'`（`M/20260610223356…:194-197`）。准确性抽查里 bybit 一条都没能核对，只能在受控浏览器里核（`ACCURACY_SPOT_CHECK.md:76,193`）。
10. **规格特别要求：有没有现货跟单，能否区分。**
    - 适配器把它当作"界面不分现货和合约"的单一来源（`index.ts:3-5`）。
    - 在仓库夹具里**找不到任何能区分现货和合约的字段**：榜行、`pub-leader/info`、`position/list`、`leader-history` 都没有产品类型字段。
    - 夹具里的持仓和历史行全部带杠杆 `leverageE2` 和 `positionIdx`，标的是 `BTCUSDT`、`ADAUSDT`、`SOLUSDT`、`UNIUSDT`、`POLUSDT`，都是合约形态。
    - 唯一带范围区分的是曲线接口的"全部 / 交易 / 机器人"三组，以及 `info.isBotLeader`，区分的是机器人，不是现货。
    - 结论：从代码和夹具看，这个榜是合约带单，没有混入现货的证据，也没有可用来拆分的字段。夹具样本只有 16 行榜单、8 条历史，"确实没有现货"需要一次线上取样才能确认。
    - 差距：上线前把预计人数改为约 7,000；上线后 copiers 改汇总，历史只能靠累积。

## 5. bitget_futures（规格 7.5）

1. **入口与列表**：`POST https://www.bitget.com/v1/trigger/public/uta/traderView`（`AD/bitget/index.ts:73-78`）。
   - 请求体 `{pageNo,pageSize,sortRule:2,sortFlag,dataCycle:<7|30|90>,fullStatus:1,languageType:1}`（`:270-285`）。
   - `sortRule:2` 是按 ROI 排序；`sortFlag` 0 为降序、1 为升序。
2. **窗口**：7/30/90 原生（`dataCycle`）。
3. **翻页与人数**：每页 30（请求更大只返回 20 行，`index.ts:112`）。
   - **不是把榜从头读到尾。** 分两段：ROI 降序读到第一页出现 ROI≤0 的行为止，再升序读到第一页出现 ROI≥0 的行为止（`:205-251,291-324`）。
   - 解析时只保留本段符号的行，ROI 为 0 或 null 的行丢弃（`AD/bitget/parsers.ts:118-129,174-179`）。
   - 一个交易员多个组合只留排名最好的一个（`index.ts:249,641-645`）。
   - 这样做的原因：榜自报 9,433 人，但只供应到第 81 到 99 页；第 62 页以后全是零活动交易员，顺序不稳定，无法证明读完（`index.ts:96-115`）。负责人 2026-11-30 决定只发布 ROI 非零的人（`:206-207`）。
   - **偏差 -37% 的原因：过滤和去重，加上抓的口径与网页不是同一个。** 规格的 1,860 是 62 页乘 30，恰好是零活动行开始的位置，包含了一部分 ROI 为 0 的行。我们的口径在 11-30 的 90D 是 588 + 1,044 - 6 = 1,626（`M/20261201005542…:47-49`）。
   - **8 天内从 1,433 降到 1,174：未查清。** 代码里没有会随时间收紧的上限。需要数据库逐次快照的两段行数、被排除行数、合并行数，才能区分是上游非零行真的减少，还是某一段提前结束。
4. **榜单字段**（`parsers.ts:187-240`）：
   - 已解析：ROI（`profit_rate`）、PnL（`total_income`）、胜率、MDD（`max_retracement`，只有合约榜有）、当前跟单人数 `followCount`、头像 `headPic`。
   - 进 `traders.meta`：账户类型和组合 ID。
   - 没提升：`total_follow_trade_amount`、`score`。日 PnL 序列 `klineProfit` 在条目里删除，只留 RAW。
5. **主页**：按窗口抓，两套接口（`index.ts:656-756`）。
   - 类型 1 账户：`traderDetailPageV2`（缓存）加 `cycleData {cycleTime}`。
   - 类型 2（UTA 组合）：`uta/details`、`uta/performance`、`uta/cycleChartData`。
   - 已抓：ROI、PnL、MDD、胜率、盈利笔数、总笔数、跟单者收益、跟单人数、AUM、分润、持仓时长（仅类型 1）、币种分布、ROI 与 PnL 曲线（`parsers.ts:269-369` 及 UTA 段）。
   - Sharpe：交易所不提供（`:339`）。
   - 主页契约只覆盖类型 1；类型 2 的主页不开采集记录，值无证据、不公开（`index.ts:571-581`）。契约登记迁移 `20261216123944` 待应用（`SOURCE_FIELD_MATRIX.md:314`）。
6. **明细**：
   - positions：有，`traderPosition {traderUid}`，对非跟单者延迟 1 小时（`index.ts:758-774`；`parsers.ts:407-415`）。
   - position_history：有，`trace/order/historyList`，每页 20，最多 25 页，只追加（`index.ts:784-865`）。
   - copiers：逐人名单，每页 10（`:568,800`）。
   - transfers（余额历史）：抓不到，界面已移除、候选接口都要登录（`:565-567`）。
   - positions 和 history 都用 `traderUid` 请求类型 1 的接口。类型 2 交易员能否拿到：**未查清**。
7. **抓取方式**：浏览器同源请求，一次页面预热。请求过快时上游会静默返回空行（`index.ts:596-600`）。出口 `local`。
8. **身份与展示**：ID 是 `traderUid`。逐人链接 `…/copy-trading/trader?id=${traderId}`（`copy-trade.ts:22`）；而适配器注释里类型 2 的主页是 `/copy-trading/futures-trader/{portfolioId}`（`index.ts:68-70`）。类型 2 的链接是否能打开：**未查清**。
9. **现状标记**：公开榜有 ROI 与 PnL 符号相反的行（#863，`ACCURACY_SPOT_CHECK.md:150`）；抽查工具路由不到 UTA 组合（`:16`）。
10. **差距**：
    - 上线前：查清人数持续下降的原因；确定预计人数用"ROI 非零"口径（约 1.1k 到 1.6k），不再用 1,860；类型 2 的逐人链接。
    - 上线后：类型 2 主页契约；copiers 改汇总；余额历史标为"需要登录"。

## 6. bitget_cfd（规格 7.6）

1. **入口**：`POST https://www.bitget.com/v1/trace/mt5/public/traderView`，请求体同合约，`sortFlag:0`（`index.ts:77,607-623`）。
2. **窗口**：7/30/90 原生。
3. **翻页**：每页 30，读到不满页结束。每行是一个组合，组合不许重复、总数漂移不超过 0.6%；再按 `traderUid` 每人留排名最好的一个（`index.ts:167-203`）。11-27 实测 90D 为 224 个组合、222 人。审计 221 对预计 210，偏差 +5%。
4. **榜单字段**：ROI、PnL（`total_profit`）、胜率、跟单人数。榜上没有 MDD（`parsers.ts:217-219`）。`total_follow_profit`、`aum` 两列没提升。
5. **主页**：按窗口抓，`mt5/public/details`（缓存）加 `mt5/public/performance {cycleTime}`（`index.ts:500-556`）。
   - 已抓：ROI、PnL、MDD、胜率、盈利笔数、总笔数、跟单者收益、跟单人数、AUM、分润。
   - **曲线：没抓。** `cycleChartData` 返回的是自创建以来的累计曲线截到窗口，不是窗口序列，所以不取（`:449-451`）。规格 7.6 要求 ROI 和 PnL 曲线，属于"抓不到窗口口径"。
6. **明细**：适配器能力对三个 bitget 来源是同一套，没有按来源细分。CFD 的 positions、history、copiers 仍请求合约那套接口；注释写这套接口对 CFD 交易员返回 30081（`index.ts:439-441`）。CFD 明细实际能否抓到：**未查清**，大概率失败。
7. 同合约。榜单每 2 小时抓一次（`M/20261215020055…:14-16`）。
8. `copy-trade.ts` 没有 `bitget_cfd` 键（`:16-45`）。
9. 准确性抽查未能逐人核对（`ACCURACY_SPOT_CHECK.md:76`）。
10. **差距**：上线前补逐人链接。上线后确认并接上 CFD 自己的持仓和历史接口；曲线需另找窗口口径来源。

## 7. bitget_spot（规格 7.8）

1. **入口**：`POST https://www.bitget.com/v1/trace/spot/public/uta/traderView`（`index.ts:76`），请求体同上。
2. **窗口**：7/30/90 原生。
3. **翻页**：每页 30，约 181 页。读到不满页结束，允许总数漂移 0.35%、重复不超过 20 行（`index.ts:124-165`）。上游自报约 5,414。审计 5,405 对预计 5,550，偏差 -3%。
4. **榜单字段**：ROI、PnL（`total_profit`）、胜率、跟单人数。没有 MDD。
5. **主页**：**实际上没有可用的现货主页抓取。**
   - `getProfile` 对非 CFD 只有两条路：UTA 合约接口（`/v1/trigger/public/uta/…`）或合约接口（`index.ts:672-736`）。
   - 注释写明现货交易员请求合约接口会得到 30081，`statisticsDTO` 为 null；现货页面真正读的是 `/v1/trace/spot/public/uta/{details,performance,cycleChartData}`（`:710-717`）。代码默认地址里没有这组。
   - 是否通过 `meta.endpoints` 在数据库里改写了地址：**未查清**。
   - 现货没有主页契约；交易所现货页不提供回撤（`A/docs/PROFILE_CAPTURE_EVIDENCE.md:441-443`）。
6. **明细**：同 CFD，用的是合约接口，现货能否抓到**未查清**。
7. 同合约。
8. 逐人链接 `…/copy-trading/trader?id=${traderId}`（`copy-trade.ts:23`）。
9. 公开榜有 ROI 与 PnL 符号相反的行（`ACCURACY_SPOT_CHECK.md:150`）；整榜比对只读到前约 1,000 人（`:45`）。
10. **差距**：上线前名单层与人数没问题。上线后接上现货自己的主页三接口，这是补窗口和曲线的前提；回撤按"交易所不提供"展示。

## 8. bitget_bots_futures / bitget_bots_spot（规格 7.7）

1. **入口与列表**：`POST https://www.bitget.com/v1/strategyPlatform/public/traceRanks`，请求体 `{strategyType,orderType:3,pageNo,pageSize:20}`（`AD/bitget/bots.ts:5-9,346-351`）。
   - `strategyType`：1 现货网格、2 合约网格、3 现货马丁、4 合约马丁（`:61-66`）。
   - 合约来源抓 `futures_grid` 加 `futures_martingale`，现货来源抓 `spot_grid` 加 `spot_martingale`（`M/20260610223356…:162-170`）。**四类都抓，满足规格。**
   - `orderType:3` 的含义代码里没有注释：**未查清**。
2. **窗口**：登记为原生 `{30}`、派生 `{7}`（`M/20260728122000…:147-150`；`M/20261212213409…:362-366`）。
   - 榜本身不分时间段，卡片上的收益是创建以来的累计值，所以榜单条目的 ROI、PnL、胜率一律置空，只当成员名单（`AD/bitget/bots-parsers.ts:285-289,537-544`）。
   - 30D 排名值来自主页的 30 天窗口；7D 是派生榜，用主页的 7 天窗口对 30D 成员排序（`M/20261212213409…:8-12`）。
   - **没有 90D。** 交易所接口里标为 90 的那一项，核对 354 个机器人后认定是创建以来的累计值，不是 90 天窗口（`bots.ts:75-87`；`M/20261204195344…:5-16`）。负责人 2026-12-05 决定机器人只排 7D 和 30D。
   - "自创建以来"：已抓，存为 timeframe 0（`bots-parsers.ts:655-669`）。
   - **与规格的冲突**：规格要求主页展示 7、30、90 和自创建以来四个窗口。现状是 7、30、自创建以来三个；90 被判定为不存在的窗口。规格写的"页面上能点 90"与接口证据不一致，需要负责人确认以哪个为准。
3. **翻页与人数**：每页 20，按上游 `totalRecord` 逐页精确对账（`bots-parsers.ts:500-515`）。预计人数底线 180 和 130（`M/20260613205733…:17-18`）。审计 200 和 127，无偏差问题。
4. **榜单字段**：
   - 已解析：MDD（`thirtyMaxDrawdown`，30 天）、交易对作昵称、头像 `accountUrl`。
   - 进 `traders.meta.bot`：策略类型、方向、创建时间、运行天数、分润比例、所有者（`bots-parsers.ts:528-562`）。
5. **主页**：一次请求 `tradeStrategyInfo {strategyId}` 返回全部窗口，每会话缓存（`bots.ts` 约 `:486-527`）。
   - 已抓：7 天和 30 天的 ROI、PnL；累计块的 ROI、PnL、跟单者总收益、跟单总人数、跟单者投入资金（`bots-parsers.ts:606-669`）。
   - 曲线：机器人自身约 30 天的 ROI 与 PnL 曲线，以及跟单收益走势，都只存在 30D 窗口下（`:674-686`）。跟单收益走势图**已抓**，满足规格。
   - 主页契约只有 7 和 30（`AD/bitget/bots-profile-capture-contract.ts:71`）。
6. **明细**：只有 copiers，一次请求 `followRank`，逐人名单；`copier_table_depth='top10'`（`bots.ts:414-421`；`M/20260729014000…:269-277`）。positions、历史、订单、划转：交易所不提供。
7. **抓取方式**：浏览器同源请求。出口 `local`。
8. **身份与展示**：ID 是 `strategyId`，即机器人实例。`copy-trade.ts` 没有 `bitget_bots_*` 键。
9. **现状标记**：2026-12-14 起进入公开榜，只排 7D 和 30D，不进综合榜（`M/20261214205040…:1-5`）。
10. **差距**：
    - 上线前：确认 90D 的口径冲突；补逐人链接。
    - 上线后：自创建以来窗口在详情页的展示；copiers 改汇总。

## 9. okx_futures / okx_spot（规格 7.9）

**以下内容全部从适配器代码、夹具和注释整理，没有实际打开 OKX 页面。**

1. **入口与列表**：OKX 官方公开接口，不是网页。
   - `GET https://www.okx.com/api/v5/copytrading/public-lead-traders?instType=<SWAP|SPOT>&sortType=overview&limit=20&page=<n>[&dataVer=<第一页返回值>]`（`AD/okx/index.ts:255-283`）。
   - 合约用 `instType=SWAP`，现货用 `SPOT`（`:111-119`）。排序默认 `overview`，可由 `meta.sort_type` 改（`:262`）。
   - 网页入口：迁移和种子里 `leaderboard_url` 为空（`M/20260610223356…:298-303`），仓库里没有记录网页地址。
   - **抓的不是网页的全量榜。** 注释写明网页内部接口 `/priapi/v5/ecotrade/public/follow-rank` 约 84 页、成员更多，但未使用（`index.ts:37-39`）。官方接口只给约 10 页乘 20。
2. **窗口**：
   - 原生只有 90D，榜上的指标是近 90 天数字（`index.ts:14-16,256-258`；`M/20261115160917…:217-221`）。
   - 7D、30D 是派生榜，用主页统计对 90D 成员重新排序（机制见第 0 节）。
   - 主页接口支持 `lastDays=1|2|3`，对应 7、30、90 天（`index.ts:99`），所以三个窗口的主页数据能拿到。
3. **翻页与人数**：
   - 每页 20（接口硬上限，`index.ts:73`），页数上限 60（`:74`），读到上游给的 `totalPage` 为止。
   - 第 2 页起带上第 1 页的 `dataVer`，保证整榜是同一份快照；不允许任何重复行（`:88-95`）。
   - 人数：上游只报页数、不报总人数。审计实测 154 和 114。若以网页为准，约 84 页乘 20 约 1,680 人，官方接口只覆盖其中一小部分。这是"抓的列表和网页列表不是同一个"。84 页这个数只来自一处注释，时间未注明。
4. **榜单字段**（夹具 `AD/okx/__tests__/fixtures/board-capture-swap.json`；解析 `AD/okx/parsers.ts:127-176`）：
   - 接口返回：`uniqueCode`、`nickName`、`portLink`（头像）、`pnl`、`pnlRatio`、`winRatio`、`aum`、`copyTraderNum`、`accCopyTraderNum`、`maxCopyTraderNum`、`leadDays`、`copyState`、`ccy`、`traderInsts`、`tradFiTrader`、`pnlRatios[]`（ROI 小曲线）。
   - 已解析：ROI（`pnlRatio`×100）、PnL、胜率（`winRatio`×100）、AUM、跟单人数；小曲线解析为 90D 的 ROI 序列（`:187-205`）。
   - 胜率是盈利天数占比，不是按笔，已带口径标记（`:36-44`）。
   - 只留在 raw：累计跟单人数、名额上限、带单天数、是否 TradFi 交易员。
   - 榜上没有：回撤、Sharpe。
5. **主页**（接口见 `index.ts:299-332`；夹具 `profile-bundle.json`）：按窗口抓。
   - `public-stats?instType&uniqueCode&lastDays`：返回 `winRatio`、`profitDays`、`lossDays`、`curCopyTraderPnl`、`investAmt`、`avgSubPosNotional`、`ccy`。
   - `public-pnl?instType&uniqueCode&lastDays`：每日累计 `pnl` 与 `pnlRatio` 序列。窗口的 ROI 和 PnL 取最新一点。
   - `public-preference-currency?instType&uniqueCode`：币种占比，每会话缓存。
   - 已抓：ROI、PnL、胜率、跟单者收益、币种偏好、ROI 与 PnL 曲线；extras 里有盈利天数、亏损天数、投入金额、平均仓位名义值（`parsers.ts:216-281`）。
   - 抓不到（公开接口没有）：回撤、Sharpe、笔数、持仓时长（`parsers.ts:249-259`；`SOURCE_FIELD_MATRIX.md:212-217`）。
   - 主页契约只认证 ROI 和 PnL（`PROFILE_CAPTURE_EVIDENCE.md:229-236`）。
6. **明细**：
   - **只有合约有，现货没有。** 三个记录接口只支持 `instType=SWAP`，传 SPOT 返回 400；不传会默认成 SWAP，可能拿到同一 `uniqueCode` 的合约数据（`index.ts:32-35,121-126,233-238`）。
   - positions（合约）：`public-current-subpositions`，不分页，返回全部（`:335-350`）。字段见夹具 `positions.json`：`instId`、`posSide`、`lever`、`openAvgPx`、`markPx`、`margin`、`upl`、`uplRatio`、`openTime`。
   - position_history（合约）：`public-subpositions-history?limit=100&after=<subPosId>`，默认最多 5 页（`:96,377-427`）；只追加，按平仓时间与游标重叠即停。规格要求每人每次 20 页上限，这里是 5。
   - copiers（合约）：`public-copy-traders`，一次返回汇总块（`copyTotalPnl`、`copyTraderNumChg`、`copyTraderNumChgRatio`）加前 10 名逐人（夹具 `copy-traders.json`）。解析器只取逐人的 10 行，汇总块只留在 RAW（`AD/okx/copier-parser-v1.ts:35-62`）。
   - orders、transfers：公开接口没有（`index.ts:228-229`）。
7. **抓取方式**：纯 HTTP，不开浏览器（`index.ts:6-10,129-152`）。
   - 出口：原登记 `vps_sg`，2026-11-16 改为 `local`，理由是数据接口全球可访问，只是网页被地区隐藏（`M/20261116204359…:171-176`）。
   - 榜单每 2 小时抓一次（`M/20261215020055…:14-16`）。401/403/429 抛 `BlockedUpstreamError`（`index.ts:132`）。
8. **身份与展示**：ID 是 `uniqueCode`（16 位十六进制，合约和现货常共用同一个，`index.ts:34`）。逐人链接 `https://www.okx.com/copy-trading/trader/${traderId}`（`copy-trade.ts:28-29`）。
9. **现状标记**：
   - 原为 `blocked_pending_vps`，2026-11-15 负责人决定启用（`M/20261115170535…:147-158`）。
   - okx_futures 公开榜跟单人数 38% 为空，原因未知（`SOURCE_FIELD_MATRIX.md:330`）。
   - okx_spot 7D 派生行比交易所读数早约 15 到 16 小时（`ACCURACY_SPOT_CHECK.md:16`）。
10. **差距**：
    - 上线前：确定名单口径——官方接口约 150 人，还是网页内部接口约 84 页。
    - 上线前：规格要求"从 VPS 打开页面补全入口、人数"，这部分仓库里没有证据，需要一次线上取证。
    - 上线后：7D、30D 没有原生榜，只能派生，派生行的数据时间可旧到 48 小时；现货无明细；回撤和 Sharpe 标为"交易所不提供"；历史页数上限 5 对 20。

## 汇总表

| 来源                         | 规格要求窗口         | 原生窗口         | 派生窗口 | 榜单已解析字段                                 | 主页是否按窗口抓               | 明细层已实现                                         | 人数偏差最可能原因                              | 最大的差距                           |
| ---------------------------- | -------------------- | ---------------- | -------- | ---------------------------------------------- | ------------------------------ | ---------------------------------------------------- | ----------------------------------------------- | ------------------------------------ |
| binance_futures              | 7/30/90              | 7/30/90          | 无       | ROI、PnL、胜率、MDD、AUM、跟单者收益、跟单人数 | 是                             | 持仓、历史持仓（双排序）、订单、划转、跟单者（逐人） | 统计时间不同：上游总数从约 9.8k 涨到约 13k      | 预计人数过期；本地 Mac 出口          |
| binance_spot                 | 7/30/90              | 7/30/90          | 无       | 同上，缺胜率                                   | 是                             | 持仓、订单、跟单者（逐人）                           | 无偏差（-4%）                                   | 现货历史持仓和划转未接               |
| bybit_mt5                    | 7/30/90              | 7/30/90          | 无       | ROI、PnL、胜率、MDD、Sharpe                    | 统计一次返回三窗口；曲线逐窗口 | 持仓、历史持仓（仅最新 10 条）                       | 统计时间不同：29.6k 涨到 32.6k                  | 没有逐人链接；单榜约 2,040 个请求    |
| bybit_copytrade              | 7/30/90              | 7/30/90          | 无       | ROI、PnL、胜率、MDD、Sharpe、跟单人数          | 同上                           | 持仓、历史持仓（最新 50 条）、跟单者（逐人 50）      | 统计时间不同：8,781 降到约 7,000                | 现货无法从字段区分；历史不能翻页     |
| bitget_futures               | 7/30/90              | 7/30/90          | 无       | ROI、PnL、胜率、MDD、跟单人数                  | 是                             | 持仓、历史持仓、跟单者（逐人）                       | 过滤（只留 ROI 非零）加一人一行；口径与网页不同 | 持续下降的原因未查清                 |
| bitget_cfd                   | 7/30/90              | 7/30/90          | 无       | ROI、PnL、胜率、跟单人数                       | 是                             | 能力声明有，实际用的是合约接口                       | 无偏差（+5%）                                   | 没有窗口曲线；明细接口不对口         |
| bitget_spot                  | 7/30/90              | 7/30/90          | 无       | ROI、PnL、胜率、跟单人数                       | 现货主页接口未接               | 同 CFD                                               | 无偏差（-3%）                                   | 主页抓取实际不可用                   |
| bitget_bots_futures / \_spot | 7/30/90 加自创建以来 | 30（仅成员名单） | 7        | MDD、策略元数据                                | 一次返回 7、30、累计           | 跟单者（逐人）                                       | 无预计值                                        | 没有 90D（交易所的"90"被判为累计值） |
| okx_futures                  | 7/30/90              | 90               | 7、30    | ROI、PnL、胜率（按天）、AUM、跟单人数          | 是                             | 持仓、历史持仓（上限 5 页）、跟单者（前 10 逐人）    | 抓的不是网页全量榜                              | 名单口径只有约 150 人                |
| okx_spot                     | 7/30/90              | 90               | 7、30    | 同上                                           | 是                             | 无（公开接口只支持合约）                             | 同上                                            | 同上；无明细                         |

## 未查清清单

1. bitget_futures 90D 人数 8 天内从 1,433 降到 1,174 的原因。需要数据库里逐次快照的两段行数、排除行数、合并行数。
2. 这 11 个来源在生产的实际登记值：`status`、`serving_mode`、`deep_profile_topn`、`positions_topn`、`cadence_tier_b`、`meta.series_backfill_topn`、`meta.endpoints`、`meta.browser_channel`。迁移里只找到种子和上面引用的几处修改；binance 和 bybit 四个来源从 inactive 变成 active 的那一步不在迁移文件里（后续迁移只把"已 active/serving"当前置状态断言）。
3. bitget_spot 的主页是否通过 `meta.endpoints` 改写到了现货接口；bitget_spot 和 bitget_cfd 的持仓、历史、跟单者实际是否抓得到。
4. bitget 类型 2（UTA 组合）交易员的持仓和历史能否用 `traderUid` 拿到；其逐人链接是否能打开。
5. bitget 机器人榜 `orderType:3` 的含义（排序方式）。
6. binance_spot 的 Position History 和 Transfer History 是否存在公开接口。
7. binance_futures 网页"All Portfolios"在未取消 Smart Filter 时的页数，即规格 9,640 的口径。
8. bybit_copytrade 榜里是否真的没有现货带单。夹具样本小，需线上取样。
9. OKX 网页入口地址、网页上的窗口选项和页数。仓库只有一处注释提到内部接口约 84 页。
10. `copy-trade.ts` 里没有键的来源（bybit*mt5、bitget_cfd、bitget_bots*\*）在页面上实际显示什么链接。调用方在 `app/` 下，不在本次允许阅读的范围内。
