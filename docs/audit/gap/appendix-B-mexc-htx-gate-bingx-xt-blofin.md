# 逐来源对照（7.10–7.22，共 13 个来源）

只读完成，未联网、未连库、未改任何文件。路径约定：根目录 `/Users/adelinewen/arena-worktrees/phase4a-launch-scope/`；`A/` = `lib/ingest/adapters/`；`M/` = `supabase/migrations/`；`W/` = `worker/src/ingest/`。

## 0. 通用事实（所有来源共用，下面不再重复）

- **主页抓哪些窗口**：只抓「原生 ∪ 派生」窗口（`lib/ingest/sources.ts:56-64`）。所以 htx（登记原生 `{90}`、派生空）主页只抓 90D，7D/30D 不会去抓。
- **主页只抓榜单前 N 名**：Tier B 只抓每个榜 `deep_profile_topn` 名以内（`W/processors/tier-b-profiles.ts:1-7`，取人 SQL `lib/ingest/native-cohort.ts:156-163`）；长尾只在用户打开时按需抓（Tier C）。
- **派生榜**：成员 = 原生榜前 N 名去重，用主页统计排序，覆盖不到 90% 就不发布（`W/processors/derive-boards.ts:4-9, 33-38`）。这就是 mexc 7D 有 1000 人、30D/90D 只有 275 人的代码原因。
- **榜单翻页上限**：通用安全上限 5,000 页（`lib/ingest/fetch/capture.ts:1225`）；`meta.max_pages` 只是冒烟用，带上限的抓取不能通过人数证明（`lib/ingest/fetch/replay-capture.ts:97`）。本批没有适配器自设人数上限（binance_web3 的 60 页除外）。
- **限速与被拦截**：每源 1 请求 / `rate_budget_ms`（默认 2500ms，`M/20260610223356_arena_schema_and_dimensions.sql:77`）加 0–50% 抖动，被拦后指数退避 5s 起、封顶 120s（`lib/ingest/fetch/rate-limiter.ts:9-16, 41-43`）。401/403/429 算被拦（`rate-limiter.ts:83-85`），连续 2 次熔断 10 分钟后半开探测（`lib/ingest/fetch/circuit.ts:44-46, 68-80`）。
- **缺口**：没找到「连续 3 轮被拦截自动把来源改成暂停」的逻辑（在 `W/` 和 `lib/ingest/*.ts` 搜改 status 的代码，无结果）。规格 4.4 这条没实现。
- **曲线**存 `arena.trader_series` / `arena.trader_series_weekly`（`lib/ingest/serving/*.ts`）。
- **登记值不能只靠迁移还原**：种子里这 13 个源全是 `inactive`、`fetch_region='local'`（`M/20260610223356…sql:179-224, 225-255, 285-287`），之后改成 active、改 `deep_profile_topn`/`positions_topn` 的动作不在迁移里。当前值需要查库。
- **跟单者**：凡实现了 copiers 的适配器抓的都是**逐人名单**，不是只取汇总，与规格 2.4 默认相反。汇总数字（人数、跟单资金、跟单者收益）另从榜单行或主页取。
- **「去交易所查看」链接**（`lib/utils/copy-trade.ts:16-46`）与适配器自己记录的主页地址多处对不上，见各节第 8 项。键名是公开名还是内部 slug、由谁传入，未在本任务范围内核对。

---

## 7.10 mexc_futures

