# 逐来源对照：7.23–7.34 共 12 个来源 + 规格 6.6

范围与方法：只读代码、fixture、迁移、文档；没有联网、没有连库、没有打开任何交易所页面。四个来源（btcc、bitunix、toobit、kucoin）我直接读的；其余八个由两个并行子任务读，结论并在下面。路径相对 `/Users/adelinewen/arena-worktrees/phase4a-launch-scope`；`A/` = `lib/ingest/adapters/`，`M/` = `supabase/migrations/`。登记值只能说"迁移文件写的"，线上当前值没有核对。

## 0. 先说对全部来源都成立的几条（各节不再重复）

- **主页只抓"原生 ∪ 派生"窗口**：`profileTimeframes()` 取 `timeframes_native ∪ timeframes_derived`（`lib/ingest/sources.ts:55-64`）。登记里没有的窗口，主页也不会去抓。规格 1.4 的"主页补齐三个窗口"现在只对登记了派生窗口的来源（btcc、okx）生效。
- **主页只抓每榜前 N 人**：Tier B 只抓 `deep_profile_topn`（默认 300），长尾靠用户打开页面时按需抓（Tier C）（`worker/src/ingest/processors/tier-b-profiles.ts:1-7`、`tier-c-profile.ts:1-13`、`M/20260610223356_arena_schema_and_dimensions.sql:61`）。
- **派生榜只含前 N 人**：派生榜的候选人是"最新通过的原生榜的前 N 名"，且要有 48 小时内、带采集证据的主页数据，覆盖率低于 90% 就保留上一版（`worker/src/ingest/processors/derive-boards.ts:4-19、33-39、83-86`）。所以派生窗口的人数上限是 300，不是整榜。
- **默认节奏**：榜单 5 小时、主页 18 小时、持仓 2 小时，持仓只抓前 100 人（同一迁移 :62、:72-74）。
- **被拦截处理**：401/403/429 算被拦（`lib/ingest/fetch/rate-limiter.ts:84-86`）；间隔默认 2500ms 加抖动，退避 5 秒起翻倍、上限 120 秒（同文件 :41-43，迁移 :77）；连续 2 次被拦熔断，10 分钟后放一个探测（`lib/ingest/fetch/circuit.ts:44-46`）；榜单被拦当轮不重跑，等下一个周期（`worker/src/ingest/tier-a-retry-classifier.ts:19-21`）。
- **没有"连续 3 轮被拦自动暂停"**：熔断只在进程内存里；`worker/src` 和 `lib/ingest` 里搜不到改写 `arena.sources.status` 的语句。被拦的来源会一直保持 active。这是规格 4.4 的一个缺口，btcc 和 bitmart 都是这个后果。
- **规格的"预计人数"多数等于 6 月种子迁移里的 `expected_count`**（btcc 1824、bitunix 4005、kucoin 120、lbank 140、okx_web3 3900，`M/20260610223356…:249-281`）。也就是说这些数字是 6 月的，和 12-17 的实测隔了半年。

---

## 7.23 btcc_futures（`A/btcc/`）

1. **入口与列表**：`POST https://www.btcc.com/documentary/trader/page`，请求体 `{nickName:'', sortType:2, pageNum, pageSize}`（`A/btcc/index.ts:61、111-121`）。`nickName` 为空即全部交易员，对应规格的 `?type=all`。`sortType` 1 和 2 是同一个榜（按 `totalNetProfit` 降序），1 对并列为 0 的人每次顺序不同，会重复约 350 行、漏掉同样多，所以固定用 2（index.ts:16-22、79）。
2. **窗口**：原生只有 30D，请求别的窗口直接抛错（index.ts:102-107）；7D、90D 是派生（登记 `{30}` / `{7,90}`，`M/20260610223356…:249-252`）。主页按窗口抓，`reportType: 7|30|90`（index.ts:162-166），所以规格要的"主页补成三个窗口"的数据源已经有，但受第 0 节两条限制：7D/90D 榜最多 300 人。12-03 记录过 7D/90D 榜覆盖率卡在 76–84%（`worker/src/ingest/processors/tier-b-order.ts:15-20`）。
3. **翻页与人数**：按页码翻，以上游 `total` 判断抓完；服务端每页最多 20 行，不管请求多少（index.ts:23-24）。没有页数上限。11-18 实测 1,893 人（index.ts:19-22），审计 1,907，规格 1,824，偏差 +5%，不需要解释。登记的 `expected_count` 曾从 1824 降到 1300（`M/20260613205733_p0_sources_expected_count_floors.sql:19`）。
4. **榜单字段**（`A/btcc/parsers.ts:101-145`）：ROI `rateProfit`（已是百分数）、PnL `totalNetProfit`、胜率、回撤（榜单是万分比，÷100）、AUM `totalTraderAtom`、跟单人数 `followNum`、昵称、头像。只留在 raw：`limitFollow`、`netProfitList` 小曲线、`supportSyms`。
5. **主页**：每窗口 6 个请求：`info`、`profitInfo`（GET）和 `gain`、`profit`、`tradeAmount`、`symbolRate`（POST）（index.ts:159-166）。
   - 已抓：ROI（日累计序列最后一点）、PnL、回撤、盈利笔数、总笔数、跟单人数、AUM、分润比例、平均持仓时长、币种偏好；ROI 曲线、PnL 曲线、日成交量（parsers.ts:231-276）。
   - 胜率是终身值，不分窗口（parsers.ts:181-188）。Sharpe、跟单者收益上游不给。
   - 只有 ROI、PnL 有采集证据；回撤、笔数没列进契约，派生窗口上不公开（`A/btcc/profile-capture-contract.ts:36-40`，`docs/SOURCE_FIELD_MATRIX.md:253-262`）。
   - 对照规格"Lead Trading Performance 三个窗口分别抓"：已抓。
6. **明细**：
   - Ongoing：已实现，一次请求 1000 条（index.ts:191-205）。未实现盈亏上游不公开（parsers.ts:288-290）。规格说 Ongoing 下有 Details、Summary 两个选项，代码只有 `currentBringRecord` 一个接口，另一个对应什么未查清。
   - History：已实现，每页 50、最多 20 页，遇到已存记录就停，按 `positionId+dealId` 去重，只追加（index.ts:227-248）。
   - 成交、划转：没有公开接口（index.ts:95-96）。
   - **跟单者：现在抓逐人名单**，每页 50、最多 30 页，内容含打码邮箱（index.ts:30、251-294）。与规格 2.4 不一致。
