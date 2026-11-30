# USDx 分榜设计（D4，2026-11-30）

跟踪：#728（总计划 #708 的 owner 决定 D4：USDx 计价的来源单独成榜）。
前序设计：`~/arena-backups/planning/9-step5-usdx-separate-board.md`（11-25，方案 A，11-26 上线部署负责人批准）。
本文在它的基础上，按 11-30 的仓库和生产只读核对，把**发布原子性、上线顺序、回滚**落到具体迁移和代码上。
和前序设计不同的地方集中写在第 3.4 节。

## 0. 结论

1. **一季仍是一次发布、一个事务、一个 seal、一个 serving head。** expected set、单源隔离、48 小时门、
   `serving_seasons`、serving head / serving sources、季级和每源 fence 一律不改。分榜只改"名次怎么编号"：
   `row_number() OVER (PARTITION BY rank_board ORDER BY arena_score DESC NULLS LAST, id)`。
2. **分榜键由数据库在 rerank 里盖章，不由评分 worker 写。** `leaderboard_ranks.rank_board` 是可空列；
   rerank 按来源注册表的计价（`arena.sources.currency`）给每个合格行写 `'usd'` / `'usdx'`，seal 核对。
   分榜开关是数据库函数 `arena.leaderboard_rank_board_split_enabled()`，第一个迁移里恒为 false，
   第二个迁移改成 true。开关关时所有行 `rank_board = NULL`，名次与现在**逐行相同**。
3. **开关在数据库里，所以任何版本的评分 worker 都能发布**：旧 worker 不知道这一列，写入不碰它，
   rerank 照样盖章。新 worker 读到开关打开时按分榜分别算分（Arena Score 只在本分榜群体内算百分位）。
   这样"迁移 → 网站 → worker → 开开关"任一步回退都不会让发布失败（第 5 节）。
4. **默认显示美元榜**（USDT / USDC / USD，约 88% 的行，含全部核心来源）。`board=usdx` 切到 USDx 榜。
   开关关时（未分榜）美元榜 = 全部行，与现在完全一样。
5. **切换没有空窗**：两个迁移都不写 `leaderboard_ranks`、不动 expected set 和 head（PG17 证明迁移前后
   `serving_seasons` 与每季可见行数逐行相同）；开关打开后，每季在它的下一次发布里原子地从"全局名次"
   换成"分榜名次"，期间旧 head 一直服务。

## 1. 现状（2026-11-30 生产只读核对 + 仓库 3cb4e6d78）

### 1.1 计价

| 计价 | 来源（active + serving）                                           |
| ---- | ------------------------------------------------------------------ |
| USDx | `bybit_mt5`、`gate_cfd`                                            |
| USDT | 其余 CEX 来源（binance*futures、bybit_copytrade→bybit、okx*\* 等） |
| USDC | `gmx`（serving）、`hyperliquid`（inactive，#684 暂停）             |
| USD  | `binance_web3_bsc`→binance_web3                                    |

- 唯一权威：`arena.sources.currency`（CHECK `USDT/USDx/USDC/USD`）。`lib/metric-trust.ts` 有一份副本并有一致性检查。
- 发布包每行带 `currency`（`source-publication-evidence.ts`），但 `mapArenaScoreRowToTraderRow` 之后丢掉；
  `leaderboard_ranks` 和 `public_ranked_leaderboard` 没有计价列。
- 每个 filter_source 只对应一个注册表行（`meta.legacy_platform` 或 slug），没有一对多。

### 1.2 名次和计分

- `public.rerank_leaderboard_publication`、`public.seal_leaderboard_rank_publication`（两处）、
  `public.arena_leaderboard_publication_proofs` 都按季全局 `row_number()` 编号（`20260724235000`、`20260725014000`；
  生产 prosrc 的 md5 与仓库逐字节一致：rerank `5c19c036…`、seal `77a6f41f…`、proofs `61d2bb78…`）。
- `scoreTraders` 把整季所有行放进一个百分位群体；USDx 行和 USDT 行互相影响分数。
- 代码里没有 `rank_board`；"board"一词在采集侧指一块交易所物理榜单，和这里的分榜不是一回事。