1. **入口与列表**：暖场页 `https://www.mexc.com/zh-CN/futures/copyTrade/home`（`A/mexc/index.ts:87`）。头注释写明这是确认过的真实地址，`futures.mexc.com/.../copy-trading` 是被 Akamai 挡住的死路（`index.ts:3-6`）。榜单接口 `GET https://www.mexc.com/api/platform/futures/copyFutures/api/v1/traders/v2?condition=[]&limit=100&orderBy=COMPREHENSIVE&page=N`（`index.ts:62, 236-239`）。`condition=[]` 无筛选，对应「全部交易员」（`index.ts:206-216`）。排序 COMPREHENSIVE，可用 `meta.list_order_by` 覆盖（`index.ts:231-232`）。AI 交易员页签只读名册作身份证据，不并入榜单（`index.ts:11-15, 212-215`）。
2. **窗口**：原生只有 7D，请求不带窗口；30/90 请求会直接抛错（`index.ts:218-220`）。30/90 是派生榜。主页按窗口抓 `SEVEN_DAYS/THIRTY_DAYS/NINETY_DAYS`（`index.ts:64-68, 275-301`）。能从主页补，但只补到前 N 名。
3. **翻页与人数**：每页 100（上游上限，超过回 code 600，`index.ts:163-164`），读到末尾空页为止，用「自报总数漂移 ≤0.5%、重复行 ≤40」证明完整（`index.ts:166-193`）。注释和迁移记录榜单约 7,100 人、71 页（`index.ts:168-169`；`M/20261118114254_mexc_futures_total_capture_contract.sql:16-22`）。规格的 23,640 是种子值，按每页 30 算的（`M/20260610223356…sql:181`）。**最可能原因：预计人数与接口现在的总数不是同一时间或同一口径**；翻页没翻完可以排除。旁证：11-30 文档记 8-16 那次 7D 为 9,936（`docs/data-plan-2026-11-30/01-sources.md:23`）。网页现在是否仍显示 788 页需要实测。
4. **榜单字段**：ROI、PnL、胜率、7D 回撤 `maxDrawdown7`、AUM `followCopyFunds`、当前跟单人数 `followers`、AI 标记（`A/mexc/parsers.ts:107-137`）。分数转百分比（`parsers.ts:50-54`）。风格标签、迷你曲线、`contractRateList` 等只留在 raw（`parsers.ts:135-137`）。
5. **主页**：每窗口 7 个请求：统计块、累计收益双曲线、每日盈亏、能力雷达、持仓时长按订单、持仓时长按仓位、合约偏好（`index.ts:287-301`）。解析 ROI/PnL/Sharpe/回撤/胜率/盈利笔数/总笔数/跟单者收益/跟单人数/AUM/分润比例/平均持仓时长/合约偏好（`parsers.ts:326-348`）。曲线三条（`parsers.ts:351-357`）。规格「持仓时长按订单、按仓位、每个窗口都点」：**已抓**。「按仓位」请求失败会被静默吞成 null（`index.ts:298-300`）。
6. **明细**：当前带单已实现，每页 20、上限 20 页（`index.ts:343-348`），只请求 `orderListType=ORDER`（`index.ts:352`），**「按仓位」那一半没抓**。历史带单每页 20、上限 20 页，遇游标重叠即停，只追加（`index.ts:390-411`）；同样没有按仓位的版本。成交、划转：上游无公开接口（`index.ts:201-202`）。每一笔的「详情」：没抓。跟单者：逐人名单，每页 10，上限 30 页、可扩到 100 页（`index.ts:415-462`；`lib/ingest/core/history-page-cap.ts:32`），注释「PII stored, never rendered」（`index.ts:21`）。
7. **抓取方式**：浏览器开一次页面拿 cookie，之后页内同源 JSON 回放（`index.ts:77-93`）；并行请求会被拒（code 510，`index.ts:172`）。种子出口 local。
8. **身份**：ID = `uid`（`parsers.ts:104-108`）；头像 `avatar`。链接模板 `https://futures.mexc.com/copy-trading/trader/${traderId}`（`copy-trade.ts:34`），是逐人链接，但域名正是适配器注释说的死路。
9. **现状**：种子 `url_tbd:true`、`leaderboard_url` 为 NULL（`M/20260610223356…sql:180-183`）。11-30 文档：8-16 起停采、采集契约当日才生效（`01-sources.md:23`；`docs/data-plan-2026-11-30/02-identities-and-tables.md:121`）。
10. **差距**：上线前——(a) 规格要求确认的列表页地址，代码答案是 `www.mexc.com/{locale}/futures/copyTrade/home`；(b) 预计人数应改为约 7,000 量级，先实测网页页数；(c) 30D/90D 只有前 N 名，规格 1.4 要求全员补齐。上线后——明细的按仓位视图和逐笔详情；跟单者改成只取汇总；逐人链接域名核对。

## 7.11 binance_web3_bsc

1. **入口**：`GET https://web3.binance.com/bapi/defi/v1/public/wallet-direct/market/leaderboard/query?chainId=56&period={7d|30d|90d}&tag=ALL&pageNo=N&pageSize=25`（`A/binance-web3/index.ts:41-44, 166-169`）。**抓的是 All**：Hot = MPC 默认列表，All = `tag=ALL`（`index.ts:11-14`）。无排序参数，按接口默认序。
2. **窗口**：7/30/90 全原生，无派生。
3. **翻页**：每页 25（接口上限），按 `data.pages` 读完，末尾重读第 1 页验证没变，重复行容忍 0（`index.ts:55-69`）。页数硬上限 60（`index.ts:45, 120-126`）。接口翻页后才过滤行，中间页会不满（`index.ts:149-152`）。偏差 -7% 在范围内。注意三个窗口人数差别很大（11-30 记 126/251/433，`docs/data-plan-2026-11-30/03-publication-funnel.md:63`），一个预计人数套不了三个窗口。登记预计人数被改过成 400（`M/20260613205733_p0_sources_expected_count_floors.sql:15`）。
4. **榜单字段**：已实现 ROI、已实现 PnL、胜率、成交量、KOL 标记、推特链接（`A/binance-web3/parsers.ts:189-222`）。`balance` 是 BNB 数量不是美元，故不当 AUM（`parsers.ts:211-214`）。每日盈亏迷你序列和代币分布留在 raw，榜单行另出 `pnl_daily`、累计 `pnl` 两条序列（`parsers.ts:280-281`）。
5. **主页**：**没有**。地址页回 202 挑战，三种抓法都失败（`index.ts:16-22`；`docs/DATA_COMPLETENESS_PLAN_2026-07-08.md:46`）。规格的 Active Positions、Realized PnL、Transaction History：都抓不到。
6. **明细**：全部未实现（`index.ts:139-146, 192-207`）。
7. **抓取方式**：纯 HTTP，Node `fetch` 加固定 UA 头，不走浏览器，这条路径不做配速（`index.ts:80-90`）。
8. **身份**：ID 和 `walletAddress` 都是完整 `0x` 地址，转小写后保存；非 `0x` 开头的行丢弃（`parsers.ts:184-199`）。**完整地址已保存**。链接：`binance_web3` 键指向 `https://www.binance.com/en/copy-trading/lead-details/${traderId}`（`copy-trade.ts:19`），这是跟单主页模板，套钱包地址是错的；`getDexUrl` 里没有 binance_web3（`copy-trade.ts:55-64`）。
9. **现状**：胜率曾因近似值被隔离（`M/20260715212448_quarantine_approximate_onchain_win_rate.sql`）、部分 PnL 序列被移除（`M/20260715222304_remove_partial_onchain_pnl_series.sql`），细节未展开。
10. **差距**：上线前——名单层符合规格；逐人链接模板错误，应改成 web3 钱包页或区块浏览器。上线后——主页三个页签被反爬挡住，需决定走链上自算还是放弃。

## 7.12 coinex_futures