7. **抓取方式与出口**：不开页面、不带 cookie，直接 API 请求回放（index.ts:6-9）。种子 `fetch_region=local`（本机）。
8. **身份**：ID 是 `traderId`，头像 `avatarPic`。逐人链接见 6.6。
9. **12-14 之后停抓的原因**：交易所自 12-14 起对抓取程序返回 HTTP 403 / 人机验证（#1145），30D 又是唯一原生榜，所以派生的 7D/90D 也跟着停（`docs/ACCURACY_SPOT_CHECK.md:13、124`，`docs/SOURCE_FIELD_MATRIX.md:317`）。
   - 代码线索：适配器是不带 cookie 的裸请求，上游一旦加了验证就过不去；kucoin、phemex、lbank 用的"先打开页面再回放"的方式 btcc 没有。换出口还是改抓取方式能恢复，需实测。
   - 另一个历史问题已修：12-01 起主页续抓链在第 38 段卡死（#912，`worker/src/ingest/continuation-enqueue.ts:6-10`）。
10. **差距**：
    - 上线前：403 未解，来源实际停摆但登记未变；先修或先下线。
    - 上线前：派生榜只有前 300 人，和规格"三个窗口的排名"（整榜约 1,900 人）不是一回事。
    - 上线后：回撤、笔数进采集契约；跟单者改成只取汇总；逐人链接。

## 7.24 bitunix_futures（`A/bitunix/`）

1. **入口与列表**：`POST https://api.bitunix.com/copy/trading/v1/trader/list`，请求体 `{statisticType, oderType:'PL', nickname:'', page, pageSize, version:1}`（`A/bitunix/index.ts:53、143-155`）。对应规格 URL `square/2/PL/1`（`square/{statisticType}/{oderType}/{page}`，index.ts:3-4）。昵称为空即全部；排序 `PL`（按盈亏）。
2. **窗口**：三个都是原生，`statisticType` 1/2/3 = 7/30/90，180 天不抓（index.ts:55-56）。主页同样按窗口抓（index.ts:189-193）。无差距。
3. **翻页与人数**：按页码翻到短页或空页为止，没有页数上限；每页 200（index.ts:88-118，`M/20261212203206…:8`）。完整性按"上游总数漂移有界"证明，漂移和缺行不超过 0.25%、重复不超过 20 行。
   - **+22% 的原因：统计时间不同（预计人数过期）**。4,005 是 6 月的种子值（`M/20260610223356…:253-256`），当时实测也是 4,025（`worker/src/ingest/processors/daily-digest.ts:206`）；12 月代码注释记录榜单约 4,850 人、25 页（index.ts:90-91）。代码里没有会多算的逻辑：单一列表、按 `uid` 去重证明。
   - 以后的预计范围建议 4,600–5,100，每月更新；确认需要一次页面实测。
4. **榜单字段**（`A/bitunix/parsers.ts:112-160`）：ROI、PnL、胜率、回撤（都是小数 ×100）、AUM、跟单人数 `currentFollow`；榜单行自带日累计 ROI 和 PnL 小曲线，每个上榜的人都有曲线（parsers.ts:165-187）。只留在 raw：`maxFollow`、`winCount`、`symbolList`。
5. **主页**：每窗口 2 个请求，`trader/statistic` 和 `trader/detail`（index.ts:189-193）。
   - 已抓：ROI、PnL、回撤、胜率、盈利笔数、总笔数、跟单者收益、跟单人数、AUM、分润比例、币种偏好；ROI 曲线、PnL 曲线（parsers.ts:228-253）。
   - 上游不给：Sharpe、平均持仓时长、成交量。
   - 对照规格"带单表现、收益率、交易偏好切窗口分别抓"：已抓。
6. **明细**：当前持仓已实现（index.ts:209-224）；历史持仓已实现，每页 20、最多 20 页，遇已存记录停，只追加（index.ts:245-266）；成交、划转没有公开接口（index.ts:126-127）。**跟单者抓逐人名单**，每页 20、最多 30 页（index.ts:268-321）。
7. **抓取方式与出口**：不带 cookie 的 API 请求回放（index.ts:7-10）；种子 `fetch_region=local`。
8. **身份**：ID 是 `uid`，头像 `header`。逐人链接见 6.6。
9. **现状**：12-04 到 12-12 有 38 次采集因总数在翻页中变动被拒，12-12 改了完整性模式（#1060，index.ts:88-105）。
10. **差距**：上线前只有一条——预计人数从 4,005 改成当前量级。上线后：跟单者改汇总、逐人链接。

## 7.25 toobit_futures（`A/toobit/`）——从代码和 fixture 整理，没有实际打开页面

按 7.1 的格式补：

- **入口**：页面 `https://www.toobit.com/en-US/copytrading`（代码里的 referer，`A/toobit/index.ts:75`）。代码注释说这个页面只渲染一个轮播，接口是从前端打包文件里找出来的（index.ts:8-9）。
- **榜单接口**：`GET https://bapi.toobit.com/bapi/v1/copy-trading/leaders-new?page={n}&size={size}&dataType={7|30|90}&hideFull=0`（index.ts:62、185）。`hideFull=0` 表示满员的也包含。按窗口 ROI 排序（index.ts:13-14）；没有排序参数。
- **窗口**：7/30/90 三个都是原生，行里回显 `dataType`（index.ts:13；登记 `{7,30,90}`，`M/20261116204359…:90-91`）。
- **每页条数**：参数叫 `size`（`pageSize` 被忽略，只回 6 行）；现在登记 5000，一页读完（`M/20261118141652_toobit_leaderboard_single_page.sql:1-18`）。原因是分页时并列的人顺序不稳，三页 1000 会重复 53–186 行。
- **人数**：11-18 探测三个窗口都是 2,602 人（同一迁移 :13-15）；6 月 fixture 是 1,587；审计 12-17 是 2,786。规格没给预计值，建议范围 2,500–3,100。三个窗口人数相同，说明榜单是"全部带单员"而不是按窗口筛过的。
- **榜单字段**（`A/toobit/parsers.ts:122-170`，fixture `board-page.json`）：
  - 已解析：ROI `leaderAvgProfitRatio`、PnL `pnl`、胜率 `leaderProfitOrderRatio`（小数 ×100）、Sharpe `sharpeRatio`、AUM `totalLeadAmount`、当前跟单人数、昵称、头像；另有累计跟单人数、名额上限、订单数（终身）、分润比例、跟单者总收益（parsers.ts:96-109）；日累计 ROI 小曲线 `leaderTradeProfit`（parsers.ts:179-195）。
  - 只留在 raw：`summary`、`startLeadTime`、`levelName`、`symbolConfigs`、`identityType`。
  - 榜单没有回撤。
