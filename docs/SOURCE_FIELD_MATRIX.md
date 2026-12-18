# 逐来源字段对照表（交易所提供 / 已解析 / 已入库 / 已公开）

> issue #953。目的：把公开榜上的每一个空格归到确定的一类——「交易所不提供」还是「我们没抓 / 抓了没上榜」。
> 机器可读的「该所不提供」清单在 `lib/rankings/source-field-availability.ts`（界面据此显示「该所不提供」而不是空白），
> 测试 `lib/rankings/__tests__/source-field-availability.test.ts` 用仓库里的夹具核对其中的关键条目。

## 0. 怎么读这张表

### 0.1 证据口径

- **(a) 交易所响应里有没有**：只看仓库里录制的夹具（`lib/ingest/adapters/<适配器>/__tests__/fixtures/`）和解析器读的字段，写出文件名和 JSON 路径。
  不凭印象判断某个交易所「应该有」什么。夹具里没有、也没有别的证据的，写「未知，需要一次线上抓取」。
- **(b) 适配器解析了没有**：榜单解析器的 `headline*` 字段和主页解析器的 `ParsedStats` 字段（对全部夹具跑一遍解析器得到的非空字段，2026-12-04）。
- **(c) 写入 `arena.trader_stats` 了没有**：榜单走 `lib/ingest/serving/headline-stats-sql.ts`，主页走 `lib/ingest/serving/profile-stats-sql.ts`；
  解析器输出的列都会写入，所以 (b) 有值即 (c) 有值，下面不再逐格重复，只标出例外。
- **(d) 公开视图 / 接口输出了没有**：`arena.publication_score_rows_json`（迁移 `20261129122803`）→ `lib/rankings/publication/arena-score-row-mapper.ts`
  → `score-traders.ts` → `publish-season.ts` → `public.leaderboard_ranks` → `public_ranked_leaderboard` → `app/api/rankings/route.ts`。

### 0.2 公开这一步的规则（决定了 (c) 有值为什么 (d) 仍然是空）

`publication_score_rows_json` 不直接读 `trader_stats` 的值，只读**有证据**的值：

| 公开字段                   | 取自                                                                                        | 条件                             |
| -------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------- |
| `roi` / `pnl` / `win_rate` | 榜单条目 `leaderboard_entries.headline_*`；榜单没有时才取有证据的 `trader_stats`            | 榜单通过人数门                   |
| `max_drawdown`             | `trader_stats.mdd`                                                                          | `'mdd'` 在证据清单里             |
| `copiers`                  | `trader_stats.copier_count`                                                                 | `'copier_count'` 在证据清单里    |
| `trades_count`             | `trader_stats.total_positions`                                                              | `'total_positions'` 在证据清单里 |
| `sharpe_ratio`             | `trader_stats.sharpe`                                                                       | `'sharpe'` 在证据清单里          |
| `sortino_ratio`            | `trader_stats.extras.sortino`                                                               | `'sortino'` 在证据清单里         |
| `handle` / `avatar_url`    | `arena.traders.nickname` / `avatar_url_mirror`、`avatar_url_origin`；头像为空时用交易所图标 | 无                               |

证据清单只有两个来源：

1. **榜单证据**（`trader_stats.evidence_metrics`）：这一次榜单写入**自己送来**的非空列。也就是说，榜单解析器给出 `headlineMdd` / `headlineSharpe` /
   `headlineCopierCount` / `headlineTotalPositions` 时，这个值对榜上**所有**交易员直接有证据。
2. **主页证据**（`trader_stats.profile_evidence_metrics`）：只有登记了主页采集契约（`lib/ingest/profile-capture/contract.ts`，
   各适配器的 `profile-capture-contract.ts`）的来源，且只有契约里列出的指标，在一次完整且新鲜的主页采集后才有证据。

所以「主页解析器解析了、也写进了 `trader_stats`，但该来源没有契约或契约没列这个指标」的值，一律不公开。这就是下文的 **C 类**。

另外三条对所有来源都成立：

- **`followers`**：公开的 `followers` 是 Arena 站内关注数（`score-traders.ts` 用站内关注数覆盖），不是交易所字段；`arena-score-row-mapper.ts` 把它置空后由站内计数填 0。不属于任何来源的缺口。
- **`aum`**：榜单 `headlineAum` 和主页 `aum` 都写入 `trader_stats.aum`，但 `leaderboard_ranks` / `public_ranked_leaderboard` / `/api/rankings` 没有这一列，榜单接口不输出（交易员详情页另行读取）。
- **`trading_style`（交易风格）**：`arena-score-row-mapper.ts` 固定写 `trading_style: null`，发布链路里没有任何一步给它赋值，所以对全部来源 100% 为空。
  这不是交易所字段缺失：部分交易所的风格标签已被解析并存在 `trader_stats.extras`（bitget `style_labels`、gate `style_labels`、htx `style_tags`、mexc `style_tags`、xt `style_labels`），只是没有进入发布。
- **`sortino_ratio` 的接口输出**：`route.ts` 的查询列里有 `sortino_ratio`，但响应映射（`mapPublicRankedRow`）没有输出这个键，所以即便 `leaderboard_ranks.sortino_ratio` 有值，`/api/rankings` 的响应里也没有它。