1. **入口**：暖场 `https://www.coinex.com/en/copy-trading/traders`；榜单 `GET https://www.coinex.com/res/copy-trading/public/traders?data_type=profit_rate&time_range=DAY{7|30|90}&hide_full=0&page=N&limit=100`（`A/coinex/index.ts:48, 70, 84-88`）。按收益率排序，不隐藏满员。
2. **窗口**：7/30/90 全原生（`index.ts:50-54`）。
3. **翻页**：每页 100，总数模式（`index.ts:101-107, 129`）；总数为 0 视为上游错误（`index.ts:94-115`）。
4. **榜单字段**：ROI、PnL、胜率、回撤、AUM（`A/coinex/parsers.ts:118-138`）。榜单有但没取：`trade_count`、`cur_follower_num`（`docs/SOURCE_FIELD_MATRIX.md:271`）。
5. **主页**：每窗口 5 个请求（`index.ts:182-196`）。其中 `trader-detail`、`trade-data` 不带窗口参数（`index.ts:183, 186`），所以 Data Overview 统计块是否随窗口变化**未查清**；只有三条序列带 `time_range`。序列：pnl、pnl_copiers、pnl_overall、aum；ROI 序列写死在 30（`parsers.ts:228-245`）。
6. **明细**：当前持仓单页；Lead History 每页 10、上限 20 页、游标重叠即停；跟单者逐人名单，上限 30 页（`index.ts:219-322`）。成交、划转无。
7. **抓取方式**：浏览器暖场加页内回放。
8. **身份**：ID = `trader_id`。链接 `https://www.coinex.com/copy-trading/trader/${traderId}`（`copy-trade.ts:40`），与适配器记录的主页 `/en/copy-trading/traders/data/{trader_id}`（`index.ts:4`）不同。
9. **暂停原因**：
   - 接口回 `{code:0, data:{data:[], total:0}}`，2026-06-29 首见，11-15 从美国 IP 再见（`index.ts:94-99, 151-154`）。
   - 文档结论是上游停服：「无参数 total:0 + 真浏览器 302 到首页、0 XHR（2026-07-01）→ 上游停服，删/停」（`docs/DATA_COMPLETENESS_PLAN_2026-07-08.md:45`）；「coinex（上游榜单已下线）」（`docs/data-plan-2026-11-30/01-sources.md:61, 96`）；最后成功 06-25/06-30（`01-sources.md:28`；`02-identities-and-tables.md:116`）。
   - **两种解释并存**：适配器注释把空榜归为地域门控，`docs/LAUNCH_CHECKLIST.md:97` 也写「coinex 与 htx 两个因地域未验证」。是真下线还是只对本机出口空，代码定不了，需要从非美国出口实测规格里那个入口。
10. **差距**：上线前——不在抓，按规格第 9 节第 6 条默认不展示；先从海外出口确认入口是否还活。上线后——若恢复，核对主页统计块是否分窗口，补榜单未取的两个字段。

## 7.13 htx_spot / 7.14 htx_futures（同一适配器，`meta.boardKey` 区分）

1. **入口**：暖场 `https://www.htx.com/en-us/copytrading/{futures|spot}`；规格里的 `futures.htx.com` 现在 301 跳到 www（`A/htx/index.ts:6-7, 100-105, 111`）。榜单 `GET {origin}/-/x/hbg/v1/{futures|spot}/copytrading/rank?rankType=1&pageNo=N&pageSize=50`（`index.ts:65-67, 147-154`）。
2. **人数偏差的答案——抓的列表不是同一个**：
   - 默认 `rankType=1`（`index.ts:149`），注释：「rankType 1 = PnL(%) 排序 = 全量；默认的 All Traders 页签 rankType=0 是精选子集」（`index.ts:13-15`）。
   - 解析器注释直接点名：「调研的 60/24 来自那个子集」（`A/htx/parsers.ts:14-16`）。
   - 所以规格数的是 rankType=0 的页面（60 / 24），我们抓的是 rankType=1 的全量（542 / 1,364）。可用 `meta.list_rank_type` 切换（`index.ts:149`）。
   - 总数模式，接受行数须等于 `data.totalNum`（`index.ts:121-127`），不存在多抓或重复。
   - 归类：**抓的列表不是同一个**。需要 owner 决定以哪个为准。网页上能否切到 rankType=1 的视图，未实测。
3. **窗口**：只有 90D。请求不带窗口，传入的 timeframe 只是标签（`index.ts:140-141`）。榜单行只有 `profit90`/`profitRate90`，没有别的窗口字段（fixture `A/htx/__tests__/fixtures/board-pnl-currency-probe-20261201.json` 的行键）。
4. **7D/30D 能否从主页补——统计数字补不了**：
   - 主页统计块 `trader-performance` 是全期口径，`period` 参数被忽略（`parsers.ts:19-21, 177-182`），并标了 `stats_scope='all_time'`（`parsers.ts:194`）。
   - 这份全期数字被写进了 90D 那一行的 roi/pnl（`parsers.ts:215-219`），是口径风险。
   - 分窗口的只有两张图：收益率曲线、每日盈亏，`period` 0=24h/1=7d/2=30d/3=90d（`index.ts:54, 201-206`）。理论上可从曲线末点推 7D/30D 的 ROI、从每日盈亏求和得 PnL，但这属于自己算，现在没做；而且主页只抓 90D（见第 0 节）。