- **主页接口**（index.ts:22-27、212-244）：
  - `leader-detail?leaderUserId=`：不分窗口。昵称、头像、当前/累计跟单人数、名额、AUM、分润比例、带单天数、终身订单数、终身收益和收益率、简介。
  - `get-leader-radar-chart?leaderUserId=&type={7|30|90}`：分窗口。ROI、回撤、胜率，各带站内百分位。
  - `get-leader-trade-accumulate-profit?leaderUserId=&type=`：分窗口。日累计 PnL 序列。
  - 已抓：ROI、PnL（序列最后一点）、回撤、胜率、跟单人数、AUM、分润比例、PnL 曲线（parsers.ts:267-289）。响应回显的窗口和请求不一致时整块丢弃（parsers.ts:215-222）。
  - 没有：盈利笔数、总笔数（只有终身数）、跟单者收益（主页）、持仓时长、交易偏好、主页 ROI 曲线（榜单行有）。
  - 只有回撤有采集证据，11-17 探测确认三个窗口各不相同（`A/toobit/profile-capture-contract.ts:4-8`）。
- **明细**：
  - 当前持仓 `current-lead-orders?leaderUserId=`：已实现。带单员可以打码，打码的行跳过（index.ts:28-29，parsers.ts:306-308）。
  - 历史持仓 `history-lead-orders?leaderUserId=&page=&pageSize=20`：已实现，默认最多 5 页（规格要 20 页），遇已存记录停；id 常为 "0"，按字段组合去重（index.ts:63、280-298）。
  - 跟单者 `top-followers?leaderUserId=`：只有前约 6 人的一次响应（index.ts:32、270-275）。逐人但量很小。
  - 成交没有公开接口；划转接口要登录（index.ts:167-168）。
  - 私密带单员返回业务码 120065，按"已回答"处理，不算失败（index.ts:102-115）。
- **抓取方式与出口**：纯 HTTP，不用浏览器。6-12 从新加坡 VPS、11-15 从本机都验证可通；11-16 的迁移把出口从 `vps_sg` 改成 `local`（index.ts:4-7，`M/20261116204359…:171-176`）。**这和规格 4.1"不用 Adeline 家里的网络跑生产"冲突**，而规格又说她用 VPN 也打不开页面——接口域名 `bapi.toobit.com` 和页面域名可达性不同，需实测。
- **身份**：ID 是 `leaderUserId`，头像 `avatar`。
- **现状**：早期登记 `blocked_pending_vps`，现为 active/serving（同一迁移 :82-91）。
- **差距**：上线前——出口登记是本机；需要从 VPS 打开页面核对页面上到底有哪些模块（本节全部来自代码）。上线后——历史持仓页数上限 5、笔数只有终身值、逐人链接。

## 7.27 kucoin_futures（`A/kucoin/`）

1. **入口与列表**：`POST https://www.kucoin.com/_api/ct-copy-trade/v1/copyTrading/rn/leaderboard/query?lang=en_US`，请求体 `{criteria:[], sort:{field:'ranking_score', direction:'DESC'}, hideFull:false, currentPage, pageSize}`（`A/kucoin/index.ts:62、114-131`）。筛选条件为空即全部；排序是站点默认的综合分。
2. **窗口——规格的前提需要更正**：
   - 榜单接口**没有窗口参数**，数值固定是 30 天（`thirtyDayPnl` / `thirtyDayPnlRatio`）（index.ts:15-18、107-108）。
   - 代码注释明确说：种子里的 `{7,30,90}` 是当初看错了，页面右上角那个 Filter 是"带单天数（Days as Lead）"，不是窗口选择（index.ts:16-17）。11-15 的迁移已把原生窗口改成 `{30}`（`M/20261115160917…:211-215`）。这一条需要一次页面实测确认，因为规格写的是"Filter 选窗口"。
   - **7D、90D 可以从主页补**：主页的 `pnl/history?period={7d|30d|90d}` 支持三个窗口（index.ts:67、176-178）。但现在派生窗口登记为空，所以主页只抓 30D，7D/90D 没有数据。
   - 补法与 btcc 相同：登记派生 `{7,90}` + 给主页 ROI/PnL 登记采集契约。榜单只有约 130 人，低于前 300 的限制，派生榜能覆盖全员。
3. **翻页与人数**：每页最多 100，按页码翻，以上游 `totalNum` 判断抓完，无页数上限（index.ts:8、88-94）。
   - **+12% 的原因：统计时间不同**。榜单人数波动很大：6 月 fixture 122，11-30 从 203 掉到 58（`lib/ingest/staging/count-check.ts:612-613`），12-17 是 134。
   - 单一固定值 ±10% 对这个来源不适用，建议用近几次通过快照的中位数。
4. **榜单字段**（`A/kucoin/parsers.ts:151-199`）：ROI、PnL、AUM `leadAmount`、跟单人数、带单本金、带单天数、名额、跟单者收益、终身 PnL 和 ROI、最小跟单额。榜单没有胜率、回撤。
   - ROI 异常值处理：上游 ROI 绝对值超过 100000% 时改用 PnL ÷ 本金，并且不声明字段来源（parsers.ts:84-105、180-185）。
   - `exchange` 不是 `KU` 的行（TradePilot）标为机器人（parsers.ts:126-129、168-169）。按规格 1.3 这些应进机器人榜。
5. **主页**：每窗口 4 个请求：`summary`、`overview`、`pnl/history?period=`、`currencyPreference`（index.ts:170-181）。
   - 已抓：ROI、PnL（都取曲线最后一点）、跟单者收益、跟单人数、AUM、分润比例、币种偏好；PnL 曲线、ROI 曲线（parsers.ts:318-344）。
   - 上游不给：Sharpe、回撤、胜率、笔数、持仓时长（parsers.ts:320-330）。
   - 对照规格"Cumulative PnL 切窗口分别抓"：接口支持，现在只抓了 30D。
6. **明细**：
   - Orders：已实现，每页 10、最多 20 页，遇已存记录停；翻满会报错并可从断点页接着抓，只追加（index.ts:229-254、311-318）。活跃交易员有 2,000 多条。
   - 当前持仓、历史持仓：不公开，接口返回空（index.ts:100-101）。
   - 划转：没有。
   - **跟单者：抓逐人名单**，每页 10、最多 30 页；昵称是打码邮箱（index.ts:256-303）。与规格 2.4 不一致；汇总数字主页已有。