### 0.3 分类

| 代号 | 含义                                                                                        | 处理                                |
| ---- | ------------------------------------------------------------------------------------------- | ----------------------------------- |
| A    | **交易所不提供**：适配器读取的全部接口的录制响应里没有这个值，或只有非本周期的值（终身值）  | 写入 `source-field-availability.ts` |
| B    | **提供了但没解析**：夹具里有，解析器没取（或只留在 `raw` / `extras`）                       | 修解析器，配夹具测试                |
| C    | **解析了但公开前丢了**：`trader_stats` 有值，但没有榜单证据也没有主页契约证据，或接口没输出 | 加榜单提升、主页契约或接口字段      |
| D    | **覆盖问题**：字段链路是通的，个别交易员为空（未做主页采集、上游对该交易员返回空）          | 不是字段缺口                        |
| U    | **未知**：仓库里的证据不足以判断，需要一次线上抓取或数据库取证                              | 列在第 4 节                         |

公开名与 arena 来源名：公开接口用 `arena.sources.meta.legacy_platform`（没有则用来源 slug）。本表确认的对应：`gateio` = `gate_futures`、
`bybit` = `bybit_copytrade`、`blofin` = `blofin_futures`。`bitunix` / `phemex` / `xt` / `btcc` 对应各自的 `*_futures` 来源（该映射存在数据库里，
本次没有读数据库，按适配器只有一个合约来源推定）。

## 1. 现状（2026-12-04 公开接口，90D 前 2000 名，各字段为空的比例 %）

| 公开来源        | 人数 | 回撤 | 夏普 | 交易笔数 | 跟单人数 | 说明（详见第 2 节）              |
| --------------- | ---- | ---- | ---- | -------- | -------- | -------------------------------- |
| binance_futures | 720  | 0    | 100  | 46       | 100      | 夏普 A；笔数 D；跟单人数 B       |
| bybit           | 344  | 0    | 1    | 100      | 3        | 笔数 A                           |
| gateio          | 309  | 0    | 1    | 100      | 100      | 笔数 C；跟单人数 B               |
| bitget_cfd      | 152  | 1    | 100  | 0        | 100      | 夏普 A；跟单人数 B               |
| bitget_futures  | 122  | 2    | 100  | 100      | 100      | 夏普 A；笔数 C；跟单人数 B       |
| bitunix         | 80   | 1    | 100  | 100      | 100      | 夏普 A；笔数 C；跟单人数 B       |
| blofin          | 71   | 0    | 10   | 0        | 0        | 齐                               |
| binance_web3    | 52   | 100  | 100  | 100      | 100      | 回撤 / 夏普 / 跟单人数 A；笔数 U |
| gmx             | 41   | 100  | 100  | 100      | 100      | 回撤 / 夏普 / 跟单人数 A；笔数 B |
| toobit_futures  | 32   | 0    | 25   | 100      | 6        | 笔数 A                           |
| htx_futures     | 22   | 5    | 100  | 100      | 100      | 夏普 A；笔数 C；跟单人数 B       |
| okx_futures     | 21   | 100  | 100  | 100      | 38       | 回撤 / 夏普 / 笔数 A；跟单人数 U |
| blofin_spot     | 10   | 0    | 0    | 0        | 0        | 齐                               |
| phemex          | 9    | 0    | 100  | 100      | 0        | 夏普 A；笔数 C                   |
| xt              | 7    | 0    | 100  | 100      | 0        | 夏普 A；笔数 C                   |
| binance_spot    | 6    | 0    | 100  | 100      | 100      | 胜率 / 夏普 / 笔数 A；跟单人数 B |
| btcc            | 1    | 100  | 100  | 100      | 100      | 夏普 A；其余见 2.16              |
| htx_spot        | 1    | 0    | 100  | 100      | 100      | 同 htx_futures                   |

收益率、盈亏、昵称、头像对全部来源 0% 为空；交易风格对全部来源 100% 为空（0.2）；`sortino_ratio` 不在接口响应里（0.2）。

## 2. 逐来源对照

每张表的列：(a) 交易所响应（夹具 + 路径）、(b) 解析、(d) 公开、结论。(c) 按 0.1 的说明与 (b) 相同。
`roi` / `pnl` / `昵称` / `头像` 在所有来源都由榜单提供并公开，除非另有说明，不逐张重复。

### 2.1 binance_futures / binance_spot（适配器 `binance`）

主页周期：7 / 30 / 90。主页契约：`binance_futures-profile-capture@1`（`mdd`、`total_positions`），`binance_spot-profile-capture@1`（`mdd`）。