### 1.3 计价标注（11-22"上榜并标明计价单位"）现状

- **已有**：交易员详情页各面板（`formatMoney` 带单位，USDx 总是显示单位）、交易所榜单页、周榜、记录表。
- **没有**：首页主榜 PnL 一律 `$`（`lib/utils/format.ts formatPnL`）；详情页头部的名次/PnL 来自公开视图，
  视图没有计价，所以首屏 `headlinePnl` 被置空（`lib/data/serving/first-screen.ts`）；头部没有计价徽章。
- 即：11-22 的"标明计价单位"只在侧面落地，主榜没有。

## 2. 方案

### 2.1 数据库（迁移 1：`usdx_rank_board_columns`，开关关）

| 对象                                                     | 改动                                                                                                                                                        |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `public.leaderboard_ranks`                               | `ADD COLUMN rank_board text`，可空、无默认、无约束：PG17 上只改目录（与 `20261129122802 win_rate_basis` 同法），不触发任何 DML 触发器，所以不推进 fence     |
| `arena.leaderboard_rank_board_split_enabled()`           | 新函数，恒为 `false`（迁移 2 改成 `true`）                                                                                                                  |
| `arena.leaderboard_rank_board_for_source(filter_source)` | 新函数：开关关 → NULL；开关开 → 按注册表计价映射（USDx→`usdx`，USDT/USDC/USD→`usd`）；找不到或一对多 → 报错 23514（宁可这一轮不发，也不静默多出第三个分榜） |
| `public.arena_rank_board_state()`                        | 新函数（service_role）：返回开关和每个 filter_source 的分榜，评分 worker 在发布事务里读它，保证和 rerank 用同一份映射                                       |
| `rerank_leaderboard_publication`                         | 权威来源 CTE 多带一列分榜；`row_number()` 加 `PARTITION BY` 分榜；同一条 UPDATE 同时写 `rank` 和 `rank_board`（不合格行 `rank_board = NULL`）               |
| `seal_leaderboard_rank_publication`                      | 两处名次核对都改成分区编号，并同时核对 `rank_board` 等于注册表分榜；其余逐字不变                                                                            |
| `arena_leaderboard_publication_proofs`                   | 名次核对同上（目前代码里没有运行时调用者，只为与 seal 一致）                                                                                                |
| `public.public_ranked_leaderboard`                       | 末尾追加第 39 列 `rank_board`（CREATE OR REPLACE VIEW，保留 owner/选项/授权）                                                                               |

不改：`arena.sources`（worker 启动门钉住它的目录，见 `attempt-bound-capture-readiness.ts`）、expected set 函数、
隔离表、serving heads / sources、`serving_seasons`、fence 触发器、claim、cleanup、hero stats。

迁移的前置检查：三个函数的 prosrc sha256 必须是"本迁移之前的版本"或"本迁移的版本"（重放），视图必须是
`20261129122802` 的 38 列视图或本迁移的 39 列视图，否则拒绝，不覆盖别人改过的东西。

### 2.2 数据库（迁移 2：`usdx_rank_board_split_on`，打开开关）

只替换 `arena.leaderboard_rank_board_split_enabled()` 的函数体为 `true`。不写任何行、不动 head。
生效点是每季的下一次发布：rerank 盖章、seal 核对、触发器建新 head，一个事务完成。回滚文件把它改回 `false`。

### 2.3 为什么一季一个 head，而不是每季每榜一个 head

|               | 一季一个 head（采用）           | 每季每榜一个 head                                                                                                                        |
| ------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 改动面        | 3 个函数的名次窗口 + 1 列       | `season_id IN ('7D','30D','90D')` 写死在 41 个迁移 95 处（heads、fences、隔离、新鲜度、claim、seal…）和 88 个代码文件                    |
| expected set  | 不变                            | 每个分榜一套；USDx 只有 2 个来源，低于 `RANK_PUBLICATION_MIN_EXPECTED_SOURCES = 8` 会被拒发，"超过一半不新鲜"在 1 个来源停更时就整榜拒发 |
| #653 类风险   | expected set 和 head 的比较不变 | 新增 3 个 head 和 3 套 expected set，任何一边的集合变化都会让那个分榜整体下线                                                            |
| 两榜一致性    | 同一事务、同一轮数据            | 两榜不同时刻发布                                                                                                                         |
| 64,000 行上限 | 仍是整季合计（见 6.2）          | 每榜各自 64,000                                                                                                                          |