7. **抓取方式与出口**：先用浏览器打开榜单页拿 cookie，之后同源请求回放（index.ts:76-85）。种子 `fetch_region=local`。榜单每 2 小时一次（`M/20261215020055…:14-15、64`）。
8. **身份**：ID 是 `leadConfigId`，头像 `avatarUrl`。
   - `lib/utils/copy-trade.ts` 里**没有 kucoin 这个键**，所以没有"去交易所查看"链接。
   - 适配器注释里有模板：`https://www.kucoin.com/copytrading/trader-profile/{leadConfigId}`（index.ts:4，parsers.ts:165-166）。
9. **现状**：无暂停标记。
10. **差距**：上线前——确认 Filter 到底是不是窗口选择；预计人数改成滚动基线。上线后——登记派生 7D/90D 并补主页契约；跟单者改汇总；补逐人链接。

## 7.28 okx_web3_solana（`A/okx-web3/`）

1. **入口**：`GET https://web3.okx.com/priapi/v1/dx/market/v2/smartmoney/ranking/content?rankStart&rankEnd&periodType&rankBy=1&label=all&desc=true&chainId=501`（`A/okx-web3/index.ts:7-9`，`request-evidence.ts:5-24`）。`label=all` 是全量榜。`rankBy=1` 对应哪一列未查清。
2. **窗口**：三个都是原生，`periodType` 3/4/5 = 7/30/90（request-evidence.ts:10-14）；主页也按窗口抓（index.ts:320-333）。
3. **翻页与人数**：每页上限 20（服务端强制），按偏移翻到短页或空页；没有固定页数上限，只有 `meta.max_pages` 能截断，注释说是冒烟测试用（index.ts:143-155、238-249）。
   - **+16% 的原因：统计时间不同 + 窗口不同**。榜单是实时的；人数随窗口变大——11-30 三个窗口约 3,360 / 5,880 / 8,980 人（index.ts:223-236）。6 月 fixture 总数 3,814，规格的 3,900 是 7D 量级，审计实测是 90D。
   - **从 6,298 降到 4,536**：代码里没有会让人数下降的截断或过滤（前提是没设 `meta.max_pages`），最可能是上游榜单自己缩小。要确认需查库里各次抓取记录的上游总数。
   - 预计人数应按窗口分别给。
4. **榜单字段**：ROI、PnL、胜率、昵称、头像、类别标签（`A/okx-web3/parsers.ts:56-81`）。只留在 raw：`tx`、`volume`、`avgBuySize`、`topTokens`、`pnlHistory`。
5. **主页**：`GET …/pnl/wallet-profile/summary?periodType&chainId=501&walletAddress=`。已抓 ROI、PnL、胜率、成交量、未实现盈亏、余额、买卖笔数、日 PnL 序列（parsers.ts:107-157）。Sharpe、回撤、盈利/总笔数、AUM 上游不给。
   - 规格"上半部分三个窗口分别抓"：已实现。**"下半部分每个页签都要抓"：没抓**，Portfolio/History 是另一组接口，代码标为 v1 之外（index.ts:22-23）。
6. **明细**：五类全部没有实现（index.ts:298-305、344-355）。
7. **抓取方式与出口**：纯 HTTP；`fetch_region=local`。一个窗口要 9–23 分钟。
8. **身份**：ID 就是完整的 base58 钱包地址，区分大小写，同时写入 `walletAddress`（parsers.ts:53-67）。**完整地址已保存。** 链接是逐人的：`https://www.okx.com/web3/dex/portfolio/{id}`（`lib/utils/copy-trade.ts:29`），键是 `okx_web3`。
9. **现状**：7 月改成 shadow，12-04 恢复 serving（`M/20260724010000…`、`M/20261204192852…:24-38`）。
10. **差距**：上线前——预计人数按窗口给；查库确认人数下降来自上游。上线后——主页下半部分和明细层全没做。

## 7.29 phemex_futures（`A/phemex/`）

1. **入口**：`GET https://api10.phemex.com/phemex-lb/public/data/v3/user/recommend?hideFullyCopied=false&keyword=&pageNum=&pageSize=&showChart=false&sortBy=`（`A/phemex/index.ts:157-161`）。接口名叫 recommend，但 `data.total` 被当作全榜人数（6 月 fixture 229，与规格 240、审计 219 吻合）；它与页面"All Trader"是否同一个列表没有实测对照。`sortBy` 为空，按上游默认顺序。
2. **窗口**：原生 30、90，没有 7D。依据：同一个接口同时返回 30d 和 90d 字段，请求 7D 直接抛错（index.ts:15-17、143-145）；fixture 行里只有 30d/90d/180d 字段。主页图表也只有 `period={30,90}`（index.ts:195-204）。7D 无处可补，与规格一致。
3. **翻页与人数**：每页 50，以上游总数判断抓完，无页数上限。-9%，不需要解释。
4. **榜单字段**：ROI、PnL、胜率、回撤、AUM、跟单人数、余额、分润比例（`A/phemex/parsers.ts:150-177`）。带 `AI_TRADER` 标签的标为机器人。
5. **主页**：每窗口 4 个请求。已抓 ROI、PnL、回撤、胜率、盈利笔数、总笔数、跟单者收益、跟单人数、AUM、成交量、分润比例、持仓时长、币种偏好；ROI 曲线、PnL 曲线（parsers.ts:326-352）。Sharpe 上游不给。规格"Overview 三个模块，只要 30、90"：已抓。
6. **明细**：当前持仓、历史持仓已实现，各每页 20、最多 20 页，历史只追加（index.ts:227-299）。成交、划转、跟单者名单没有公开接口。
7. **抓取方式与出口**：先打开页面截取设备头 `bid`，再带头回放；裸请求 403（index.ts:6-12）。`fetch_region=local`。
8. **身份**：ID 是 `userId`。链接是逐人的：`https://phemex.com/copy-trading/trader/{id}`（`copy-trade.ts:38`），但和适配器注释里的主页地址 `/copy-trading/follower-view/home?id={userId}`（index.ts:4）不一样，哪个有效需实测。
9. **90D ROI 低于 -100% 的线索**：解析器把上游 `pnlRate90d` 直接 ×100，不截断也不自算（parsers.ts:91-95、162、330），所以是上游原值，问题在上游 ROI 的分母。主页响应里有 `avgOpenPosSize90d`、`realizedPnl90d` 两个没解析的字段，可用来反推分母，需实测。
10. **差距**：上线前——定 90D ROI 口径；确认 recommend 等于 All Trader。上线后——主页笔数契约迁移 `20261216145654` 文档写"待应用"。

## 7.30 hyperliquid（`A/hyperliquid/`）