| 字段         | (a) 交易所响应                                                                                                                                                                             | (b) 解析                                                           | (d) 公开                       | 结论                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------ | ---------------------------------- |
| win_rate     | 合约榜 `leaderboard-p1.json` `data.list[].winRate`；现货榜没有；现货主页 `profile-performance-spot-7D.json` 与 `-90D.json` 的 `data.winRate` 同为 `17.59`（终身胜率日占比）                | 合约 `headlineWinRate`；现货存 `extras.lifetime_win_rate`          | 合约有；现货无                 | 合约通；现货 **A**                 |
| max_drawdown | 榜 `data.list[].mdd`；主页 `performance-7.json` `data.mdd`（各周期不同）                                                                                                                   | `headlineMdd` + 主页 `mdd`                                         | 有（榜单证据 + 契约）          | 通                                 |
| sharpe_ratio | 主页 `detail.json`、`performance-7.json`、`performance-90.json` 的 `data.sharpRatio` 同为 `"3.16850933"`；现货同理（`0.65024607`）；合约榜 `data.list[].sharpRatio` 20 行里 19 行为 `null` | 主页 `sharpe`（写入 `trader_stats`）                               | 无（契约有意不列：不是周期值） | **A**（只有终身值，没有周期夏普）  |
| sortino      | 全部 binance 夹具里没有 sortino 键                                                                                                                                                         | 无                                                                 | 无                             | **A**                              |
| trades_count | 合约主页 `profile-performance-futures-90D.json` `data.totalOrder`（可为 `null`：`...-30D-no-total.json`）；现货主页没有订单数；榜上没有                                                    | 主页 `totalPositions`（合约）                                      | 合约：契约证据；现货无         | 合约 **D**（46% 空）；现货 **A**   |
| copiers      | 榜 `leaderboard-p1.json`、`spot-leaderboard-p1.json` `data.list[].currentCopyCount`；主页 `detail.json` `data.currentCopyCount`                                                            | 榜单**未取**（只在 `raw`）；主页 `copierCount`（契约未列，无证据） | 无                             | **B**（榜单已有，未提升）→ 第 3 节 |
| aum          | 榜 `data.list[].aum`                                                                                                                                                                       | `headlineAum`                                                      | 接口无此列                     | 见 0.2                             |

合约笔数 46% 为空的原因是覆盖：只有做过完整主页采集的交易员才有契约证据，且上游会对部分交易员返回 `totalOrder: null`。

### 2.2 bybit（`bybit_copytrade`，适配器 `bybit-copytrade`）

主页契约：`bybit_copytrade-profile-capture@1`（`roi`、`pnl`、`win_rate`、`mdd`、`sharpe`、`sortino`）。

| 字段         | (a) 交易所响应                                                                                                                                 | (b) 解析                                                                         | (d) 公开                                 | 结论                          |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------- | ----------------------------- |
| max_drawdown | 榜 `leaderboard-p1.json` `metricValues`；主页 `leader-income.json` `result.{seven,thirty,ninety}DayDrawDownE4`                                 | `headlineMdd` + 主页                                                             | 有                                       | 通                            |
| sharpe_ratio | 榜 `metricValues`；主页 `result.{p}SharpeRatioE4`                                                                                              | `headlineSharpe` + 主页                                                          | 有                                       | 通                            |
| sortino      | 主页 `result.{p}SortinoRatioE4`                                                                                                                | `extras.sortino`                                                                 | 进 `leaderboard_ranks`；接口响应没有该键 | **C**（接口未输出，0.2）      |
| trades_count | `leader-income.json` 只有终身的 `result.cumTradeCount` 和每周频率 `{p}WeekTradeCountE2`；没有周期笔数。周期只有 `{p}WinCount` / `{p}LossCount` | `totalPositions` = 胜 + 负（Arena 求和，与 `cumTradeCount` 不等：62 对 15 + 50） | 无（契约有意不列）                       | **A**（没有周期笔数这个字段） |
| copiers      | 榜 `result.leaderDetails[].currentFollowerCount`                                                                                               | `headlineCopierCount`                                                            | 有                                       | 通                            |

### 2.3 gateio（`gate_futures`）与 `gate_cfd`（适配器 `gate`）

主页契约：`gate_futures-profile-capture@1`（7 / 30 / 90，只列 `total_positions`，迁移 `20261204200352`）。`gate_cfd` 没有主页契约。

| 字段         | (a) 交易所响应                                                                                                                                                                                                                                       | (b) 解析                                   | (d) 公开                                  | 结论                                                          |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------- | ------------------------------------------------------------- |
| max_drawdown | 榜 `leaderboard-fut-p1.json` `data.list[].max_drawdown`；CFD 榜全为 `"0"`（含义未证实，见 `UNREACHABLE_FIELDS_LEDGER.md`）                                                                                                                           | 合约 `headlineMdd`；CFD 不输出             | 合约有                                    | 合约通；CFD 含义未证实                                        |
| sharpe_ratio | 榜 `data.list[].sharp_ratio`                                                                                                                                                                                                                         | `headlineSharpe`                           | 有                                        | 通                                                            |
| sortino      | gate 夹具里没有 sortino 键                                                                                                                                                                                                                           | 无                                         | 无                                        | **A**                                                         |
| trades_count | 主页 `detail-fut.json` `data.{seven_profit,month_profit,three_month_profit}.trade_num` = 23 / 59 / 178（终身块 356；各块等于本块 `win_num + loss_num`）；榜 `board-pnl-currency-probe-20261201.json` `boards[].payload.data.list[].trade_num` 也有值 | 主页 `totalPositions`；榜单未取            | 做过主页采集的交易员有（契约 @1，待应用） | 合约通（上线前为 **C**）；榜上 `trade_num` 是不是周期值 **U** |
| copiers      | 榜 `leaderboard-fut-p1.json` `data.list[].curr_follow_num`、`leaderboard-cfd-p1.json` `data.lists[].curr_follow_num`；主页同名字段                                                                                                                   | 榜单**未取**；主页 `copierCount`（无证据） | 无                                        | **B** → 第 3 节                                               |