5. **榜单字段**：ROI、PnL、胜率、回撤、AUM、当前跟单人数、`userSign`（`parsers.ts:92-127`）。`copyProfit`、名额、迷你曲线留 raw。
6. **主页字段**：4 个请求（`index.ts:195-206`）。解析 ROI/PnL/回撤/胜率/盈亏笔数/跟单者收益/跟单人数/AUM/分润/平均持仓时长/币种偏好，Sharpe 无（`parsers.ts:212-235`）。曲线 `roi`、`pnl_daily`（`parsers.ts:239-243`），没有累计 PnL 曲线。
7. **明细**：Position 已实现，单页（`index.ts:222-237`）。History 每页 10、上限 20 页、游标重叠即停（`index.ts:264-283`）。Followers 需登录，未实现（`index.ts:137`）；规格只要汇总，汇总已从榜单和主页拿到。成交、划转无。
8. **抓取方式**：浏览器暖场加页内回放；回放必须用页面实际落地的域名，否则 CORS 失败（`index.ts:96-105`）。
9. **身份**：ID = `uid`；主页接口用 `userSign` 路由，存在 `traderMeta.user_sign`（`parsers.ts:29-31, 125-127`）。链接只有 `htx` / `htx_futures` 两个键，指向 `https://futures.htx.com/en-us/copytrading/futures/detail/${traderId}`（`copy-trade.ts:30-31`）；**没有 `htx_spot` 键**。适配器记录的主页是 `/en-us/copytrading/{board}/trader/{userSign}`（`index.ts:8`），用的是 userSign 不是 uid，现有模板很可能打不开。
10. **差距**：上线前——(a) 确认 60/24 与 542/1,364 以哪个列表为准，更新预计人数；(b) 90D 行里混入全期主页数字的风险要进数据校验；(c) 7D/30D 按规格 1.1 显示「该交易所不提供」，或决定是否允许从曲线推算。上线后——逐人链接改用 userSign、补 htx_spot；补累计 PnL 曲线。

## 7.15 gate_futures / 7.16 gate_cfd（同一适配器）

1. **入口**：
   - 合约：`GET https://www.gate.com/apiw/v2/copy/leader/list?sub_website_id=0&order_by=profit_rate&sort_by=desc&is_curated=0&private_type=0&cycle={seven|month|threemonth}&label_ids=&status=running&style_label_code=&full_ranking=1&smart_filter=0&profit_type=total_profit&cycle_type=total&max_profit=5000000&min_profit=0&max_follow_profit=5000000&min_follow_profit=0&page=N&page_size=12&is_favorite=false`（`A/gate/index.ts:153-163`）。`full_ranking=1`、`is_curated=0` 是全量榜，窗口对应筛选弹窗里的隐藏选项（`index.ts:6-8`），按收益率降序。
   - CFD：`GET https://www.gate.com/apiw/v2/copy_tradfi/leader/list?sub_website_id=0&page=N&page_size=12&order_by=follow_profit&sort_by=desc&cycle={7|30|90}&is_favorite=false`（`index.ts:165-172`），按跟单者收益降序，无其他筛选。
   - 规格里 CFD 的 `w.gate.com` 已解析不了，暖场回退到 `www.gate.com/zh/copytrading/tradfi`（`index.ts:76-90`）。
2. **窗口**：两个榜 7/30/90 全原生。
3. **翻页与人数**：每页 12，读到不满页为止，总数漂移 ≤1%、重复 ≤30 行才算完整（`index.ts:193-228`）。注释记两个榜各约 430–700 人、36–58 页（`index.ts:196`）。
   - **gate_futures（预计 168–180，实测 566）**：全量榜约 47 页，网页的 14–15 页很可能是另一个视图，例如精选或默认筛选。代码能证明我们请求的是 `full_ranking=1&is_curated=0`，网页那个视图用什么参数没有证据。归类：抓的列表不是同一个，或预计人数数错，需实测。
   - **需要核实的一点**：合约请求带 `min_profit=0`、`min_follow_profit=0`（`index.ts:160`）。如果上游按字面过滤，亏损交易员会被排除；仓库里没有证据说明这两个参数的实际效果。
   - **gate_cfd（预计 2,580，实测 531）**：请求无筛选，读到末页，自报总数与去重行数一致才通过。代码侧找不到漏抓的途径。归类：预计人数本身可能数错，或网页显示的是别的列表（215 页 × 12 与接口 `totalcount` 约 470–531 差 5 倍）。**未查清**，需实测网页页数。
4. **榜单字段**：ROI、PnL、胜率、Sharpe、AUM、当前跟单人数；回撤只在合约榜取，CFD 的 `max_drawdown` 语义不明、每行都是 0，只留作未验证的 extras（`A/gate/parsers.ts:88-133`）。小数乘 100 转百分比（`parsers.ts:47-51`）。
5. **主页**：
   - 合约：`trader/detail/{id}` 一次带全部窗口块，加 `profit_chart?data_type=` 和 `position_composition?data_type=`，按窗口各抓一次（`index.ts:331-360`）。
   - **简单收益率 / 净值收益率两种都抓了**，但只是数值：`simple_profit_rate` → roi，净值 `profit_rate` → `extras.roi_net_value`（`parsers.ts:168-169, 185, 221`）。**曲线只有一种**，取 `profit_chart` 的 `profit_rate`，没有切换模式的请求参数（`parsers.ts:257-279`）；这条曲线是简单还是净值口径**未查清**。
   - 其余字段：PnL、Sharpe、回撤、胜率、盈利笔数、总笔数、跟单者收益、跟单人数、AUM、成交量、市场偏好（`parsers.ts:221-235`）。盈亏图表已抓：`pnl`、`pnl_daily`、`lead_size`。
   - **持仓时长偏好没抓**：注释「only per-position scatter is exposed」，值恒为 null（`parsers.ts:234`）。
   - CFD：`trade/info?cycle=`、`lead/info`、`yield?cycle=`，按窗口抓（`index.ts:294-317`）；回撤置空（`parsers.ts:330`），无偏好图。规格「顶部五个页签」：带单数据已抓，其余见下。
6. **明细**：
   - 合约：当前带单每页 50、上限 20 页，超出则整体拒绝（`index.ts:392-410`）；历史带单、成交记录、划转记录每页 10、上限 25 页，遇游标重叠即停，成交和划转支持从断点向后续抓（`index.ts:439-441, 479-481, 539-542`）。四种都有，符合规格。跟单用户只取前 10 名一页（`index.ts:521-522`），仍是逐人行。
   - CFD：历史持仓和公开跟单者有；当前持仓、成交、划转需登录，抓不到（`index.ts:17-19, 381-385, 428-429`）。