1. **适配器现在怎么做**：
   - 榜单来自 `GET https://stats-data.hyperliquid.xyz/Mainnet/leaderboard`，一个约 39 MB 的公开文件，一份含所有窗口，11-18 时 48,027 行；只请求一次，再重读一次验证（`A/hyperliquid/index.ts:10-16、61、220-231`）。
   - 文件无序，解析时按窗口 PnL 降序（`A/hyperliquid/parsers.ts:93-101`）。
   - 规格的 382,130 人和这个文件不是同一个总体：6 月文件只有 38,582 行，文档推断 38 万是历史全部地址（`docs/hyperliquid-spike.md:51-56`）。
2. **90D 确实是 allTime**：`TF_WINDOW[90]='allTime'`（parsers.ts:43-47）；主页 90D 的 ROI/PnL 直接取 allTime 值，标 `roi_basis:'native_alltime'`（parsers.ts:497-535）。榜单契约只登记 7D、30D，迁移明写 allTime 不是 90 天窗口（`M/20261118114301_hyperliquid_board_capture_contract.sql:28-30`）。7D/30D 主页 ROI = 窗口末 PnL ÷ 窗口首个权益点（`start_equity`，parsers.ts:456-481）。
3. **门槛**：代码里没有任何门槛或截断，11-18 起发布整份文件；旧版曾截到前 10,000（`docs/hyperliquid-spike.md:145`）。上游文件自身的入榜门槛未查清。
4. **榜单字段**：地址、昵称、ROI（钳到 ±10000%）、PnL、账户权益（作 AUM）（parsers.ts:105-150）。各窗口成交量 `vlm` 只留在 raw——规格 9.5 的成交量门槛可以直接用它。
5. **主页**：`POST https://api.hyperliquid.xyz/info`，类型 `portfolio`、`clearinghouseState`，定时抓时再加 90 天成交（index.ts:281-346）。一次响应服务三个窗口。已抓 ROI、PnL、AUM、成交量（7/30）、由权益曲线自算的 Sharpe/回撤、由成交回放得到的胜率、笔数、持仓时长；PnL 和权益两条曲线。成交最多取 10,000 条，触顶时成交类指标留空（parsers.ts:383-388）。
6. **明细**：当前持仓有；历史持仓由成交回放重建（限 90 天、1 万条）；成交记录、划转、跟单者没有（index.ts:365-372）。
7. **为什么 inactive**：11-30 数据库内存崩溃，4.7 万行的榜单写入在崩溃循环里反复重试（#684）；重启条件是先做分块写入和内存预算（`docs/data-plan-2026-11-30/03-publication-funnel.md:72`，`01-sources.md:95、147`）。把它置为 inactive 的迁移仓库里没找到，推断是直接改的数据。
8. **三条路评估**（只基于代码和文档）：
   - **公开接口（现状）**：榜单每轮 1 次请求，主页每人 2 次；估算定时请求每天不到 3,000 次（spike:128-137）。瓶颈是写库，不是抓取。
   - **现成数据服务**：6 月调研过 Allium、Dwellir、Hypurrscan、HyperDash，结论是没有比免费接口更便宜的现成 90D 数据（spike:116-126）。这是半年前的结论，需重新实测。
   - **全部自己算**：大户 90 天超过 10 万条成交，且成交里的 `closedPnl` 只含已实现盈亏，和榜单口径不一致（spike:86-93）。
   - **真 90D 的现成做法**：当前累计 PnL 减去 90 天前的累计 PnL（在 allTime 历史上插值），每人 1 次请求（spike:94-109）；插值函数还在代码里（parsers.ts:226）。
9. **身份**：ID 是小写完整地址，同时写入 `walletAddress`；链接逐人（`copy-trade.ts:56`）。
10. **差距**：上线前——停抓；90D 口径要改；门槛要新建；写入分块未做。上线后——成交、划转没有。

## 7.31 gmx（`A/gmx/`）

1. **入口**：`POST https://gmx.squids.live/gmx-synthetics-arbitrum:prod/api/graphql`，查询 `periodAccountStats(limit: 50000, offset, where: { from, to, maxCapital_gte: "0" })`（`A/gmx/index.ts:63、184-187`）。注释称这是页面榜单用的同一个后端；只覆盖 Arbitrum。
2. **窗口**：三个都是原生（`M/20260715232500…:370-371`），接口直接接受 90 天的起止时间。规格"90D 自己算"已过时。窗口是已完成的 UTC 整天，最多比滚动窗口晚 24 小时（index.ts:118-124）。
3. **4,998 人怎么来的**：
   - 每个窗口一次请求，返回窗口内所有有活动的账户；11-18 实测 7D 2,516、30D 3,274、90D 4,920（index.ts:133-139）。
   - 唯一的过滤是 `maxCapital_gte:"0"`，等于没有门槛；解析时只丢非 0x 开头的 id（`A/gmx/parsers.ts:263`）。
   - 所以 4,998 是 Arbitrum 上 90 天内有活动的全部账户。归类：**抓的列表和网页列表不是同一个**。
   - 登记的 `expected_count` 已从 60 改成 NULL，用滚动基线（`M/20261118114212…:22-27`）。页面那 60 人对应什么筛选未查清。
4. **PnL 和 ROI 口径**：PnL = 已实现盈亏 − 手续费 − 兑换费 + 价格影响 + 兑换影响（parsers.ts:73-84）。ROI = PnL ÷ `maxCapital` × 100，钳到 ±10000%，`roi_basis:'max_capital_usd'`；分母不大于 0 时留空（parsers.ts:128-154）。另解析胜率、笔数、AUM。成交量只留在 raw。
5. **主页**：按窗口抓，每人每窗口 2 次查询。已抓 ROI、PnL、胜率、盈利笔数、总笔数、AUM、成交量。Sharpe、回撤留空；曲线没有，因为历史接口是盯市口径，和已实现口径不同（parsers.ts:313-318）。
6. **明细**：只有当前持仓（单页 200 条）。
7. **现状**：评分在缺回撤时按 0 分算，gmx 进不了前列（`docs/audit/Arena_phase4A_report_v1.md:436`）。
8. **身份**：小写完整地址；链接逐人（`copy-trade.ts:58`）。
9. **差距**：上线前——是否加门槛要定；预计人数按窗口给（约 2.5k / 3.3k / 4.9k）。上线后——无同口径曲线、无历史、只一条链。

## 7.32 gtrade（`A/gtrade/`）