### 2.4 bitget_futures / bitget_cfd / bitget_spot（适配器 `bitget`）

主页契约：只有 `bitget_cfd-profile-capture@1`（`roi`、`pnl`、`win_rate`、`mdd`、`total_positions`）。

| 字段         | (a) 交易所响应                                                                                                                                         | (b) 解析                                     | (d) 公开                           | 结论               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- | ---------------------------------- | ------------------ |
| max_drawdown | 合约榜 `uta-board-futures-7d-p1.json` `data.rows[].itemVoList[max_retracement]`；CFD 主页 `cfd-profile-capture-90.json` `performance.data.maxDrawDown` | 合约 `headlineMdd`；CFD 主页 `mdd`           | 有                                 | 通                 |
| sharpe_ratio | bitget 全部夹具没有 sharpe 键                                                                                                                          | `sharpe: null`                               | 无                                 | **A**              |
| sortino      | 同上                                                                                                                                                   | 无                                           | 无                                 | **A**              |
| trades_count | 主页 `uta-performance-30.json` `data.totalTrades`、`cfd-profile-capture-90.json` `performance.data.totalTrades`                                        | 主页 `totalPositions`                        | CFD 有（契约）；合约无（没有契约） | CFD 通；合约 **C** |
| copiers      | 榜 `uta-board-futures-7d-p1.json`、`uta-board-cfd-30d-tail.json` `data.rows[].followCount`；主页 `uta-details.json` `data.detail.curFollowCount`       | 榜单**未取**；主页 `copierCount`（契约未列） | 无                                 | **B** → 第 3 节    |

### 2.5 bitunix（适配器 `bitunix`）

没有主页契约。

| 字段             | (a) 交易所响应                                                             | (b) 解析                                   | (d) 公开 | 结论                                        |
| ---------------- | -------------------------------------------------------------------------- | ------------------------------------------ | -------- | ------------------------------------------- |
| max_drawdown     | 榜 `trader-list-30d-p1.json` `data.records[].mdd`                          | `headlineMdd`                              | 有       | 通                                          |
| sharpe / sortino | bitunix 夹具（`detail.json`、`statistic-30.json`、榜）没有这两个键         | 无                                         | 无       | **A**                                       |
| trades_count     | 主页 `statistic-30.json` 只有 `winCount` / `lossCount`                     | `totalPositions` = 胜 + 负（Arena 求和）   | 无       | **C**（且是求和值，需先定是否算交易所字段） |
| copiers          | 榜 `data.records[].currentFollow`；主页 `detail.json` `data.currentFollow` | 榜单**未取**；主页 `copierCount`（无证据） | 无       | **B**（未修，列入第 4 节）                  |

### 2.6 blofin / blofin_spot（适配器 `blofin`）

主页契约：`blofin_futures-profile-capture@1`、`blofin_spot-profile-capture@1`（`total_positions`、`win_rate`）。

| 字段         | (a) 交易所响应                                          | (b) 解析              | (d) 公开                     | 结论  |
| ------------ | ------------------------------------------------------- | --------------------- | ---------------------------- | ----- |
| max_drawdown | 榜 `board-fut-30.json` `data.trader_info[].mdd`         | `headlineMdd`         | 有                           | 通    |
| sharpe_ratio | 榜 `data.trader_info[].sharpe_ratio`                    | `headlineSharpe`      | 有                           | 通    |
| sortino      | 主页 `profile-indicators-d30.json` `data.sortino_ratio` | `extras.sortino`      | 无（契约未列；接口也不输出） | **C** |
| trades_count | 主页 `data.trades`                                      | `totalPositions`      | 有（契约）                   | 通    |
| copiers      | 榜 `data.trader_info[].followers`                       | `headlineCopierCount` | 有                           | 通    |

### 2.7 binance_web3（适配器 `binance-web3`，只有榜单）

| 字段                            | (a) 交易所响应                                                                         | (b) 解析       | (d) 公开 | 结论                                                            |
| ------------------------------- | -------------------------------------------------------------------------------------- | -------------- | -------- | --------------------------------------------------------------- |
| max_drawdown / sharpe / sortino | `board-page.json`、`board-capture-90d.json` 没有这些键                                 | 无             | 无       | **A**（主页被 AWS WAF 挡住，见 `UNREACHABLE_FIELDS_LEDGER.md`） |
| trades_count                    | 榜 `data.data[].totalTxCnt`、`buyTxCnt`、`sellTxCnt`（链上**交易笔数**，不是平仓笔数） | 未作为笔数取出 | 无       | **U**（要先定「链上交易笔数」能否当作 `trades_count` 展示）     |
| copiers                         | 钱包榜，没有跟单；夹具里没有该键                                                       | 无             | 无       | **A**                                                           |

### 2.8 gmx（适配器 `gmx`，纯链上）