7. **抓取方式**：gate.com 由 Akamai 挡住内置 Chromium，必须用真 Chrome 通道（`meta.browser_channel=chrome`），页内同源回放（`index.ts:21-24`）。
8. **身份**：ID = `leader_id`。链接只有 `gateio` 键：`https://www.gate.io/strategybot/trader/${traderId}`（`copy-trade.ts:35`），路径是策略机器人，不像跟单主页；**没有 gate_cfd 键**。
9. **现状**：11-30 gate_futures 的 7D 因上游 HTTP 错误被隔离（`docs/data-plan-2026-11-30/01-sources.md:31`）；gate_cfd 回撤已清除（`M/20261125183157_clear_gate_cfd_unverified_mdd.sql`）；gate_cfd 没有主页契约（`docs/SOURCE_FIELD_MATRIX.md:124`）。
10. **差距**：上线前——(a) 两个预计人数都要实测重定；(b) 核实 `min_profit=0` 是否把亏损交易员挡在榜外。上线后——净值口径的曲线、持仓时长偏好、CFD 另外四个页签；跟单者去掉逐人；逐人链接模板。

## 7.17 bingx_futures / 7.18 bingx_spot

1. **入口**：页面 `https://bingx.com/en/CopyTrading`（`A/bingx/index.ts:113`）。榜单 `POST {轮换域名}/…/copy-trade-facade/v1/trader/search?pageId=N-1&pageSize=12&sort=accEarning&order=desc`，请求体必须正好是 `{filterDays:30, conditions:[]}`（`index.ts:144-166, 184-192`）。页面默认请求带 `rankType=recommend`，只有 99 行精选；**去掉 rankType 才是 All Traders**，约 1,100 个账户（`index.ts:15-19`）。按 30 天 PnL 降序。
2. **窗口——规格要求「三个窗口分别抓」，实际不是**：只有一个 30 天榜，每行自带 7/30/90 三套数字。7D、90D 榜是「30 天榜的成员、30 天榜的顺序」配各自窗口的数值，不是独立排名的榜（`index.ts:21-25, 330-335`；`M/20261204140446_promote_bingx_futures_rank_serving.sql:14-16`）。`filterDays` 在签名请求体内，改不了。
3. **翻页与人数（预计 2,076，实测 1,090）**：每页最多 12 行，页数按 `ceil(total/12)` 算，重复行容忍 0，首页重读校验（`index.ts:63-99`）。
   - `data.total` 约 1,100，但每页只有 8–12 行，实际读到约 1,012–1,020 行；差的约 80 行被假定为榜单翻页后隐藏的行，**注释自己标明是假设、未证实**（`index.ts:73-83`）。
   - 登记预计人数已从 2511 改为 1012（`M/20261202212443_bingx_futures_attempt_bound_capture_contract.sql:56`）。
   - 规格的 173 页对应 2,076；接口现在约 92 页（`M/20261202212025_bingx_futures_rate_budget_step1.sql:5`）。归类：**预计人数与当前榜单不是同一时间或同一视图**（网页可能把 Standard Futures 等页签一并计入，未证实）；翻页没翻完可以排除。
   - 一行是一个跟单**账户**不是一个人，一个 uid 可带多个账户，1,005 个 uid 里有 7 个带两个（`A/bingx/parsers.ts:123-128`）。