### 2.4 评分 worker（`publish-season.ts`）

- 发布事务里读 `public.arena_rank_board_state()`（函数不存在 = 迁移 1 未安装 → 按旧路径，不分组）。
- 开关开：按分榜把 `scorerRows` 分组，每组调一次 `deps.scoreCohort`，结果拼起来。行级规则（空窗、矛盾回撤、
  0 回撤中性、异常值）都是逐行判断，分组不影响；百分位和显示分只在本组内算。
- 开关关或只有一个分榜：只调一次，输入与现在完全相同（单测钉住"逐行相同"）。
- 写入 SQL 不写 `rank_board`（由 rerank 盖章），所以写入集哈希 `arena-rank-write-set@1` 不变。
- 写入顺序：开关开时先按分榜、再按 `orderRowsForWrite` 的规则，保证每个分榜内新行 id 的顺序和现在一致。
- 最小群体（上线部署负责人 11-26 裁定）：开关开时，某分榜有业绩（非空窗）的行少于 200，这个分榜本轮不发：
  它的来源以原因 `rank_board_below_minimum` 走现有单源隔离路径（同一事务、同一套事件），不并回美元榜。
  这条只在新 worker 上生效；旧 worker + 开关开时 USDx 榜照发（现在 USDx 每季 700–1,100 行有业绩，远高于 200）。

### 2.5 网站和 API

- 公开视图第 39 列 `rank_board`：`NULL` = 未分榜的旧发布（全局名次），`usd` / `usdx` = 分榜名次。
- 美元榜过滤：`rank_board IS NULL OR rank_board = 'usd'`；USDx 榜：`rank_board = 'usdx'`。
  未分榜时美元榜返回全部行，与现在逐行相同；USDx 榜为空，界面显示"USDx 榜尚未发布"而不是隐藏入口。
- `getLeaderboard`、`/api/traders`（含 Redis 缓存键、游标——游标是 `rank > n`，只在同一分榜内有效）、
  `/api/rankings`（`board` 加进白名单）、首页 SSR 初始页（缓存键加分榜）加 `board` 参数，缺省 `usd`。
- 首页：周期切换旁加"美元榜 / USDx 榜"两段切换，URL 参数 `board=usdx`（缺省不写，现有链接含义不变）；
  USDx 榜页头写明"两个榜的分数分别按各自群体计算，不可互相比较"。
- 计价标注：主榜 PnL 按行的分榜显示单位（USDx 行写 `USDx`，不写 `$`）；交易员详情页头部显示计价徽章
  （来自现有 `arena_source_capabilities` 的 `currency`）和"美元榜 / USDx 榜第 N 名"。
- 这次不改、单列后续的读取端（名次分子分母或跨来源排序会受影响，开关打开前要逐个处理或确认无害）：
  `CrossExchangePercentileBadge`（分母是全站人数）、综合榜 composite、站点地图分片排序、搜索、侧边栏 Top、
  推荐、`snapshot-ranks` / 名次告警（开关打开那一轮名次口径变化，应视为新起点）、OG/分享卡、Telegram、`/api/v3`。
  清单见前序设计第 2 节；开关打开（迁移 2）前必须逐项处理完，这是迁移 2 的前置条件。

## 3. 原子性和连续性分析

### 3.1 公开视图什么时候会空（现有规则）

`serving_seasons` 在读取时要求：head 的 expected set 等于当前 expected set；季 fence 和每源 fence 没变；
每源 48 小时内；`rank_valid_until` 未过。任何一条不满足 → 整季（或该来源）下线，直到下一次成功封存。

### 3.2 本方案逐条对照