| 字段                            | (a) 来源响应                                                                         | (b) 解析                                                        | (d) 公开           | 结论                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------- | ------------------ | --------------------------------------------------------- |
| max_drawdown / sharpe / sortino | `period-account-stats.json`、`board-capture-7d.json` 没有这些键                      | 无（按设计留空：可用历史是总盯市口径，与上榜的已实现口径不同）  | 无                 | **A**（来源不提供；纯链上来源允许自算，但现有口径不支持） |
| trades_count                    | 榜 `board-capture-7d.json` `data.periodAccountStats[].closedCount`、`wins`、`losses` | 榜单只算胜率，未提升笔数；主页 `totalPositions` = wins + losses | 无（没有主页契约） | **B**（榜上就有，未提升；列入第 4 节）                    |
| copiers                         | 不是跟单产品；夹具里没有该键                                                         | 无                                                              | 无                 | **A**                                                     |

### 2.9 toobit_futures（适配器 `toobit`）

主页契约：`toobit_futures-profile-capture@1`（`mdd`）。

| 字段         | (a) 交易所响应                                                                                                                          | (b) 解析                         | (d) 公开 | 结论                        |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | -------- | --------------------------- |
| max_drawdown | 主页 `profile-capture-90.json` `radar.data.leaderMaximumDrawdown`                                                                       | 主页 `mdd`                       | 有       | 通                          |
| sharpe_ratio | 榜 `leaders-new-p1.json` `data.list[].sharpeRatio`                                                                                      | `headlineSharpe`                 | 有       | 通（25% 空属 **D** / 上游） |
| sortino      | 夹具里没有                                                                                                                              | 无                               | 无       | **A**                       |
| trades_count | 主页 `profile-capture-7/30/90.json` `detail.data.tradeCount` 三个周期同为 `"545"`（终身）；榜 `data.list[].leaderOrderCount` 同为终身数 | 存 `extras.trade_count_lifetime` | 无       | **A**（只有终身笔数）       |
| copiers      | 榜 `data.list[].currentFollowerCount`                                                                                                   | `headlineCopierCount`            | 有       | 通                          |

### 2.10 htx_futures / htx_spot（适配器 `htx`）

没有主页契约。主页只有 90 天一个周期。

| 字段             | (a) 交易所响应                                                                 | (b) 解析                                   | (d) 公开 | 结论                        |
| ---------------- | ------------------------------------------------------------------------------ | ------------------------------------------ | -------- | --------------------------- |
| max_drawdown     | 榜 `rank-futures-p1.json` `data.itemList[].mdd`                                | `headlineMdd`                              | 有       | 通                          |
| sharpe / sortino | `performance.json`、`base-info.json`、榜都没有                                 | `sharpe: null`                             | 无       | **A**                       |
| trades_count     | 主页 `performance.json` 只有 `winNum` / `lossNum`（和每周频率 `weekTradeNum`） | `totalPositions` = 胜 + 负（Arena 求和）   | 无       | **C**（求和值，同 bitunix） |
| copiers          | 榜 `data.itemList[].copyUserNum`；主页 `performance.json` `data.copyUserNum`   | 榜单**未取**；主页 `copierCount`（无证据） | 无       | **B**（未修，列入第 4 节）  |

### 2.11 okx_futures / okx_spot（适配器 `okx`）

主页契约：`okx_futures-profile-capture@1`、`okx_spot-profile-capture@1`（`roi`、`pnl`）。部分周期是派生榜（`lib/ingest/source-inventory.ts` 的说明）。

| 字段                            | (a) 交易所响应                                                                                              | (b) 解析                       | (d) 公开         | 结论                                                           |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------ | ---------------- | -------------------------------------------------------------- |
| win_rate                        | 榜 `board-page.json` `board.ranks[].winRatio`（盈利**天数**占比，`win_rate_basis = profitable_days`）       | `headlineWinRate` + basis 标签 | 有               | 通（口径是天）                                                 |
| max_drawdown / sharpe / sortino | `board-page.json`、`board-capture-swap.json`、`profile-bundle.json`（`stats` / `pnl` / `preference`）都没有 | 无                             | 无               | **A**（已录制的接口里没有）                                    |
| trades_count                    | 主页 `profile-bundle.json` `stats.data[].profitDays` / `lossDays` 是天数；没有笔数                          | 存 `extras.profit_days` 等     | 无               | **A**                                                          |
| copiers                         | 榜 `board.ranks[].copyTraderNum`                                                                            | `headlineCopierCount`          | 部分（38% 为空） | **U**（推测与派生榜不写榜单证据有关，需数据库取证，见第 4 节） |

### 2.12 phemex（`phemex_futures`，适配器 `phemex`）

主页契约：`phemex_futures-profile-capture@1`（30 / 90；只列 `total_positions`，登记迁移 `20261216145654` 待应用，#1448）。