4. **榜单字段**：ROI、PnL、胜率、回撤、Sharpe（各取所请求窗口）、权益当 AUM、跟单人数、跟单者收益、盈利仓位数、总仓位数，以及盈亏比、累计跟单人数、名额上限等 extras（`parsers.ts:276-350`）。
5. **主页**：**没有主页抓取**，`profile: false`，`getProfile` 返回空（`index.ts:318-322, 385-389`）。规格要求列清的三个产品页签 × 五个内容页签里：Overview 的窗口模块没抓，曲线没抓，Standard Futures 没抓（`index.ts:3`）。
6. **明细**：Positions、Trades（作为 orders）、Copier Data、Transfer Records 四种都靠打开详情页、点页签、截浏览器自己的签名响应，**只能拿到第一页**，无法续抓（`index.ts:412-467, 474-480`）。没有历史持仓接口（`index.ts:320-321`）。跟单者拿不到总数，每次都按上限错误处理（`index.ts:455-457`）。
7. **抓取方式**：真实页面加点击截取签名请求，再回放；签名约 12 分钟有效，接口域名轮换（`index.ts:5-13, 101-137`）。`rate_budget_ms` 已降到 1000，一轮约 2.5 分钟（`M/20261202212025…sql:2-14`）。
8. **身份与归属**：ID = `"{uid}_{apiIdentity}"`（`parsers.ts:123-149`）。详情页按 `accountEnum` 区分产品：合约 `BINGX_SWAP_FUTURES`、现货 `BINGX_SPOT`（`index.ts:221-239`），所以合约来源的明细只读永续账户，不会混入现货。这回答了规格的「归属」问题，前提是 `boardKey` 配对。链接 `https://bingx.com/en/CopyTrading/tradeDetail/${traderId}`（`copy-trade.ts:36-37`），而适配器用的详情地址是 `bingx.com/en/CopyTrading/{uid}?accountEnum=…&apiIdentity=…`（`index.ts:236-239`）；把带下划线的账户 ID 直接塞进 tradeDetail 路径很可能打不开。
9. **bingx_spot 为什么是 blocked_pending_vps**：
   - 现货榜是另一个接口，**没有可证明完整的抓取实现**，调用即抛错「only the futures board has an attempt-bound capture (#864)」（`index.ts:27, 337-339`）；回放模板校验也只认合约接口（`index.ts:139-166`）。
   - 数据库约束仍禁止 bingx_spot 进入公开榜（`M/20261204140446…sql:26-28`）。
   - 文档归因：「等 VPS」「需要真实浏览器/VPS」「从没采过」（`docs/data-plan-2026-11-30/01-sources.md:61, 96`；`02-identities-and-tables.md:119`）。
   - 这个状态值不是迁移设的：种子是 inactive（`M/20260610223356…sql:229-232`），迁移只是从 10-30 生产备份里观察到它（`M/20261111135302_quarantine_bingx_rank_authority_blocked_spot.sql:3-6`）。谁在什么时候设的，**未查清**。
10. **差距**：上线前——(a) 7D/90D 不是独立排名的榜，只在 30 天榜上的人里出现，要在方法说明里写清或接受；(b) 预计人数改约 1,000，并核实那约 80 行隐藏行。上线后——主页全部模块；明细只有第一页；现货榜要先写抓取实现；逐人链接模板。

## 7.19 xt_futures / 7.20 xt_spot

1. **入口**：
   - 合约：`GET https://www.xt.com/fapi/user/v1/public/copy-trade/leader-list-v3?page=N&ps={page_size}&sortType=INCOME&days={7|30|90}&sortDirection=DESC&canFollow=false&nickName=&elite=false`（`A/xt/index.ts:6-11, 149-156`），按收益额降序。
   - 现货：`GET https://www.xt.com/sapi/v4/account/public/copy-trade/leader-list-v2?sortType=INCOME_RATE&days=…&sortDirection=DESC&limit=200&canFollow=false&nickName=&elite=false`（`index.ts:114-122`）。
   - **View All Traders**：不带参数的 v2 只回精选前 10；我们直接调完整榜接口，等价于点了 View All，不需要点击（`index.ts:23-27`）。`elite=false`、`canFollow=false` 即不筛选。
2. **窗口**：7/30/90 全原生，`days` 参数。
3. **翻页**：
   - 合约：总数模式；`page_size` 已登记为 5000，一次请求拿完整榜（1,969 人，`M/20261118150737_public_boards_larger_served_pages.sql:4, 18-19`）。偏差 +5%，正常。
   - 现货：接口不翻页，`limit` 只返回前 N 名；一次请求 `limit=200`（`index.ts:111-122`）。全零行由解析器丢弃（`A/xt/parsers.ts:86-93, 124-126`）。规格「只抓前 3 页约 30 人」没有按页实现，靠丢全零行达到类似结果；种子里的 `degenerate_page_stop:3`（`M/20260610223356…sql:239-240`）没有代码读取（在 `A/xt/` 里搜不到）。
4. **榜单字段**：ROI、PnL、胜率、回撤 `maxRetraction`、跟单人数、Lead AUM，以及跟单者总收益、交易天数、跟单增长等 extras（`parsers.ts:101-168`）。
   - `maxRetraction` 大于 1 的值：注释解释为超过 100 个百分点的回撤，由下游 `boundPct` 在入库时拒绝，不做缩放（`parsers.ts:155-158`）。
   - 榜单行自带累计收益率曲线 `chart`，解析成 `roi` 序列（`parsers.ts:176-243`）；曾有把它当 PnL 的问题，已隔离（`M/20261214210313_quarantine_xt_board_chart_pnl_series.sql`）。
   - 规格提到 96% 的行 ROI 和 PnL 都是 0：合约榜的解析器不丢全零行，只有现货丢（`parsers.ts:124-126`），所以全零行会原样进库。
5. **主页**：`leader-detail-v2`，加 `leader-stats?recentDays=` 和 `leader-symbol-prefer?recentDays=`，按窗口抓（`index.ts:187-209`）。解析 ROI/PnL/回撤/胜率/盈利笔数/总笔数/跟单者收益/跟单人数/AUM/平均持仓时长/币种偏好，Sharpe 无（`parsers.ts:303-322`）。后两个请求失败会被静默吞成 null（`index.ts:198-209`）。**主页不出曲线**，曲线只来自榜单行（`parsers.ts:180-181`）。规格「Performance 每个模块都能选窗口」：统计已抓，各模块的图表没抓。
6. **明细**：History 已实现，每页 20、上限 10 页、游标重叠即停（`index.ts:245-301`），比规格的 20 页上限少。Follower 是逐人名单，上限 10 页。**Current Orders（Details、Total 两个选项）抓不到**：公开接口返回空，判定为需登录（`index.ts:95-99, 228-230`）。成交、划转无。
7. **抓取方式**：纯接口，不签名、不需要页面（`index.ts:3, 146`）。种子出口 local。
8. **身份**：ID = `accountId`。链接 `https://www.xt.com/en/copy-trading/trader/${traderId}`（`copy-trade.ts:41`），逐人；路径是否正确未实测。合约和现货共用一个 `xt` 键，没有按品类区分。
9. **xt_spot 为什么 inactive**：迁移 `M/20261127094031_xt_spot_out_of_serving.sql:5-16` 写明——现货榜不翻页、一次返回全榜、用全零占位行垫尾（2026-11-15 实测 201 行里 198 行是占位）；解析器按设计丢弃占位行，于是「接受行数 = 上游总数」和「穷尽」两种完整性证明都不可能成立，适配器拒绝做带证明的抓取（`index.ts:133-144`），每轮都失败，所以改为 inactive + shadow。预计人数也曾从 84 降到 25（`M/20260613205733…sql:20`）。迁移头写着「Generated only; not applied」，生产是否已应用需查库。
10. **差距**：上线前——合约名单层符合规格；全零行的处理等阶段 3 结论。上线后——当前带单抓不到；History 页数上限 10 小于规格的 20；现货要恢复需要一种允许丢占位行的完整性判定（例如只认非零行）；跟单者去掉逐人。

## 7.21 blofin_futures / 7.22 blofin_spot

1. **入口**：合约 `POST https://blofin.com/uapi/v1/copy/v2/trader/list`，现货 `POST https://blofin.com/sapi/v1/spot_copy/trader/list`（`A/blofin/index.ts:88-92`）。请求体 `{hide_full_portfolios:0, sort_field:"roi", range_time:"1"|"2"|"3", sort_order:"DESC", nick_name:"", trading_bots_type:[], tag_list:[], page_num, page_size, pnl_lower:"", pnl_upper:"", copier_pnl_lower:"", copier_pnl_upper:""}`（`index.ts:158-172`）。所有筛选留空、不隐藏满员、不限机器人类型，即全部交易员；按 ROI 降序。
2. **窗口**：7/30/90 全原生，`range_time`（`index.ts:99`）。
3. **翻页与人数**：每页默认 20（`index.ts:149`），总数模式，接受行数必须等于 `data.page_total`（`index.ts:119-126`），多抓或少抓都通不过。
   - **blofin_futures（预计 1,656，实测 320）**：请求无筛选且总数已核对，代码侧没有漏抓途径。接口自报总数：11-21/22 全榜实测 576 人（`docs/PROFILE_CAPTURE_EVIDENCE.md:381`；`A/blofin/parsers.ts:117-119`），11-30 为 334（`docs/data-plan-2026-11-30/01-sources.md:37`），审计 320。归类：**预计人数与接口总数不是同一个列表，或预计人数数错**；网页 `?tab=allTraders` 的 138 页用的是不是同一接口同一参数，**未查清**，需实测。另外榜单本身 9 天内从 576 降到 334，说明波动也很大。
   - **blofin_spot（预计 84，实测 156）**：同样是总数模式，无重复途径。11-30 记三个窗口 132/151/157（`01-sources.md:38`），与审计 156 一致。归类：预计人数数错或统计时间不同（7 页 × 12 = 84 对应的是更早或带筛选的视图），需实测。
4. **榜单字段**：ROI、PnL、Sharpe、AUM、当前跟单人数；回撤在窗口内无成交时是上个活跃窗口带过来的值，置空并记到 `extras.carried_mdd`；胜率只在合约榜读、且 0 置空，现货榜不读（`parsers.ts:115-160`）。榜单行自带累计 ROI 曲线，解析成 `roi` 序列（`parsers.ts:312`）。
5. **主页**：4 个请求，`stat_period` = D7/D30/D90 按窗口抓（`index.ts:100-101, 239-246`）。
   - 合约走 `/uapi/v1/copy/`，现货走 `/sapi/v1/spot_copy/`；注释明确说合约路由会把现货 uid 答成他的合约账户，不能存成现货数据，所以主页分开了路由（`index.ts:93-97, 213-217`）。
   - 解析 ROI/PnL/Sharpe/回撤/胜率/盈利笔数/总笔数/成交量/币种偏好，以及 sortino、calmar、波动率、年化等 extras；跟单者收益、跟单人数、AUM 在主页置空，靠榜单行（`parsers.ts:204-253`）。曲线 roi、pnl（`parsers.ts:274-285`）。任一请求失败被静默吞成 null（`index.ts:237`）。
6. **明细——有一处归属问题**：Current Positions、Trade History、Copiers 三个请求**一律走合约路由** `https://blofin.com/uapi/v1/copy/…`，函数连 `src` 都没用（`index.ts:270-286, 290-310`）。按第 5 项同一段注释的逻辑，**blofin_spot 交易员的持仓、历史、跟单者拿到的会是他的合约账户数据**。这是代码推断，需要实测确认。
   - 三种都只抓第一页（`limit:50, page:1`），不翻页、没有游标、不续抓（`index.ts:282, 306`）。
   - 跟单者是逐人名单，昵称已打码。成交、划转无接口（`index.ts:50-52`）。
   - **Bots 页签没抓**：榜单行没有机器人标记，只有筛选参数能区分，所有人默认标为真人（`index.ts:53-56`；`parsers.ts:141-143`）。规格 1.3「机器人带单标为机器人」未实现；种子里 blofin_futures 是 `mixed`、带 `bot_scope_series:true`（`M/20260610223356…sql:241-244`），但没有对应实现。
7. **抓取方式**：纯接口 POST，不签名（`index.ts:2-3, 146`）。详情**页面**有反爬，但底层接口可直连（`index.ts:17-19`）。本机出口访问 blofin 帮助页曾 403（`docs/DECISIONS.md:551`）。
8. **身份**：ID = `uid`；头像字段是 `profile`（`parsers.ts:136-139`）。链接只有 `blofin` 键：`https://blofin.com/en/copy-trade/details/${traderId}`（`copy-trade.ts:39`），逐人，但缺 `?module=futures|spot`（适配器记录的路由，`index.ts:18, 30`），**没有 blofin_spot 键**。
9. **现状**：回撤不认证（`docs/PROFILE_CAPTURE_EVIDENCE.md:381`）；blofin_spot 一例 30D 收益符号相反、原因未明（`docs/ACCURACY_SPOT_CHECK.md:264`）。
10. **差距**：上线前——(a) 两个预计人数实测重定；(b) 现货明细走合约路由的归属问题，若属实应先停掉现货来源的明细抓取。上线后——Bots 页签和机器人标记；明细只有第一页；跟单者去掉逐人；逐人链接补 module 和现货键。

---

## 汇总表

| 来源             | 规格窗口          | 原生                                   | 派生                   | 榜单已解析字段                                                  | 主页按窗口抓                           | 明细已实现                              | 人数偏差最可能原因                                             | 最大差距                                             |
| ---------------- | ----------------- | -------------------------------------- | ---------------------- | --------------------------------------------------------------- | -------------------------------------- | --------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------- |
| mexc_futures     | 7/30/90           | 7                                      | 30、90（主页，仅前 N） | ROI、PnL、胜率、回撤、AUM、跟单人数                             | 是                                     | 持仓、历史、跟单者（逐人）              | 预计人数与接口总数（约 7,100）不同时间或口径；非翻页           | 30/90 只有前 N 名；预计人数过期                      |
| binance_web3_bsc | 7/30/90           | 7/30/90                                | 无                     | ROI、PnL、胜率、成交量、KOL                                     | 无主页（202 挑战）                     | 无                                      | 偏差在范围内；三窗口人数差别大                                 | 主页与明细全无；逐人链接模板错                       |
| coinex_futures   | 7/30/90           | 7/30/90                                | 无                     | ROI、PnL、胜率、回撤、AUM                                       | 部分（序列分窗口，统计块不带窗口参数） | 持仓、历史、跟单者（逐人）              | 未在抓                                                         | 上游返回空榜；下线还是地域门控未定                   |
| htx_spot         | 90（7/30 看主页） | 90                                     | 无                     | ROI、PnL、胜率、回撤、AUM、跟单人数                             | 否（统计块全期口径，只抓 90）          | 持仓、历史                              | **抓的列表不同**：我们 rankType=1 全量，规格是 rankType=0 精选 | 7/30 的统计补不了；全期数字写进 90D 行；无现货链接键 |
| htx_futures      | 同上              | 90                                     | 无                     | 同上                                                            | 同上                                   | 同上                                    | 同上                                                           | 同上                                                 |
| gate_futures     | 7/30/90           | 7/30/90                                | 无                     | ROI、PnL、胜率、回撤、Sharpe、AUM、跟单人数                     | 是                                     | 持仓、历史、成交、划转、跟单者（前 10） | 抓的列表不同或预计数错（我们是 full_ranking=1）                | 净值口径曲线、持仓时长偏好没抓；`min_profit=0` 待核  |
| gate_cfd         | 7/30/90           | 7/30/90                                | 无                     | ROI、PnL、胜率、Sharpe、AUM、跟单人数（回撤不取）               | 是                                     | 历史、跟单者；持仓、成交、划转需登录    | 未查清（代码无漏抓途径，疑预计数错）                           | 预计人数差 5 倍无解释；另四个页签                    |
| bingx_futures    | 7/30/90 分别抓    | 登记 7/30/90，实际只有 30 天榜一份成员 | 无                     | ROI、PnL、胜率、回撤、Sharpe、AUM、跟单人数、跟单者收益、仓位数 | 无主页                                 | 持仓、成交、划转、跟单者（均只第一页）  | 预计人数与当前榜（约 1,100）不同时间或视图                     | 7D/90D 不是独立榜；无主页；明细只一页                |
| bingx_spot       | 7/30/90           | —                                      | —                      | —                                                               | —                                      | —                                       | 未在抓                                                         | 现货榜没有抓取实现（#864）                           |
| xt_futures       | 7/30/90           | 7/30/90                                | 无                     | ROI、PnL、胜率、回撤、跟单人数、AUM                             | 是                                     | 历史、跟单者（逐人）；当前带单需登录    | 正常（+5%）                                                    | 全零行原样入库；当前带单抓不到                       |
| xt_spot          | 7/30/90           | 7/30/90                                | 无                     | 同上（丢全零行）                                                | 是                                     | 同上                                    | 未在抓                                                         | 占位行使完整性无法证明                               |
| blofin_futures   | 7/30/90           | 7/30/90                                | 无                     | ROI、PnL、胜率、回撤、Sharpe、AUM、跟单人数                     | 是                                     | 持仓、历史、跟单者（均只第一页）        | 预计数与接口总数（576→334→320）不同列表或数错；非翻页          | Bots 未标记；明细只一页                              |
| blofin_spot      | 7/30/90           | 7/30/90                                | 无                     | ROI、PnL、回撤、Sharpe、AUM、跟单人数（胜率不读）               | 是（现货路由）                         | 同上，但走合约路由                      | 预计数错或统计时间不同                                         | 明细疑似取到合约账户数据                             |

## 未查清清单

1. 13 个来源在生产 `arena.sources` 的当前值（status、serving_mode、fetch_region、deep_profile_topn、positions_topn、page_size、cadence、meta.browser_channel 等）：迁移不完整，需查库。
2. mexc 网页现在是否仍显示约 788 页；接口 `data.total` 约 7,100 与网页的差是时间差还是口径差。
3. coinex 是真下线还是只对本机或美国出口返回空榜；其主页统计块是否分窗口。
4. htx 网页能否切到 rankType=1 的全量视图；从分窗口曲线推 7D/30D 是否被允许。
5. gate_futures 网页 14–15 页那个视图的请求参数；`min_profit=0` / `min_follow_profit=0` 是否排除了亏损交易员。
6. gate_cfd 预计 2,580 与接口约 470–531 的 5 倍差：代码里找不到原因。
7. gate 合约主页 `profit_chart` 的曲线是简单收益率还是净值口径。
8. bingx 接口 `data.total` 比实际行多约 80 的那部分是否真是隐藏行；规格的 173 页来自哪个视图。
9. bingx_spot 的 `blocked_pending_vps` 是谁、何时设的；现货榜接口名和参数（仓库里没有）。
10. blofin 网页 `?tab=allTraders` 的 138 页是否对应同一接口；blofin_spot 明细走合约路由是否真的返回合约账户数据。
11. xt_spot 暂停迁移 `20261127094031` 是否已应用到生产。
12. `lib/utils/copy-trade.ts` 各模板的实际可达性，以及调用方传入的键是公开名还是内部 slug。