| 动作                                  | 是否改 expected set | 是否写 leaderboard_ranks（推进 fence） | 是否动 head | 结论                                                                                    |
| ------------------------------------- | ------------------- | -------------------------------------- | ----------- | --------------------------------------------------------------------------------------- |
| 迁移 1：ADD COLUMN                    | 否                  | 否（目录变更，不触发语句级触发器）     | 否          | 当前 head 继续服务，可见行逐行不变（PG17 证明）                                         |
| 迁移 1：替换 rerank/seal/proofs、视图 | 否                  | 否                                     | 否          | 同上；视图多一列，旧列逐行不变                                                          |
| 迁移 1 之后的旧 worker 发布           | 否                  | 是（在发布事务里，和现在一样）         | 新 head     | `rank_board` 全为 NULL，名次与旧函数逐行相同                                            |
| 迁移 2：开关改 true                   | 否                  | 否                                     | 否          | 当前（全局名次）head 继续服务直到该季下次发布                                           |
| 开关开之后的发布                      | 否                  | 是                                     | 新 head     | 一个事务里 rerank 盖章 + 分区编号 + seal 核对 + 新 head；失败整体回滚，旧 head 继续服务 |
| 回滚迁移 2                            | 否                  | 否                                     | 否          | 当前（分榜）head 继续服务；下次发布 rerank 把 `rank_board` 清回 NULL、恢复全局名次      |

开关在数据库里，worker 的版本和开关之间没有"必须一致"的约束：
旧 worker + 开关开 = 名次分榜、分数仍按整季群体算（每榜内顺序仍按分数，只是分数尺度是混排的）；
新 worker + 开关关 = 与现在相同。两种组合都能正常发布，所以不存在"部署顺序错了就发不出去，48 小时后整季下线"的情况。

### 3.3 新增的拒发条件

- 开关开且某个权威来源在注册表里找不到或一对多 → rerank 报 23514，本轮回滚，旧 head 继续服务，告警走现有发布失败通道。
  生产核对：36 个来源每个 filter_source 恰好一个注册表行，计价都在 4 个值内，所以现在不会触发。
- seal 发现 `rank_board` 与注册表不一致（rerank 之后有人改了注册表计价）→ 23514，同上。

### 3.4 和前序设计（9-step5）的差别

| 前序设计                                              | 本文                          | 原因                                                                                                 |
| ----------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| `arena.sources` 加 `rank_board` 列                    | 不加；分榜由计价经函数映射    | worker 启动门钉住 `arena.sources` 的目录；映射改动走迁移，留评审记录                                 |
| `leaderboard_ranks.rank_board NOT NULL DEFAULT 'usd'` | 可空，NULL = 未分榜           | 默认 'usd' 会让现有 bybit_mt5 行"声称"自己在美元榜；NULL 才是真实状态                                |
| 评分 worker 写 `rank_board`                           | rerank 盖章，worker 不写      | 旧 worker 不认识这一列；若由 worker 写，回退 worker 版本会造成"一部分行有分榜、一部分没有"，只能拒发 |
| 开关是 worker 环境变量 `RANK_BOARD_SPLIT`             | 开关是数据库函数，迁移 2 打开 | 名次口径和数据库核对必须同一处决定；回滚 = 回滚迁移 2                                                |
| 写入集哈希升 `@2`                                     | 不变                          | worker 写入的内容不变                                                                                |

## 4. 上线顺序

| 步  | 内容                                                            | 谁                                                                                | 前置                                                              | 核对                                                                                                                          |
| --- | --------------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 1   | 应用迁移 1（`…_usdx_rank_board_columns`），避开偶数小时 :00–:12 | 上线部署负责人（主机试跑工具：迁移前后 serving_seasons 与每季可见行数一致才放行） | 无                                                                | 每季可见行数不变；`rank_board` 全为 NULL；下一轮发布正常且名次与上一轮规则一致                                                |
| 2   | 部署网站（PR 4：`board` 参数、切换、计价标注）                  | 同上                                                                              | 步 1（网站查询引用 `rank_board` 列，迁移前部署会让榜单 API 报错） | 默认榜与部署前一致；`board=usdx` 显示"尚未发布"                                                                               |
| 3   | 部署评分 worker（PR 3：读开关、分组计分、最小群体）             | 同上；避开 bybit_mt5 长抓取时段（#653 附带教训）                                  | 步 1（不满足时 worker 自动走旧路径，不会失败）                    | 开关关：发布日志、名次、分数与上一轮同规则                                                                                    |
| 4   | 处理 2.5 节"后续读取端"清单                                     | 网站会话                                                                          | 步 2                                                              | 各页不出现两个第 1 名、不跨榜按分数排                                                                                         |
| 5   | 应用迁移 2（`…_usdx_rank_board_split_on`）                      | 上线部署负责人                                                                    | 步 2、3、4                                                        | 三季各自下一轮发布后：每榜名次从 1 连续；USDx 榜只有 bybit_mt5 / gate_cfd；美元榜没有 USDx 行；可见总行数与上一轮只差正常波动 |
| 6   | 观察两轮后再进入放开每源上限                                    | —                                                                                 | 步 5                                                              | —                                                                                                                             |