| 字段             | (a) 交易所响应                                                                   | (b) 解析              | (d) 公开       | 结论                |
| ---------------- | -------------------------------------------------------------------------------- | --------------------- | -------------- | ------------------- |
| max_drawdown     | 榜 `recommend-p1.json` `data.rows[].mdd{30,90,180}d`                             | `headlineMdd`         | 有             | 通                  |
| sharpe / sortino | 夹具里没有                                                                       | 无                    | 无             | **A**               |
| trades_count     | 主页 `user-detail.json` `data.tradeData.tradeCount{30,90,180}d`（周期值）        | 主页 `totalPositions` | 待登记迁移应用 | **C**（契约已写好） |
| copiers          | 榜 `data.rows[].followerCount`（解析器取这个）；另有 `copyTradeData.copierCount` | `headlineCopierCount` | 有             | 通                  |

### 2.13 xt（`xt_futures`，适配器 `xt`；`xt_spot` 已停用）

主页契约：`xt_futures-profile-capture@1`（7 / 30 / 90；只列 `total_positions`，登记迁移 `20261216131438` 待应用，#1421）。

| 字段             | (a) 交易所响应                                                                                                      | (b) 解析              | (d) 公开       | 结论                |
| ---------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------- | -------------- | ------------------- |
| max_drawdown     | 榜 `leaderboard-fut-30.json` `result.items[].maxRetraction`                                                         | `headlineMdd`         | 有             | 通                  |
| sharpe / sortino | 夹具里没有（解析器注释：任何接口都不给）                                                                            | `sharpe: null`        | 无             | **A**               |
| trades_count     | 主页 `profile-stats-{交易员}-{7,30,90}.json` `result.totalTransactions`（周期笔数，等于 `profitCount + lossCount`） | 主页 `totalPositions` | 待登记迁移应用 | **C**（契约已写好） |
| copiers          | 榜 `result.items[].followerCount`                                                                                   | `headlineCopierCount` | 有             | 通                  |

### 2.14 mexc_futures（适配器 `mexc`）

主页契约：`mexc_futures-profile-capture@3`（30 / 90；`roi`、`pnl`、`sharpe`、`mdd`、`win_rate`、`total_positions`，迁移 `20261204194819`）。
`@2` 只列 `roi`、`pnl`。今天的 90D 前 2000 名里没有 mexc 行。

| 字段         | (a) 交易所响应                                                                                                                                                    | (b) 解析                             | 结论                          |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ----------------------------- |
| sharpe_ratio | `recorded-98113466-30d.json` `[].payload.trader.data.sharpRatio = 3.6403`，`...-90d.json` 同一交易员为 `4.0587`（随周期变化）；旧夹具 `trader-30.json` 没有这个键 | 主页 `sharpe`（`num(t.sharpRatio)`） | 通（契约 @3；上线前为 **B**） |
| max_drawdown | 同两份文件 `trader.data.maxDrawdown = 0.0867 / 0.2413`                                                                                                            | 主页 `mdd`                           | 通（契约 @3；上线前为 **C**） |
| trades_count | 同两份文件 `trader.data.openTimes = 879 / 2350`                                                                                                                   | 主页 `totalPositions`                | 通（契约 @3；上线前为 **C**） |
| copiers      | 榜 `leaderboard-p1.json` `data.content[].followers`；主页 `trader.data.followers`                                                                                 | 榜单未取；主页 `copierCount`         | **B**（榜上有，未提升）       |

### 2.15 btcc（`btcc_futures`，适配器 `btcc`）

主页契约：`btcc_futures-profile-capture@1`（`roi`、`pnl`）。30D / 90D 是派生榜。

| 字段             | (a) 交易所响应                                                                       | (b) 解析                     | (d) 公开 | 结论                                        |
| ---------------- | ------------------------------------------------------------------------------------ | ---------------------------- | -------- | ------------------------------------------- |
| max_drawdown     | 榜 `trader-page-p1.json` `rows[].maxBackRate`；主页 `gain-7.json` `data.maxBackRate` | `headlineMdd` + 主页 `mdd`   | 90D 无   | **C**（派生周期没有榜单证据，契约未列 mdd） |
| sharpe / sortino | 夹具里没有                                                                           | 无                           | 无       | **A**                                       |
| trades_count     | 主页 `gain-7.json` `data.totalTradeNum`、`totalWinTradeNum`                          | 主页 `totalPositions`        | 无       | **C**（契约未列）                           |
| copiers          | 榜 `rows[].followNum`；主页 `info.json` `data.followNum`                             | 榜单未取；主页 `copierCount` | 无       | **B**                                       |

### 2.16 其余已注册来源（今天不在 90D 前 2000 名里，按夹具和解析器记录）