1. **入口**：`GET https://backend-global.gains.trade/api/leaderboard/{7|30|90}?chainId=42161&page=1`（`A/gtrade/index.ts:69、127-134`）。每个窗口返回上游按 USD PnL 排好的前 25 个钱包，无翻页；只覆盖 Arbitrum。
2. **25 对 35**：每窗口固定 25 人；代码注释写明 35 是三个窗口合并后的钱包数（index.ts:99-100）。归类：**预计人数本身数错（口径不同）**。以后每窗口预计 25。
3. **榜单字段**：PnL、胜率、总笔数、盈利笔数；榜单上 ROI 是空的（`A/gtrade/parsers.ts:88-133`）。
4. **ROI 算法**（契约名 `gtrade-peak-open-collateral-roi@1`，`A/gtrade/profile-capture-contract.ts:20-27`；依据 owner 12-05 决定 #708/#958）：
   1. 数据源是每人的成交表：`/api/personal-trading-history/{addr}?chainId&limit&startDate&endDate&cursor`，每页 1,000 条，回看 180 天，最多 25 页（index.ts:231-246、317-326；`A/gtrade/trades-fetch.ts:1-9`）。
   2. 前提：成交表必须翻完并覆盖到窗口起点，否则 ROI 留空（parsers.ts:365-383）。
   3. 分子：窗口内所有净盈亏非零的行，求和 `pnl_net × 抵押币美元价`（parsers.ts:389-412）。
   4. 分母"窗口内峰值在仓抵押"：所有行按时间升序重放，每行把该仓位的价值更新为 `size × 抵押币美元价`；仓位键是 `pair#collateralIndex#tradeIndex`（parsers.ts:253、265、303-309）。
   5. 平仓行先计入再移除该仓位（parsers.ts:297-299）。
   6. 首条可见记录不是开仓的仓位，视为期初已持有：期初抵押取 `size`，调仓行取 `size − collateralDelta`（parsers.ts:271-287）。
   7. 窗口起点之前的行只用来建立期初状态；之后每一步取所有在仓价值之和的最大值（parsers.ts:301-313）。
   8. 出现未知动作，或缺 size、价格、delta，整个分母作废（parsers.ts:238-249、281）。
   9. ROI = 分子 ÷ 峰值 × 100，钳到 ±10000%；峰值不大于 0 时留空（parsers.ts:429-437）。标记 `roi_basis:'peak_open_collateral_usd'`、`roi_source:'derived_by_arena'`（parsers.ts:450-452）。
5. **主页其他**：PnL、胜率、笔数、Sharpe、按日累计已实现 PnL 曲线。回撤没有。规格说"主页的 Volume、PnL 能选窗口，可以直接用"——现在 PnL 是自己从成交表聚合的，按窗口的成交量没抓，只有终身和 30 天成交量放在 extras（parsers.ts:482、505-508）。
6. **明细**：成交记录有（只追加）；历史持仓由开平仓配对重建；当前持仓、划转、跟单者没有。
7. **现状**：7-18 因没有 ROI 分母改为 shadow，12-14 用自算 ROI 升回 serving（`M/20260718123000…`、`M/20261214003134…:1-22`）。
8. **身份**：小写完整地址。`copy-trade.ts:62` 的键是 `gains`，没有 `gtrade` 键；调用方是否映射未查清，若没有则 gtrade 没有逐人链接。
9. **差距**：上线前——预计人数改每窗口 25；确认链接键。上线后——窗口成交量、当前持仓；页面标注 ROI 为 Arena 自算。

## 7.26 bitfinex（`A/bitfinex/`）

1. **现在调的接口**：`GET https://api-pub.bitfinex.com/v2/rankings/plu_diff:{1w|1M}:tGLOBAL:USD/hist`（`A/bitfinex/index.ts:67-73、133-137`）。先取最新快照时间戳，再按 `start/end/limit=2500` 取整份并重读验证（index.ts:139-153、224-232）。
2. **返回字段**：数组的数组——`[0]` 时间戳、`[2]` 用户名、`[3]` 排名、`[6]` 美元数值、`[8]` 含义不明的小整数，其余为空（`A/bitfinex/parsers.ts:8-16`）。只解析出用户名、排名、PnL；ROI 为空（parsers.ts:82-112）。
3. **窗口**：只有 7D（`1w`）和 30D（`1M`），90D 上游不存在，也没有主页可补（index.ts:15-16）。快照周更或月更。
4. **人数**：11-30 一份快照 204 行，其中 22 行匿名（`-`）被丢弃；审计的 165 就是具名行数（index.ts:22-24，parsers.ts:89）。
5. **rankings 类接口还能拿到什么**：键有 `plu_diff`、`plu`、`plr`、`vol`；周期有 `3h`、`1w`、`1M`（index.ts:11-16）。`vol` 榜现在不抓，旧版曾按用户名合并（parsers.ts:126-162）。参考项目 bfxleaderboardTracker 读的是 `plu:1w`（index.ts:5-6）。
6. **ROI 能不能拿到或算出**：按代码和文档，拿不到也算不出。四个键都是绝对金额或成交量，没有本金或权益字段（`lib/metric-trust.ts:753`）；没有按用户名查询的公开主页、持仓或历史接口（index.ts:34-39）。参考项目的"仓位推断"是对快照差值的启发式判断，代码里明确不做。
   - **需实测才能最后确认**：`plu`、`plr` 的确切定义；有没有带权益或百分比的键；有没有单币对榜（代码支持 `meta.symbol` 但没枚举过）。
7. **serving_mode=shadow 的原因**：上游只给绝对美元 PnL 和成交量，没有 ROI，而评分和公开榜要求 ROI；7-18 改为 shadow，采集保留，meta 记 `rank_visibility_blocker='missing_real_roi_basis'`（`M/20260718123000_shadow_sources_without_roi_basis.sql:1-11、136-148`）。12-14 按 owner 决定继续不上榜（`M/20261214003134…:38-40`）。
8. **明细**：全部没有。**身份**：ID 就是用户名，无头像、无地址。
9. **差距**：上线前无——规格 7.26 的后备方案"只在主页展示、不参与排名"与现状一致。上线后——无主页无 90D；`expected-metrics.ts:104` 仍写 `['pnl','volume']`，与现状不符。

## 7.33 bitmart_futures（`A/bitmart/`）