## 5. 回滚

| 层          | 办法                                                         | 影响                                                                                               |
| ----------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| 迁移 2      | 回滚文件把开关改回 false                                     | 当前分榜 head 继续服务；下次发布恢复全局名次                                                       |
| 评分 worker | 回退镜像                                                     | 任何版本都能发布（第 3.2 节）                                                                      |
| 网站        | 回退部署                                                     | 旧网站不读 `rank_board`；开关开时它会显示两个第 1 名，所以若迁移 2 已应用，先回滚迁移 2 再回退网站 |
| 迁移 1      | 回滚文件恢复三个函数的原函数体（sha 核对）和 38 列视图、删列 | 删列需要 `rank_board` 全为 NULL（开关关后至少每季发布一轮）；回滚文件检查这一点                    |

## 6. 不确定、需要 owner 或上线部署负责人确认的事

1. **USDC、USD 归美元榜**：规格 §5.8 不允许默认 1:1 合并；11-26 裁定"本次不改变现状，留在美元榜，待 owner 签字"。
   本设计把映射写在一个函数里，签字后改一个迁移即可（gmx、hyperliquid 是 USDC，binance_web3 是 USD）。
2. **64,000 行上限仍按整季合计**：现在每源上限 1,000，合计约 1.2 万行，不受影响；"不设上限"时
   美元榜约 4 万 + USDx 约 3.3 万 = 7.3 万，会超。按季一个 head 不能靠分榜解决这件事，需要和放开上限一起定
   （按来源设上限或改硬上限），不在本次范围。
3. **最小群体 200 行**：来自 11-25 一份数据的子样本试验，不是理论值；本设计按裁定实现，常量可调。
4. **USDx = 1:1 USDT**：Bybit、Gate 帮助中心的说法，没有独立核实。分榜后只影响 PnL 维度跨过 1,000 下限的少数行。
5. **"超过 X% 交易员"徽章、综合榜、站点地图等后续读取端**（2.5 节）：本次只列出，迁移 2 之前必须处理。
6. **hero 人数**：按裁定显示两榜合计，不改 `get_hero_stats`。

## 7. PR 拆分

| PR   | 内容                                                                                | 迁移         |
| ---- | ----------------------------------------------------------------------------------- | ------------ |
| 1    | 本设计文档                                                                          | 否           |
| 2    | 迁移 1、迁移 2、两个回滚文件、PG17 证明（接 CI）、`database.types.ts`、迁移计数测试 | 是（只生成） |
| 3    | 评分 worker：读开关、分组计分、最小群体隔离                                         | 否           |
| 4    | 网站：`board` 参数、首页切换、PnL 单位、详情页计价徽章                              | 否           |
| 后续 | 2.5 节读取端清单                                                                    | 否           |

实际：数据库 #741，评分 worker #742，网站 #743（API + 首页切换；每行 PnL 单位与详情页计价徽章留给界面会话，迁移 2 之前完成）。

## 8. 已确认（2026-11-30 协调人）

- USDC、USD 归美元榜：认可。
- 与 9-step5 不同的四处（一季一个 head、`rank_board` 由 rerank 盖章、开关放在数据库且列可空、不给 `arena.sources` 加列）：认可。
- 64,000 行上限：和放开每源上限一起处理，这次不改。