| 来源（适配器）                | 回撤                                   | 夏普                                  | 交易笔数                                                                                     | 跟单人数                                                                   | 备注                                                                                |
| ----------------------------- | -------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| bybit_mt5（`bybit-mt5`）      | 榜 `maxDrawDownE4` → `headlineMdd`     | 榜 `sharpeRatioE4` → `headlineSharpe` | 主页胜 + 负求和，无契约 → **C**                                                              | 主页 `provider-info.json` `result.followers`，无契约 → **C**；榜上没有该键 | 主页 `income-detail.json` 有 `{p}SortinoRatioE4` → `extras.sortino`，无契约 → **C** |
| bingx_futures（`bingx`）      | 榜 `rankStat.maxDrawDown{tf}d` → 通    | 榜 `rankStat.sharpe{tf}d` → 通        | 榜 `rankStat.totalPositionCount` → `headlineTotalPositions` 通                               | 榜 `rankStat.strFollowerNum` → 通                                          | 只有榜单，字段最全                                                                  |
| bitmart_futures（`bitmart`）  | 榜 `data.list[].mdd` → 通              | 夹具没有 → **A**                      | 夹具里没有笔数（只有 `extras.trades_per_day`）→ **A**                                        | 榜 `data.list[].copiers` → 通                                              |                                                                                     |
| coinex_futures（`coinex`）    | 榜 `data.data[].mdd` → 通              | 夹具没有 → **A**                      | 榜 `data.data[].trade_count` 未取（**B**，是否周期值 **U**）；主页有                         | 榜 `data.data[].cur_follower_num` 未取 → **B**                             | 上游跟单页已下线（`UNREACHABLE_FIELDS_LEDGER.md`）                                  |
| kucoin_futures（`kucoin`）    | 夹具没有 → **A**                       | 夹具没有 → **A**                      | 夹具没有笔数 → **A**                                                                         | 榜 `data.items[].currentCopyUserCount` → 通                                | 胜率也没有（`expected-metrics.ts`）                                                 |
| lbank_futures（`lbank`）      | 榜 `data.records[].drawDown` → 通      | 夹具没有 → **A**                      | 榜 `data.records[].tradeCount` 未取；主页 `stat-1m.json` `tradeCount` 周期值，无契约 → **C** | 榜 `followerCountNow` 未取 → **B**；主页无契约                             | 榜上 `tradeCount` 与主页周期值不同（2851 对 263），是终身数                         |
| hyperliquid（纯链上）         | 自算（`risk_derivation`）              | 自算                                  | 由成交回放得出                                                                               | 不是跟单产品 → **A**                                                       | 全部来自主页，无契约 → 是否公开 **U**                                               |
| gtrade（纯链上）              | 留空（没有本金口径）；榜上没有 → **A** | 样本不足时留空；榜上没有 → **A**      | 榜 `count`、`count_win`、`count_loss` 未提升 → **B**；主页有                                 | **A**                                                                      | `roi` 按设计为空                                                                    |
| okx_web3_solana（`okx-web3`） | 夹具没有 → **A**                       | **A**                                 | 榜 `rankingInfos[].tx` 是链上交易笔数 → **U**（同 binance_web3）                             | **A**                                                                      |                                                                                     |
| bitfinex                      | **A**                                  | **A**                                 | **A**                                                                                        | **A**                                                                      | 榜上只有盈亏和成交量                                                                |
| bitget*bots*\*                | 榜 `thirtyMaxDrawdown`（30 天口径）    | **A**                                 | **A**                                                                                        | 主页 `copierCount`                                                         | 按设计不进公开榜（`publication_score_rows_json` 排除）                              |

## 3. 已修复的缺口（本 issue 的后续 PR）

按上榜人数排序，三个都是同一类：榜单行里就有当前跟单人数，解析器没有提升为 `headlineCopierCount`，所以没有榜单证据，公开为空。

| 来源                        | 影响人数（90D 前 2000） | 字段                                           | 修法                                 |
| --------------------------- | ----------------------- | ---------------------------------------------- | ------------------------------------ |
| binance_futures（及 spot）  | 720 + 6                 | `data.list[].currentCopyCount`                 | 榜单解析器输出 `headlineCopierCount` |
| gateio（及 gate_cfd）       | 309                     | `data.list[].curr_follow_num` / `data.lists[]` | 同上                                 |
| bitget_cfd / bitget_futures | 152 + 122               | `data.rows[].followCount`                      | 同上（只对 UTA 榜的 `data.rows`）    |

这类修复不需要改主页契约，也不需要迁移。已知的边界：主页采集写入的 `copier_count` 与榜单值不同时，数据库触发器会撤掉这一行的榜单证据，
直到下一次榜单写入重新给出（两次读取之间跟单人数变化的交易员会短暂为空）。要彻底消除，需要把 `copier_count` 加进主页契约（新版本 + 登记迁移）。

## 4. 仍未修的缺口和未知项（2026-12-15 更新）

下表是 12-04 列出的 13 项的现状。「影响」一列仍是 12-04 在 90D 前 2000 名里量到的人数，没有重量。本节之外的 0.2 节、小结、各来源表和第 3 节仍是 12-04 的写法，没有逐处改；与本节冲突时以本节为准。

### 已解决（5 项）

| 原序 | 缺口                                        | 现状                                                                                                                                                                                  |
| ---- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2    | `sortino_ratio` 不在 `/api/rankings` 响应里 | 已输出（#982）。blofin 的索提诺仍需契约加 `sortino`，未做                                                                                                                             |
| 3    | gateio 交易笔数                             | 契约 `gate_futures-profile-capture@1` 已登记（迁移 `20261204200352`，#999；#708 会话 12-05 应用，应用日期不在仓库里）；覆盖做过主页采集的交易员，榜上 `trade_num` 的口径仍是未知项 U1 |
| 5    | bitunix 跟单人数                            | 榜单提升已合并（#971），随 12-05 的 ingest 部署上线                                                                                                                                   |
| 9    | htx 跟单人数                                | 榜单提升已合并（#975），随 12-05 的 ingest 部署上线                                                                                                                                   |
| 12   | mexc 跟单人数                               | 榜单提升已合并（#979）；派生的 30D / 90D 由跨周期带出补齐（#1065、#1083）。#1065 应用后 12-13 08:26Z 读公开接口：三个周期 500 / 500、300 / 300、300 / 300（记录在 #1057）             |