1. **入口**：`GET https://www.bitmart.com/gw-api/contract-tiger/forward/v1/ifcontract/copytrade-streamer/master/master-ranking?page&size&order=5&window_type={2|3|4}&comment_switch=true&chart_switch=false&master_type=1`（`A/bitmart/index.ts:14-16、199-202`）。`window_type` 2/3/4 与规格三个 URL 的 `ranking_time=2/3/4` 对应。
2. **窗口**：三个都是原生榜（11-30 新加坡探测确认 90 天是独立数值，index.ts:16-18）。登记经历：种子 `{90}` → 11-30 生产读数 `{7,30}` + 派生 `{90}` → 同日迁移改成 `{7,30,90}`（`M/20261130133327…:45-52、185-187`）。主页按窗口抓。
3. **翻页与人数**：每页固定 20。上游 `total` 含隐藏的带单员，翻页后才过滤，所以读 `ceil(total/20)` 页再加一页空页（index.ts:100-115）。探测时 total=98、可见 21 人，`expected_count` 改为 21。规格的 58 与 21 的差别是统计时间不同还是列表不同，需实测。
4. **榜单字段**：ROI、PnL、胜率、回撤、AUM、跟单人数、净值、盈亏比（`A/bitmart/parsers.ts:119-157`）。
5. **主页**：每窗口 7 个请求。已抓 ROI、PnL、回撤、胜率、跟单者收益、跟单人数、AUM、分润比例、持仓时长、合约偏好；ROI 曲线、PnL 曲线（parsers.ts:256-296）。Sharpe、笔数没有。
6. **明细**：当前持仓、历史持仓、历史订单、划转都已实现，每轮最多 20 页，只追加，可从断点接着抓（index.ts:295-392）。跟单者名单要登录，只有汇总。规格要的几项代码里都有。
7. **30 天无抓取却 active + serving 的原因线索**：
   - **必须从新加坡出口**：本机 IP 会被要求过 Cloudflare 人机验证，新加坡 VPS 可直接通过（index.ts:6-8，`M/20261117204948…:17-18`）。
   - **新加坡节点没在跑**：来源登记在 `vps_sg`，调度按出口派到对应队列（`worker/src/ingest/scheduler.ts:213-216`）；迁移注释写"SG 节点没有运行"（`M/20261117204948…:7`）；新加坡部署工作流被关（`docs/DATA_RESUME_PLAN_2026-11.md:72`）；本机代跑需要 `PLAYWRIGHT_WS_SG`，否则抛错（`lib/ingest/fetch/fetcher.ts:180-189`）。
   - **适配器曾经没有榜单抓取实现**：11-30 之前每次榜单任务在建立会话前就失败，最后一次快照是 10-31（`M/20261130133327…:17-18`）。修复迁移要求新 worker 先部署到新加坡，文件标"仅生成，未应用"（同文件 :65-75）。
   - **没有自动降级**：见第 0 节。
8. **身份**：ID 是 `uuid`。`copy-trade.ts` 没有 bitmart 键；适配器注释里有模板 `https://www.bitmart.com/en-US/ai/copy-trading/master-detail/{uuid}`（index.ts:4-5）。
9. **差距**：上线前二选一——恢复新加坡节点并部署、应用 `20261130133327`，或下线（规格 9.6 的默认做法）。代码层面字段和明细基本齐，缺的是运行。

## 7.34 lbank_futures（`A/lbank/`）

1. **入口**：`GET https://www.lbank.com/lbk-api/futures-follow-center/trader/stat/v1/getAll?name=&size=&current=&topFlag=0&hiddenFullFlag=0&sortField={rankingValue|owRankingValue}&sortDirection=1`（`A/lbank/index.ts:15-17、152-154`）。`topFlag=0` 是全部带单员（对应 All Lead Traders），`topFlag=1` 是精选轮播，不抓。`hiddenFullFlag=0` 含满员。
2. **窗口**：原生 7、30，没有 90D。依据三处一致：榜单 `sortField` 只有 30D（无前缀）和 7D（`ow` 前缀）（index.ts:18-20）；主页统计 `type` 只有 `1w`、`1m`、`all`（`A/lbank/parsers.ts:23`）；图表 `periodType` 只有 24h、7d、30d，其余是 14d/180d（parsers.ts:27）。90D 无处可补。
3. **翻页与人数**：每页 20，以上游总数判断抓完，无页数上限。
   - **+32% 的原因：统计时间不同**。6 月 fixture 是 134 人、7 页，和规格的 7 页 140 人吻合；12-17 上游是 185。代码没有会多算的逻辑。
   - 另一种可能：我们含满员，网页默认是否隐藏满员未查清，需实测。
4. **榜单字段**：ROI、PnL、胜率、回撤、AUM（parsers.ts:120-143）。**榜上有但没解析**：跟单人数 `followerCountNow`、跟单者收益。
5. **主页**：每窗口 6 个请求。已抓 ROI、PnL、回撤、胜率、总笔数、跟单者收益、跟单人数、AUM、分润比例、币种偏好；ROI 曲线、PnL 曲线、日成交量（parsers.ts:194-249）。持仓时长字段 `positionTimes` 有但没解析；主页没有登记发布契约。
6. **明细**：当前持仓、历史持仓（首次 180 天，最多 20 页，只追加）已实现；成交、划转没有公开接口。**跟单者抓逐人名单**，最多 30 页（index.ts:307-351），与规格 2.4 不一致。规格"Lead Orders、Order History 下面的按钮都要点"对应哪些接口未查清。
7. **抓取方式与出口**：先打开页面截取请求头再回放；`fetch_region=local`；榜单每 2 小时一次。
8. **身份**：ID 是 `uuid`。`copy-trade.ts` 没有 lbank 键；适配器注释里有模板 `https://www.lbank.com/copy-trading/lead-trader/{openId}`（index.ts:4-5）。
9. **差距**：上线前——预计人数改到 185 附近；90D 标"不提供"。上线后——榜单跟单人数、主页契约、跟单者改汇总、逐人链接。

---

## 规格 6.6：四个交易所的"去交易所查看"链接

确认：`lib/utils/copy-trade.ts` 里这四个都不带交易员 ID。

| 交易所   | 现在的链接（文件:行）                              | 适配器里有没有逐人模板                                                                                                                       |
| -------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| btcc     | `https://www.btcc.com/en-US/copy-trading`（:42）   | 有：`https://www.btcc.com/en-US/copy-trading/{traderId}`（`A/btcc/index.ts:4`）                                                              |
| bitunix  | `https://www.bitunix.com/copy-trading`（:45）      | 有：`https://www.bitunix.com/zh-tw/copy-trading/profile/{uid}`（`A/bitunix/index.ts:5`）                                                     |
| toobit   | `https://www.toobit.com/en-US/copy-trading`（:44） | 没有。代码里只有榜单页地址；另外现有链接写的是 `copy-trading`，适配器 referer 用的是 `copytrading`（`A/toobit/index.ts:75`），路径拼写不一致 |
| bitfinex | `https://www.bitfinex.com/`（:43）                 | 没有。上游没有按用户名的公开主页（`A/bitfinex/index.ts:34-39`）；最多只能链到 `https://leaderboard.bitfinex.com/`                            |