### 仍未修（8 项）

| 原序 | 缺口                                                 | 影响（12-04，90D 前 2000） | 分类 | 需要什么                                                                                                                                                                                                                                                                                                                                                         |
| ---- | ---------------------------------------------------- | -------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | 交易风格对全部来源为空                               | 2000                       | C    | 5 个交易所提供风格标签（bitget、gate、xt 的 `style_labels`，htx、mexc 的 `style_tags`），已解析存在 `trader_stats.extras`，没有进入发布。各所标签词表不同，公开列 `trading_style` 是另一套固定枚举，需要先定是原样展示交易所标签还是做映射；仓库里按持仓时长和笔数猜标签的函数没有被调用，也不应当用来冒充交易所标签。界面只在有值时显示这一列，所以目前没有空洞 |
| 4    | bitget_futures 交易笔数                              | 122                        | C    | type 1 账户：契约 `bitget_futures-profile-capture@1`，登记迁移 `20261216123944`（#1408，`cycleData.data.statisticsDTO.totalTrades`）。type 2（UTA 组合，前 500 名的 88%）：契约 `bitget_futures_uta-profile-capture@1`，登记迁移 `20261217162346`（#1584，`uta/performance` 的 `data.totalTrades`，12 个组合三个周期的页内样本）。两份迁移都待应用               |
| 6    | bitunix / htx 交易笔数                               | 80 + 23                    | C    | 只有胜、负两个数，需先定求和值是否算交易所字段（bybit 的同类值已判定不算）                                                                                                                                                                                                                                                                                       |
| 7    | binance_web3 交易笔数                                | 52                         | U    | 未知项 U2                                                                                                                                                                                                                                                                                                                                                        |
| 8    | gmx 交易笔数                                         | 41                         | B    | 榜单提升 `wins + losses`（或 `closedCount`，两者关系待核对）为 `headlineTotalPositions`                                                                                                                                                                                                                                                                          |
| 10   | phemex / xt 交易笔数                                 | 9 + 7                      | C    | xt：契约 `xt_futures-profile-capture@1` 已写好、登记迁移 `20261216131438` 待应用（#1421），认证 `leader-stats` 的 `result.totalTransactions`；phemex：契约 `phemex_futures-profile-capture@1` 已写好、登记迁移 `20261216145654` 待应用（#1448），认证 `v3/user` 的 `data.tradeData.tradeCount{30\|90}d`                                                          |
| 11   | btcc 回撤 / 笔数 / 跟单人数（派生周期）              | 1                          | C/B  | 契约加 `mdd`、`total_positions`。btcc 自 12-14 起被交易所的人机验证挡住（#1145），此项暂时无从推进                                                                                                                                                                                                                                                               |
| 13   | bybit_mt5 / lbank / coinex / gtrade 的榜单未提升字段 | 12-04 为 0                 | B/C  | 见 2.16                                                                                                                                                                                                                                                                                                                                                          |

### 12-04 之后新发现、不属于「字段缺口」但影响同一批数字的问题

- 派生榜和资料佐证的指标，公开行显示的是整榜时间，逐行真实数据时间没有落库，最多可旧 48 小时（#1199）。
- XT 榜单内嵌曲线曾被当作盈亏入库：解析器已改（#1126），旧行清理迁移待应用（#1150）。
- 准确性抽查按新口径未达标，8 个来源无法用普通请求核对（`docs/ACCURACY_SPOT_CHECK.md`、#989）。

未知项（需要一次线上抓取或数据库取证，本次没有做）：

- **U1** gate 合约榜 `data.list[].trade_num` 是周期笔数还是终身笔数：需要同一交易员在 7D / 30D / 90D 三张榜上的值对比。
- **U2** binance_web3 `totalTxCnt` 与 okx_web3 `tx`（链上交易笔数）能否作为 `trades_count` 展示：口径决定，不是抓取问题。
- **U3** okx_futures 跟单人数 38% 为空的原因：推测是派生周期不写榜单证据，需要查 `trader_stats.evidence_metrics`。
- **U4** binance 合约榜 `data.list[].sharpRatio` 的口径：`leaderboard-p1.json` 20 行里 19 行为 `null`，`board-pnl-currency-probe-20261201.json` 两行有值；
  主页已证实是终身值，榜上是否相同未核对。
- **U5** hyperliquid 自算的夏普 / 回撤 / 笔数是否进入公开榜（没有主页契约，按规则不会）：今天的 90D 前 2000 名里没有 hyperliquid 行，无法从接口确认。
- **U6** 公开名 `bitunix` / `phemex` / `xt` / `btcc` 与 arena 来源 slug 的对应存在数据库 `arena.sources.meta` 里，本次按推定记录。
- **U7** coinex 榜 `data.data[].trade_count` 的口径（上游跟单页已下线，无法再抓）。