btcc 和 bitunix 的模板来自 6 月的代码注释，现在是否有效需实测。

顺带发现，同一个文件里还有三个来源**完全没有键**，页面上不会出现这个按钮，适配器里都有逐人模板：

- kucoin：`https://www.kucoin.com/copytrading/trader-profile/{leadConfigId}`（`A/kucoin/index.ts:4`）
- bitmart：`https://www.bitmart.com/en-US/ai/copy-trading/master-detail/{uuid}`（`A/bitmart/index.ts:4-5`）
- lbank：`https://www.lbank.com/copy-trading/lead-trader/{openId}`（`A/lbank/index.ts:4-5`）

另外 gtrade 在文件里的键是 `gains`（:62），phemex 的模板和适配器注释不一致。

---

## 汇总表

| 来源            | 规格要求的窗口 | 原生                     | 派生               | 榜单已解析字段                                | 主页是否按窗口抓              | 明细层已实现                                   | 人数偏差最可能的原因                 | 最大的差距                               |
| --------------- | -------------- | ------------------------ | ------------------ | --------------------------------------------- | ----------------------------- | ---------------------------------------------- | ------------------------------------ | ---------------------------------------- |
| btcc_futures    | 7/30/90        | 30                       | 7、90              | ROI、PnL、胜率、回撤、AUM、跟单人数           | 是，三个窗口                  | 当前持仓、历史持仓、跟单者逐人                 | +5%，无需解释                        | 12-14 起被 403 拦住；派生榜只有前 300 人 |
| bitunix_futures | 7/30/90        | 7/30/90                  | 无                 | ROI、PnL、胜率、回撤、AUM、跟单人数、小曲线   | 是                            | 当前持仓、历史持仓、跟单者逐人                 | 统计时间不同（4,005 是 6 月的数）    | 预计人数过期                             |
| toobit_futures  | 7/30/90        | 7/30/90                  | 无                 | ROI、PnL、胜率、Sharpe、AUM、跟单人数、小曲线 | 是                            | 当前持仓、历史持仓（上限 5 页）、前 6 名跟单者 | 规格未给；约 2,600–2,800             | 出口登记为本机；页面没实际看过           |
| bitfinex        | 未给           | 7/30                     | 无                 | PnL、用户名、排名                             | 无主页                        | 无                                             | 204 行减匿名行                       | 无 ROI，保持 shadow                      |
| kucoin_futures  | 7/30/90        | 30                       | 无                 | ROI、PnL、AUM、跟单人数、本金等               | 接口支持三个窗口，现在只抓 30 | 成交记录、跟单者逐人                           | 统计时间不同（榜单波动大）           | 7D/90D 没登记派生；无逐人链接            |
| okx_web3_solana | 7/30/90        | 7/30/90                  | 无                 | ROI、PnL、胜率、昵称、头像                    | 是                            | 无                                             | 统计时间不同 + 窗口不同              | 主页下半部分和明细全没做                 |
| phemex_futures  | 30/90          | 30/90                    | 无                 | ROI、PnL、胜率、回撤、AUM、跟单人数           | 是，30/90                     | 当前持仓、历史持仓                             | -9%，无需解释                        | 90D ROI 分母口径                         |
| hyperliquid     | 7/30/90        | 7/30                     | 90（allTime 口径） | ROI、PnL、AUM                                 | 一次响应切三个窗口            | 当前持仓、历史持仓（回放）                     | 不是同一个列表                       | 停抓；90D 口径；无门槛                   |
| gmx             | 7/30/90        | 7/30/90                  | 无                 | ROI、PnL、胜率、笔数、AUM                     | 是                            | 当前持仓                                       | 不是同一个列表（零门槛全部活跃账户） | 门槛未定；无曲线                         |
| gtrade          | 7/30/90        | 7/30/90                  | 无                 | PnL、胜率、笔数（ROI 空）                     | 一次成交抓取聚合三个窗口      | 成交记录、历史持仓                             | 预计人数数错（每窗口固定 25）        | ROI 自算要披露                           |
| bitmart_futures | 7/30/90        | 7/30/90（按 11-30 迁移） | 无                 | ROI、PnL、胜率、回撤、AUM、跟单人数           | 是                            | 当前持仓、历史持仓、订单、划转                 | 未在抓                               | 必须走新加坡而节点没在跑                 |
| lbank_futures   | 7/30           | 7/30                     | 无                 | ROI、PnL、胜率、回撤、AUM                     | 是，7/30                      | 当前持仓、历史持仓、跟单者逐人                 | 统计时间不同（134 → 185）            | 抓了逐人跟单名单；无逐人链接             |

## 未查清

1. **线上当前登记值**：没有连库。btcc、bitunix、kucoin、lbank 由种子的 inactive 改成 active 的那一步在迁移里找不到；它们现在的 `fetch_region`、`page_size`、`expected_count`、`deep_profile_topn` 只能看到种子值或代码注释。
2. **btcc**：403 是否和出口有关；Ongoing 下 Details/Summary 第二个选项对应的接口。
3. **toobit**：页面上实际有哪些模块；逐人主页 URL；页面域名和接口域名的可达性差别。
4. **kucoin**：页面 Filter 到底是窗口选择还是带单天数（代码注释说是后者，规格说是前者）。
5. **okx_web3_solana**：6,298 → 4,536 的直接证据（需查库里各次抓取的上游总数）；`meta.max_pages` 有没有被设；`rankBy=1` 对应哪一列。
6. **phemex**：recommend 接口是否等于页面 All Trader；ROI 分母。
7. **hyperliquid**：置为 inactive 的操作记录；上游文件的入榜门槛。
8. **gmx**：页面 60 人对应什么筛选。
9. **bitfinex**：`plu`、`plr` 的定义；有没有带权益的键；单币对榜；逐人页面。
10. **bitmart**：新加坡节点现在是否在跑；`20261130133327` 是否已应用；网页 58 对可见 21。
11. **lbank**：网页默认是否隐藏满员；Lead Orders / Order History 子按钮对应的接口。
12. **链接**：`copy-trade.ts` 的调用方传的是公开名（`btcc`）还是来源 slug（`btcc_futures`）。调用方在 `app/components/trader/`，不在只读范围内；如果传 slug，现有的键全都匹配不上。
13. `docs/audit/Arena_audit_data_v1.md` 在这个工作树里不存在，审计数字没有对照原文。
