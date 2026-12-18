# Arena 上线审计 阶段 3：查原因

作者：Claude Code（受 Adeline Wen 委托）。测量时间：2026-12-18 00:25–00:35 UTC。issue #1590。

## 怎么读这份报告

- 全程只读。没有改代码、数据库、环境变量，没有部署，没有合并。新脚本是 `scripts/audit/70`–`79` 和 `91`，输出在 `scripts/audit/out/`。
- 报告里的表都由 `scripts/audit/91-build-diagnosis.mjs` 从脚本输出生成，没有手抄。重跑方法见 `scripts/audit/README.md`。
- 榜单是活的。本轮数字取自 12-18 00:25 UTC 前后，和阶段 2（12-17 08:10 UTC）差 16 小时，所以行数略有不同（例如 90D 双零行上一轮 5,533，本轮 5,532）。
- "原始返回"指 `arena.leaderboard_entries.raw`：适配器把交易所榜单接口返回的每人一条 JSON 原样存在这一列。本轮没有另外去请求交易所。
- "榜内名次"是该行所在榜单内的名次。90D 有两个榜：USDT/USD 榜 14,794 人，USDx 榜（bybit_mt5、gate_cfd）1,514 人。
- 代码行号按 `origin/main`（`5bac4d372`）写。评分 worker 实际运行的是 `60495173f`，本报告引用的评分文件在这两个版本之间没有差异（`git diff --stat 60495173f9c2..origin/main` 对这些文件输出为空）。

## 先说三件和上一轮不一样的事

1. **线上网站已经是 main 了。** `https://www.arenafi.org/api/health` 在 12-18 00:28 UTC 返回 commit `5bac4d372`，等于 `origin/main`。上一轮写的"落后 32 个提交"已不成立。第 5 节仍然列出这段提交，但"现在部署 main 有没有风险"变成了"已经部署，有没有留下问题"。
2. **双零行不是抓取或解析问题，也不是漏网的坏数据。** 它们是"窗口内没有交易的账号"，代码里有专门的名字 `idle_window`（空窗行），固定给 0.01 分，排在榜尾，列表接口和首页默认不显示。上一轮我是直接查公开视图数出来的 34%，没有注意到列表默认隐藏它们。见第 1 节。
3. **评分缺回撤不是"按平均值补"，而是按 0 分算。** 没有回撤的人，回撤这一项（权重 0.2）得 0 分，比全榜回撤最差的人还低。见第 4 节。

---

## 1. ROI 和 PnL 同时为 0 的行

### 结论

六个来源全部是"窗口内没有交易"，不是抓取或解析问题。90D 榜上 5,532 行双零行，每一行的榜单值都和抓取值一致，原始返回里的 ROI 字段和 PnL 字段本身就是 0，日收益序列也全是 0。这些行在代码里叫空窗行：固定 0.01 分，全部排在各自榜单的尾部，USDT 榜前 5,000 名里一行都没有。

有一处需要单独说明：htx_futures 的 253 行双零行，原始返回里的回撤、胜率、资产规模并不是 0。这些字段是全期口径，不是 90 天口径；这 253 人的最后交易时间没有一个落在最近 90 天内。所以结论相同，但这些行在页面上会显示"90 天 ROI 0%，回撤 1.22%，胜率 50%"这样的组合，回撤和胜率其实不是这个窗口的。

### 问题一：原始就是 0，还是解析成了 0

原始就是 0。每个来源抽 5 人（固定种子 `arena-diagnosis-v1`），原始返回里对应字段如下。

**bitget_spot**（登记名 bitget_spot；抓取 snapshot 44515，2026-12-17T19:25:31.772Z）

| 交易员               | 原始 ROI 字段    | 原始 PnL 字段     | 原始返回里的其他字段                                           | 榜单 ROI% | 榜单 PnL | 榜内名次 | Arena Score | 主页笔数 |
| -------------------- | ---------------- | ----------------- | -------------------------------------------------------------- | --------- | -------- | -------- | ----------- | -------- |
| bcb6497087b63f57a39d | profit_rate=0.00 | total_profit=0.00 | aum=0.00 total_follow_profit=0.00 followCount=0 topSymbols=0个 | 0.0000    | 0.00     | 11699    | 0.01        | 0        |
| bbbc4f758cb73f52a090 | profit_rate=0.00 | total_profit=0.00 | aum=0.00 total_follow_profit=0.00 followCount=0 topSymbols=0个 | 0.0000    | 0.00     | 11621    | 0.01        | 0        |
| bdbd467687b23855a390 | profit_rate=0.00 | total_profit=0.00 | aum=0.00 total_follow_profit=0.00 followCount=0 topSymbols=0个 | 0.0000    | 0.00     | 11852    | 0.01        | 0        |
| bbb64b7e8db33056a090 | profit_rate=0.00 | total_profit=0.00 | aum=0.00 total_follow_profit=0.00 followCount=0 topSymbols=0个 | 0.0000    | 0.00     | 11592    | 0.01        | 0        |
| b0bc4c748bba3b5fac92 | profit_rate=0.00 | total_profit=0.00 | aum=0.00 total_follow_profit=0.00 followCount=0 topSymbols=0个 | 0.0000    | 0.00     | 11260    | 0.01        | 0        |

**htx_spot**（登记名 htx_spot；抓取 snapshot 44583，2026-12-17T23:55:02.607Z）

| 交易员    | 原始 ROI 字段       | 原始 PnL 字段 | 原始返回里的其他字段                                                                | 榜单 ROI% | 榜单 PnL | 榜内名次 | Arena Score | 主页笔数 |
| --------- | ------------------- | ------------- | ----------------------------------------------------------------------------------- | --------- | -------- | -------- | ----------- | -------- |
| 449461133 | profitRate90=0.0000 | profit90=0.00 | aum=0.00 mdd=0.00 winRate=0.0000 copyUserNum=0 copyProfit=0.00 profitList非0点=0/30 | 0.0000    | 0.00     | 10730    | 0.01        | 0        |
| 443767250 | profitRate90=0.0000 | profit90=0.00 | aum=0.00 mdd=0.00 winRate=0.0000 copyUserNum=0 copyProfit=0.00 profitList非0点=0/30 | 0.0000    | 0.00     | 10488    | 0.01        | 0        |
| 476383708 | profitRate90=0.0000 | profit90=0.00 | aum=0.00 mdd=0.00 winRate=0.0000 copyUserNum=0 copyProfit=0.00 profitList非0点=0/30 | 0.0000    | 0.00     | 10394    | 0.01        | 0        |
| 418409888 | profitRate90=0.0000 | profit90=0.00 | aum=0.00 mdd=0.00 winRate=0.0000 copyUserNum=0 copyProfit=0.00 profitList非0点=0/30 | 0.0000    | 0.00     | 10781    | 0.01        | 0        |
| 124103593 | profitRate90=0.0000 | profit90=0.00 | aum=0.00 mdd=0.00 winRate=0.0000 copyUserNum=0 copyProfit=0.00 profitList非0点=0/30 | 0.0000    | 0.00     | 14246    | 0.01        | 0        |

**xt**（登记名 xt_futures；抓取 snapshot 44581，2026-12-17T23:54:17.379Z）

| 交易员              | 原始 ROI 字段 | 原始 PnL 字段 | 原始返回里的其他字段                                                                         | 榜单 ROI% | 榜单 PnL | 榜内名次 | Arena Score | 主页笔数 |
| ------------------- | ------------- | ------------- | -------------------------------------------------------------------------------------------- | --------- | -------- | -------- | ----------- | -------- |
| 4612475496035396646 | incomeRate=0  | income=0      | winRate=0 maxRetraction=null tradeDays=692 followerCount=0 followerProfit=0 chart非0点=0/91  | 0.0000    | 0.00     | 13703    | 0.01        | 0        |
| 4612356927899447110 | incomeRate=0  | income=0      | winRate=0 maxRetraction=null tradeDays=1342 followerCount=1 followerProfit=0 chart非0点=0/91 | 0.0000    | 0.00     | 13229    | 0.01        | 0        |
| 4612415074269832070 | incomeRate=0  | income=0      | winRate=0 maxRetraction=null tradeDays=819 followerCount=0 followerProfit=0 chart非0点=0/91  | 0.0000    | 0.00     | 13318    | 0.01        | 0        |
| 4612357929077719174 | incomeRate=0  | income=0      | winRate=0 maxRetraction=null tradeDays=1340 followerCount=1 followerProfit=0 chart非0点=0/91 | 0.0000    | 0.00     | 13239    | 0.01        | 0        |
| 4612479344701487590 | incomeRate=0  | income=0      | winRate=0 maxRetraction=null tradeDays=690 followerCount=0 followerProfit=0 chart非0点=0/91  | 0.0000    | 0.00     | 13723    | 0.01        | 0        |

**toobit_futures**（登记名 toobit_futures；抓取 snapshot 44582，2026-12-17T23:54:26.987Z）

| 交易员    | 原始 ROI 字段          | 原始 PnL 字段 | 原始返回里的其他字段                                                                                                             | 榜单 ROI% | 榜单 PnL | 榜内名次 | Arena Score | 主页笔数 |
| --------- | ---------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------- | -------- | -------- | ----------- | -------- |
| 403000941 | leaderAvgProfitRatio=0 | pnl=0         | leaderOrderCount=0 leaderProfitOrderRatio=0 currentFollowerCount=0 followTotalProfit=0 totalLeadAmount=0 日序列非0点=0/90        | 0.0000    | 0.00     | 10906    | 0.01        | —        |
| 825423744 | leaderAvgProfitRatio=0 | pnl=0         | leaderOrderCount=0 leaderProfitOrderRatio=0 currentFollowerCount=0 followTotalProfit=0 totalLeadAmount=0 日序列非0点=0/90        | 0.0000    | 0.00     | 14677    | 0.01        | —        |
| 407112145 | leaderAvgProfitRatio=0 | pnl=0         | leaderOrderCount=0 leaderProfitOrderRatio=0 currentFollowerCount=0 followTotalProfit=0 totalLeadAmount=0 日序列非0点=0/90        | 0.0000    | 0.00     | 10247    | 0.01        | —        |
| 687939045 | leaderAvgProfitRatio=0 | pnl=0         | leaderOrderCount=0 leaderProfitOrderRatio=0 currentFollowerCount=0 followTotalProfit=0 totalLeadAmount=0 日序列非0点=0/90        | 0.0000    | 0.00     | 10315    | 0.01        | —        |
| 872750991 | leaderAvgProfitRatio=0 | pnl=0         | leaderOrderCount=0 leaderProfitOrderRatio=0 currentFollowerCount=76 followTotalProfit=0 totalLeadAmount=1638.89 日序列非0点=0/90 | 0.0000    | 0.00     | 14688    | 0.01        | —        |

**bitunix**（登记名 bitunix_futures；抓取 snapshot 44611，2026-12-18T00:08:23.003Z）

| 交易员    | 原始 ROI 字段 | 原始 PnL 字段 | 原始返回里的其他字段                                                          | 榜单 ROI% | 榜单 PnL | 榜内名次 | Arena Score | 主页笔数 |
| --------- | ------------- | ------------- | ----------------------------------------------------------------------------- | --------- | -------- | -------- | ----------- | -------- |
| 442631121 | roi=0.000000  | pl=0.000000   | winCount=0 winRate=null mdd=0.0000 aum=18.21 currentFollow=1 日序列非0点=0/90 | 0.0000    | 0.00     | 14133    | 0.01        | 0        |
| 793551935 | roi=0.000000  | pl=0.000000   | winCount=0 winRate=null mdd=0.0000 aum=1.00 currentFollow=0 日序列非0点=0/90  | 0.0000    | 0.00     | 12516    | 0.01        | 1        |
| 899565184 | roi=0.000000  | pl=0.000000   | winCount=0 winRate=null mdd=0.0000 aum=1.00 currentFollow=0 日序列非0点=0/90  | 0.0000    | 0.00     | 12584    | 0.01        | 0        |
| 156368144 | roi=0.000000  | pl=0.000000   | winCount=0 winRate=null mdd=0.0000 aum=1.00 currentFollow=0 日序列非0点=0/90  | 0.0000    | 0.00     | 12130    | 0.01        | 0        |
| 339571194 | roi=0.000000  | pl=0.000000   | winCount=0 winRate=null mdd=0.0000 aum=0.00 currentFollow=0 日序列非0点=0/90  | 0.0000    | 0.00     | 12241    | 0.01        | 0        |

**bybit_mt5**（登记名 bybit_mt5；抓取 snapshot 44550，2026-12-17T21:27:15.078Z）

| 交易员                   | 原始 ROI 字段 | 原始 PnL 字段 | 原始返回里的其他字段                                               | 榜单 ROI% | 榜单 PnL | 榜内名次 | Arena Score | 主页笔数 |
| ------------------------ | ------------- | ------------- | ------------------------------------------------------------------ | --------- | -------- | -------- | ----------- | -------- |
| Hfo7QgmB7uZejlLThM+NRg== | roeE4=0       | masterPnlE8=0 | tradingDays=0 aumE8=0 maxDrawDownE4=0 winRateE4=0 followersPnlE8=0 | 0.0000    | 0.00     | 1361     | 0.01        | 0        |
| E8IPmyDWGJaYcsa9yDVl2w== | roeE4=0       | masterPnlE8=0 | tradingDays=0 aumE8=0 maxDrawDownE4=0 winRateE4=0 followersPnlE8=0 | 0.0000    | 0.00     | 1293     | 0.01        | 0        |
| ZjHeFj+6acFVP+g4Qxb+Yg== | roeE4=0       | masterPnlE8=0 | tradingDays=0 aumE8=0 maxDrawDownE4=0 winRateE4=0 followersPnlE8=0 | 0.0000    | 0.00     | 1182     | 0.01        | 0        |
| SasfYAlj/IJ41TOiDbbObQ== | roeE4=0       | masterPnlE8=0 | tradingDays=0 aumE8=0 maxDrawDownE4=0 winRateE4=0 followersPnlE8=0 | 0.0000    | 0.00     | 1460     | 0.01        | 0        |
| rz3JdxJWvkgzRgeJKnlY/w== | roeE4=0       | masterPnlE8=0 | tradingDays=0 aumE8=0 maxDrawDownE4=0 winRateE4=0 followersPnlE8=0 | 0.0000    | 0.00     | 1290     | 0.01        | 0        |

全量核对（不只是抽样）：六个来源加 htx_futures 的全部双零行，原始 ROI 字段和 PnL 字段没有一行非 0，也没有一行为空。

| 来源            | 双零行 | 原始 ROI 字段=0 | 原始 PnL 字段=0 | 原始 ROI 为空 | 原始 PnL 为空 | 活动指标                                                                                                             |
| --------------- | ------ | --------------- | --------------- | ------------- | ------------- | -------------------------------------------------------------------------------------------------------------------- |
| bitget_spot     | 983    | 983             | 983             | 0             | 0             | aum>0: 10；followCount>0: 54；total_follow_profit≠0: 0                                                               |
| htx_spot        | 974    | 974             | 974             | 0             | 0             | aum>0: 9；copyUserNum>0: 6；copyProfit≠0: 1；mdd>0: 11                                                               |
| htx_futures     | 253    | 253             | 253             | 0             | 0             | aum>0: 253；copyUserNum>0: 178；copyProfit≠0: 179；mdd>0: 229                                                        |
| xt_futures      | 958    | 958             | 958             | 0             | 0             | followerCount>0: 389；followerMargin>0: 791；followerProfit≠0: 0；maxRetraction>0: 0；chart有非0点: 0                |
| toobit_futures  | 830    | 830             | 830             | 0             | 0             | leaderOrderCount>0: 0；currentFollowerCount>0: 134；totalLeadAmount>0: 157；followTotalProfit≠0: 2；日序列有非0点: 0 |
| bitunix_futures | 704    | 704             | 704             | 0             | 0             | winCount>0: 0；aum>0: 548；currentFollow>0: 77；mdd>0: 0；日序列有非0点: 0                                           |
| bybit_mt5       | 322    | 322             | 322             | 0             | 0             | tradingDays>0: 0；aumE8>0: 0；maxDrawDownE4>0: 0；followersPnlE8≠0: 0                                                |

字段到入库值的换算（都只做单位换算）：

| 来源                   | ROI 取自                                | PnL 取自                                 | 换算               | 代码                                             |
| ---------------------- | --------------------------------------- | ---------------------------------------- | ------------------ | ------------------------------------------------ |
| bitget_spot            | `itemVoList[profit_rate].comparedValue` | `itemVoList[total_profit].comparedValue` | 不换算             | `lib/ingest/adapters/bitget/parsers.ts:201,207`  |
| htx_spot / htx_futures | `profitRate90`                          | `profit90`                               | ROI ×100           | `lib/ingest/adapters/htx/parsers.ts:92-93`       |
| xt                     | `incomeRate`                            | `income`                                 | ROI ×100           | `lib/ingest/adapters/xt/parsers.ts:131-132`      |
| toobit_futures         | `leaderAvgProfitRatio`                  | `pnl`                                    | ROI ×100           | `lib/ingest/adapters/toobit/parsers.ts:134-135`  |
| bitunix                | `roi`                                   | `pl`                                     | ROI ×100           | `lib/ingest/adapters/bitunix/parsers.ts:119-120` |
| bybit_mt5              | `roeE4`                                 | `masterPnlE8`                            | ROI ÷100，PnL ÷1e8 | `lib/ingest/adapters/bybit-mt5/parsers.ts:88-89` |

### 问题二：有没有能说明"窗口内有没有交易"的字段

有，而且都指向"没有交易"。见上面全量表的"活动指标"一列：

- toobit_futures：830 行里 `leaderOrderCount>0`（窗口内带单笔数）为 0 行，日收益序列有非 0 点的为 0 行。
- bitunix：704 行里 `winCount>0` 为 0 行，日序列有非 0 点的为 0 行。
- xt：958 行里 90 天收益曲线有非 0 点的为 0 行，`maxRetraction>0` 为 0 行。
- bybit_mt5：322 行里 `tradingDays>0` 为 0 行。
- bitget_spot：榜单行里没有笔数字段。983 行里跟单者收益非 0 的为 0 行。能直接证明"没有交易"的字段在这个来源的榜单行里没有，这一条是**间接证据**。
- htx_spot：974 行里有 11 行回撤大于 0、1 行跟单收益非 0，其余全 0。
- htx_futures：见结论里的说明。`arena.trader_stats.extras.last_trade_time` 落在最近 90 天内的为 0 行（查询在 `scripts/audit/out/` 未单独存档，SQL 见本节末尾）。

这些账号有不少仍然有人跟单或有资金挂着（xt 791 行 `followerMargin>0`，bitunix 548 行 `aum>0`），所以它们是"还开着带单、但这 90 天没有成交"的账号，不是已注销的空壳。

### 问题三：排在什么位置，分数多少

全部 0.01 分，全部在榜尾。

| source         | 行数 | 双零行 | 双零最高名次 | 双零名次中位 | 双零最低名次 | 该来源最低名次 | 双零最低分 | 双零最高分 | 双零且标记空窗 | 标记空窗总数 | 双零但有笔数 |
| -------------- | ---- | ------ | ------------ | ------------ | ------------ | -------------- | ---------- | ---------- | -------------- | ------------ | ------------ |
| bitget_spot    | 999  | 983    | 11022        | 11642        | 14546        | 14546          | 0.01       | 0.01       | 983            | 983          | 0            |
| htx_spot       | 1000 | 974    | 9702         | 10487        | 14789        | 14789          | 0.01       | 0.01       | 974            | 974          | 0            |
| xt             | 998  | 958    | 10215        | 13537        | 14794        | 14794          | 0.01       | 0.01       | 958            | 958          | 1            |
| toobit_futures | 998  | 830    | 10127        | 12943        | 14791        | 14791          | 0.01       | 0.01       | 830            | 830          | 0            |
| bitunix        | 1000 | 704    | 10293        | 12452        | 14783        | 14783          | 0.01       | 0.01       | 704            | 704          | 0            |
| bybit_mt5      | 1000 | 322    | 1165         | 1325         | 1512         | 1512           | 0.01       | 0.01       | 322            | 322          | 0            |
| htx_futures    | 540  | 253    | 9613         | 10098        | 14780        | 14780          | 0.01       | 0.01       | 253            | 253          | 0            |
| binance_spot   | 1000 | 157    | 11027        | 11105        | 14788        | 14788          | 0.01       | 0.01       | 157            | 157          | 0            |
| blofin_spot    | 156  | 132    | 11018        | 12720        | 12786        | 12786          | 0.01       | 0.01       | 132            | 132          | 0            |
| blofin         | 321  | 108    | 9616         | 14038        | 14384        | 14384          | 0.01       | 0.01       | 108            | 108          | 0            |
| okx_spot       | 117  | 50     | 11019        | 12891        | 14790        | 14790          | 0.01       | 0.01       | 50             | 50           | 0            |
| gate_cfd       | 514  | 28     | 1374         | 1387         | 1514         | 1514           | 0.01       | 0.01       | 28             | 28           | 0            |
| okx_futures    | 159  | 25     | 11025        | 12868        | 14717        | 14717          | 0.01       | 0.01       | 25             | 25           | 0            |
| bybit          | 1000 | 5      | 10799        | 14403        | 14556        | 14556          | 0.01       | 0.01       | 5              | 5            | 0            |
| gmx            | 1000 | 3      | 14549        | 14550        | 14551        | 14551          | 0.01       | 0.01       | 3              | 3            | 0            |

| 全榜行数 | 全榜最低名次 | 前100里双零 | 前1000里双零 | 前5000里双零 |
| -------- | ------------ | ----------- | ------------ | ------------ |
| 16308    | 14794        | 0           | 0            | 350          |

说明：

- "前 5000 里双零 350"这 350 行全部在 USDx 榜（bybit_mt5 322 行加 gate_cfd 28 行）。USDx 榜一共只有 1,514 人，这些行在它的榜尾（名次 1,165 以后）。USDT 榜的双零行最高名次是 9,613。
- 判定条件：`lib/rankings/publication/score-traders.ts:235-237`，ROI 四舍五入到万分位为 0 且 PnL 四舍五入到分为 0。
- 给分：`score-traders.ts:603-613`，固定 `MIN_RANKED_ARENA_SCORE`（0.01）；有业绩的行最低 0.02，所以空窗行一定连续排在最后。
- 展示：公开视图不过滤，只多一列 `idle_window`。列表接口 `/api/traders` 默认排除，带 `?idle=1` 才列出（`lib/rankings/public-cohort.ts:57-71`，`app/api/traders/route.ts:612-617`）。首页首屏不含空窗行（`lib/getInitialTraders.ts:274-278`），榜尾显示"另有 N 个无交易账户"的展开入口（`app/components/home/IdleWindowTail.tsx:55-60`）。交易员详情页对空窗行不显示名次和分数，显示"本周期无交易"。
- 这是按 owner 2026-11-22 的"全上榜"决定做的（`lib/rankings/publication-policy.ts:52-56`，`docs/RANK_PUBLICATION_PROTOCOL.md:116-131`）。

### 按来源的结论

| 来源           | 结论           | 依据                                                             |
| -------------- | -------------- | ---------------------------------------------------------------- |
| bitget_spot    | 窗口内没有交易 | 原始字段全 0；没有笔数字段，属间接证据                           |
| htx_spot       | 窗口内没有交易 | 原始字段全 0，30 点收益序列全 0                                  |
| xt             | 窗口内没有交易 | 原始字段全 0，91 点收益曲线全 0                                  |
| toobit_futures | 窗口内没有交易 | 带单笔数为 0，日序列全 0                                         |
| bitunix        | 窗口内没有交易 | 盈利笔数为 0，日序列全 0                                         |
| bybit_mt5      | 窗口内没有交易 | 交易天数为 0                                                     |
| htx_futures    | 窗口内没有交易 | 最后交易时间都在 90 天以前；但回撤、胜率是全期口径，和窗口对不上 |

### 记录但不修的问题

1. **规模。** 90D 公开视图 16,308 行里 5,532 行是空窗行。各来源只发布交易所榜单前 1,000 名（`lib/rankings/publication/publication-limits.ts:28`），而 bitget_spot、htx_spot、xt 的前 1,000 名里 95% 以上是空窗行，等于这三个来源在 Arena 上各自只有十几到几十个有业绩的人。
2. **对外数字。** 凡是直接数公开视图行数的地方都会把空窗行算进去。首页人数已经排除（迁移 `20261124225312_hero_stats_exclude_idle_window.sql`），其他地方没有逐一核对，未验证。
3. **htx_futures 的回撤和胜率是全期口径**，却和 90 天的 ROI、PnL 放在同一行展示。非空窗的 htx_futures 行同样如此。

htx_futures 最后交易时间的查询：

```sql
SELECT count(*) n,
       count(*) FILTER (WHERE (st.extras->>'last_trade_time')::timestamptz > now() - interval '90 days') traded_in_90d
  FROM public.public_ranked_leaderboard p
  JOIN arena.traders t ON t.source_id = 13 AND t.exchange_trader_id = p.source_trader_id
  LEFT JOIN arena.trader_stats st ON st.trader_id = t.id AND st.timeframe = 90
 WHERE p.season_id = '90D' AND p.source = 'htx_futures' AND p.roi = 0 AND p.pnl = 0;
-- 输出：n = 253，traded_in_90d = 0
```

---

## 2. ROI 低于 -100% 的行

### 结论

交易所接口自己返回的就是低于 -100% 的值，我们没有换算错。phemex 返回小数 `pnlRate90d = -1.5818`，htx 返回小数 `profitRate90 = -1.7026`，我们只乘了 100。本轮 90D 共 175 行（phemex 93、htx_futures 74、blofin 7、bybit 1），每一行的榜单值都等于抓取值。

两点没有查清：一是交易所**网页上**显示的是不是同一个数（本轮只看了接口返回，没有打开网页）；二是这两个来源的 ROI 分母是什么。仓库里没有任何地方登记，`roi_basis` 这一列对它们是空的。

另外，整条链路没有对 ROI 低于 -100% 做任何拦截或标记，所以这些值原样上榜。

### 抽样

**phemex**（登记名 phemex_futures；抓取 snapshot 44574，2026-12-17T23:14:28.271Z）

| 交易员  | 原始 ROI 字段       | 原始 PnL 字段      | 原始返回里的其他字段                                                                                               | 榜单 ROI%  | 榜单 PnL  | 榜内名次 | Arena Score | 主页笔数 |
| ------- | ------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------ | ---------- | --------- | -------- | ----------- | -------- |
| 2751761 | pnlRate90d=-1.5818  | pnl90d=-175.7064   | mdd90d=1 pnlRate30d=-0.0466 pnl30d=8.0638 totalPnlRate=-2.8814 totalPnl=-846.3019 totalBalance=100.03              | -158.1800  | -175.71   | 9506     | 2.38        | 29       |
| 1867565 | pnlRate90d=-2.5292  | pnl90d=44.5162     | mdd90d=1 pnlRate30d=-2.0565 pnl30d=-536.1883 totalPnlRate=-1.8608 totalPnl=-640.1665 totalBalance=381.93           | -252.9200  | 44.52     | 9446     | 3.32        | 67       |
| 4509504 | pnlRate90d=-4.4827  | pnl90d=-18527.335  | mdd90d=1 pnlRate30d=-2.2154 pnl30d=-5905.5787 totalPnlRate=-23.2641 totalPnl=-37241.2767 totalBalance=0.00         | -448.2700  | -18527.33 | 9224     | 5.35        | 56       |
| 2567725 | pnlRate90d=-10.0945 | pnl90d=-1018.0218  | mdd90d=1 pnlRate30d=-2.99 pnl30d=-303.2015 totalPnlRate=-54.8903 totalPnl=-6208.9077 totalBalance=108.94           | -1009.4500 | -1018.02  | 9559     | 1.38        | 485      |
| 5044528 | pnlRate90d=-1.5067  | pnl90d=-73163.4642 | mdd90d=0.8462 pnlRate30d=-0.2264 pnl30d=-4084.943 totalPnlRate=-3.9046 totalPnl=-400778.5214 totalBalance=15480.71 | -150.6700  | -73163.46 | 9385     | 4.02        | 27       |

**htx_futures**（登记名 htx_futures；抓取 snapshot 44565，2026-12-17T23:12:32.007Z）

| 交易员    | 原始 ROI 字段         | 原始 PnL 字段      | 原始返回里的其他字段                                                                            | 榜单 ROI%  | 榜单 PnL  | 榜内名次 | Arena Score | 主页笔数 |
| --------- | --------------------- | ------------------ | ----------------------------------------------------------------------------------------------- | ---------- | --------- | -------- | ----------- | -------- |
| 508280839 | profitRate90=-1.7026  | profit90=-2302.29  | aum=1160.02 mdd=1.1637 winRate=0.9223 copyUserNum=692 copyProfit=29755.54 profitList非0点=30/30 | -170.2600  | -2302.29  | 8812     | 8.59        | 655      |
| 451313754 | profitRate90=-4.1983  | profit90=-15236.33 | aum=1923.49 mdd=3.7432 winRate=0.8838 copyUserNum=15 copyProfit=72267.32 profitList非0点=30/30  | -419.8300  | -15236.33 | 8907     | 7.93        | 3393     |
| 530334750 | profitRate90=-12.4401 | profit90=-3935.50  | aum=1022.49 mdd=1.3338 winRate=0.8728 copyUserNum=0 copyProfit=112768.44 profitList非0点=30/30  | -1244.0100 | -3935.50  | 8941     | 7.69        | 228      |
| 556784163 | profitRate90=-34.5635 | profit90=-1376.00  | aum=391.13 mdd=0.9316 winRate=0.8579 copyUserNum=151 copyProfit=10689.97 profitList非0点=30/30  | -3456.3500 | -1376.00  | 8708     | 9.34        | 1281     |
| 391800391 | profitRate90=-2.2773  | profit90=-317.15   | aum=27.66 mdd=1.2647 winRate=0.3063 copyUserNum=0 copyProfit=0.01 profitList非0点=30/30         | -227.7300  | -317.15   | 9558     | 1.39        | 111      |

原始返回里的单位：都是小数（-1.5818 表示 -158.18%）。同一行里 phemex 的 `mdd90d = 1`、htx 的 `mdd = 1.1637` 也是小数，表示回撤 100% 和 116.37%。

### 入库前的换算

| 来源        | 字段                                           | 换算                                        | 代码                                                               |
| ----------- | ---------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------ |
| phemex      | `pnlRate{30\|90}d` → ROI；`pnl{30\|90}d` → PnL | ROI ×100（`pct`，保留四位小数）；PnL 不换算 | `lib/ingest/adapters/phemex/parsers.ts:140-141`，`pct` 在 `:68-71` |
| htx_futures | `profitRate90` → ROI；`profit90` → PnL         | ROI ×100；PnL 不换算                        | `lib/ingest/adapters/htx/parsers.ts:92-93`                         |

之后经过的每一道边界都是对称的 ±10,000%，没有 -100% 这条线：

- 入库：`lib/ingest/staging/validate.ts:49-51`，`Math.max(-10000, Math.min(10000, v))`。
- 评分资格：`lib/rankings/metric-eligibility.ts:4-8,17-21`，7D ±2,000、30D ±5,000、90D ±10,000。
- 发布前判定：`lib/rankings/publication/publish-season.ts:548`。
- 数据库行级规则：`supabase/migrations/20261127104836_public_ranked_leaderboard_inline_row_policy.sql:134-136`。

唯一出现 -100 的检查是 `lib/harness/health-checks.ts:326`，它只看 90D 前 100 名，只计数，不拦发布。

### ROI 分母

- `leaderboard_ranks.roi_basis`：phemex 和 htx_futures 都是空（上一轮 `q1` 查询：90D 只有 gtrade 的 25 行有值 `peak_open_collateral_usd`）。
- 这一列的含义：空 = "交易所自己的 ROI，或没有 ROI"，不是"口径未知"（`supabase/migrations/20261204221302_leaderboard_ranks_roi_basis.sql:14-16`）。只有 Arena 自己推算 ROI 的来源才会填（`lib/rankings/publication/roi-basis.ts:36-38,63`）。
- 适配器代码：phemex 和 htx 的注释只写了"字段是小数，要乘 100"，没有写分母（`phemex/parsers.ts:6-9`，`htx/parsers.ts:6-9`）。
- **两个来源的 ROI 分母：未查清。**

能从数据里看到的一点线索（不构成结论）：phemex 样本 `2567725` 的 90 天 PnL 是 -1,018 USDT，ROI 是 -1009%，当前余额 108.94。亏损金额约是当前余额的 9 倍，说明分母不是"窗口内累计投入"，更像是某个时点的本金；交易员中途补过钱的话，累计亏损就能超过这个本金。这只是和数据相符的一种解释，没有交易所文档佐证。

### 回撤为什么是空的

同一批行里，榜单的最大回撤多数为空。原因是两道闸：

- 大于 100% 的回撤在入库时置空：`lib/ingest/staging/validate.ts:52-54`（htx 的 116.37% 属于这种）。
- 恰好等于 100% 的回撤能入库，但发布时置空，因为发布侧的合法范围是 0 到 100 且不含 100：`lib/rankings/metric-eligibility.ts:40-44`，`publish-season.ts:582-587`。理由写在 `lib/rankings/publication-policy.ts:267-268`：100 常常是上游的封顶值，不能当成真的测到了全亏（phemex 的 `mdd90d = 1` 属于这种）。

所以这些人在评分里按"缺回撤"处理，见第 4 节。

### 记录但不修的问题

1. ROI 低于 -100% 没有任何质量标记，原样上榜。
2. 这些行 ROI 是负的三位数、四位数，但 Arena Score 并不垫底（htx_futures 的 5 个样本里 4 个在 7 到 9 分之间），因为 ROI 只占 0.2 权重且按百分位计，胜率高的人一致性得分高。
3. 交易所网页显示值与接口值是否一致：未验证。

---

## 3. ROI 和 PnL 符号相反的行

### 结论

符号相反在交易所原始返回里就已经存在，不是我们解析错。本轮 90D 共 172 行（bitget_futures 117、toobit_futures 25、xt 13、bitget_spot 9、phemex 7、blofin_spot 1），每一行榜单值都等于抓取值。ROI 和 PnL 取自同一条榜单行、同一次请求、同一个窗口参数。

两个字段是不是同一个口径：

- **bitget_futures：部分查清。** 有一批交易员（没有 `portfolioId` 的老式带单账号为主）的 PnL 字段 `total_income` 在 7、30、90 天三个窗口里完全相同，而 ROI 各不相同。也就是说，对这批人，PnL 不是按窗口统计的，ROI 是。抽查名单 #6 就是这种。但这只能解释 123 个符号相反里的 21 个，其余的原因未查清。
- **toobit_futures、xt：未查清。** 这两个来源的 PnL 随窗口变化，不是窗口问题。字段含义代码里没有说明。

抽查名单 #5 不是符号相反（ROI -85.31%，PnL -999）。它是另一个问题：三个窗口的数字完全一样，账号只交易了 2 天。

### 抽样

**bitget_futures**（登记名 bitget_futures；抓取 snapshot 44595，2026-12-18T00:01:41.756Z）

| 交易员               | 原始 ROI 字段      | 原始 PnL 字段         | 原始返回里的其他字段                                                                 | 榜单 ROI% | 榜单 PnL | 榜内名次 | Arena Score | 主页笔数 |
| -------------------- | ------------------ | --------------------- | ------------------------------------------------------------------------------------ | --------- | -------- | -------- | ----------- | -------- |
| bbbc49748fb33953ad96 | profit_rate=-11.34 | total_income=656.89   | max_retracement=43.76 winning_rate=74.07 total_follow_profit=-5789.07 portfolioId=有 | -11.3400  | 656.89   | 6995     | 21.11       | 53       |
| beb14e7f8eb73b57a497 | profit_rate=-18.43 | total_income=7.42     | max_retracement=60.26 winning_rate=87.32 total_follow_profit=0 portfolioId=有        | -18.4300  | 7.42     | 7526     | 17.73       | 71       |
| beb34f7e89b23151a793 | profit_rate=3.14   | total_income=-2.08    | max_retracement=9.45 winning_rate=0 total_follow_profit=0 portfolioId=有             | 3.1400    | -2.08    | 5252     | 32.17       | 1        |
| bdb44d7f8ab63f55a490 | profit_rate=6.24   | total_income=-1368.41 | max_retracement=118.26 winning_rate=63.75 total_follow_profit=0 portfolioId=无       | 6.2400    | -1368.41 | 7516     | 17.79       | 80       |
| bbbd4e7489ba3b56a091 | profit_rate=-20.12 | total_income=1487.14  | max_retracement=36.22 winning_rate=66.66 total_follow_profit=-12.49 portfolioId=有   | -20.1200  | 1487.14  | 6784     | 22.47       | 67       |

**toobit_futures**（登记名 toobit_futures；抓取 snapshot 44582，2026-12-17T23:54:26.987Z）

| 交易员    | 原始 ROI 字段               | 原始 PnL 字段 | 原始返回里的其他字段                                                                                                                        | 榜单 ROI% | 榜单 PnL | 榜内名次 | Arena Score | 主页笔数 |
| --------- | --------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------- | -------- | -------- | ----------- | -------- |
| 91968873  | leaderAvgProfitRatio=0.028  | pnl=-217.576  | leaderOrderCount=3 leaderProfitOrderRatio=1 currentFollowerCount=5 followTotalProfit=-671.4701 totalLeadAmount=1028.78 日序列非0点=34/90    | 2.8000    | -217.58  | 1341     | 59.91       | —        |
| 695907332 | leaderAvgProfitRatio=2.736  | pnl=-484.442  | leaderOrderCount=211 leaderProfitOrderRatio=0.9763 currentFollowerCount=8 followTotalProfit=-235.4559 totalLeadAmount=194 日序列非0点=48/90 | 273.6000  | -484.44  | 5222     | 32.35       | —        |
| 549703585 | leaderAvgProfitRatio=0.0186 | pnl=-25.3112  | leaderOrderCount=28 leaderProfitOrderRatio=0.75 currentFollowerCount=1 followTotalProfit=-26.6342 totalLeadAmount=35.18 日序列非0点=90/90   | 1.8600    | -25.31   | 7496     | 17.91       | —        |
| 703772358 | leaderAvgProfitRatio=0.4624 | pnl=-297.2657 | leaderOrderCount=7 leaderProfitOrderRatio=0.7143 currentFollowerCount=3 followTotalProfit=-14.1785 totalLeadAmount=38.66 日序列非0点=90/90  | 46.2400   | -297.27  | 3181     | 46.13       | —        |
| 819752823 | leaderAvgProfitRatio=0.8267 | pnl=-479.3853 | leaderOrderCount=31 leaderProfitOrderRatio=0.6452 currentFollowerCount=0 followTotalProfit=0 totalLeadAmount=0 日序列非0点=18/90            | 82.6700   | -479.39  | 6335     | 25.33       | —        |

**xt**（登记名 xt_futures；抓取 snapshot 44581，2026-12-17T23:54:17.379Z）

| 交易员              | 原始 ROI 字段      | 原始 PnL 字段      | 原始返回里的其他字段                                                                                  | 榜单 ROI% | 榜单 PnL | 榜内名次 | Arena Score | 主页笔数 |
| ------------------- | ------------------ | ------------------ | ----------------------------------------------------------------------------------------------------- | --------- | -------- | -------- | ----------- | -------- |
| 4612509201428789222 | incomeRate=-0.4752 | income=50.39152496 | winRate=0.6428 maxRetraction=1 tradeDays=456 followerCount=0 followerProfit=0 chart非0点=90/91        | -47.5200  | 50.39    | 8802     | 8.65        | 14       |
| 4612585937403268742 | incomeRate=-0.6731 | income=78.19797564 | winRate=0.865 maxRetraction=1 tradeDays=82 followerCount=0 followerProfit=44.47092 chart非0点=82/91   | -67.3100  | 78.20    | 7779     | 15.94       | 1460     |
| 4612466673398768422 | incomeRate=-0.9783 | income=4.77146722  | winRate=0.3333 maxRetraction=0.9933 tradeDays=712 followerCount=0 followerProfit=0 chart非0点=90/91   | -97.8300  | 4.77     | 9453     | 3.22        | 11       |
| 4612525031199773958 | incomeRate=-0.0006 | income=1.17142706  | winRate=1 maxRetraction=0.0293 tradeDays=9 followerCount=0 followerProfit=0 chart非0点=9/91           | -0.0600   | 1.17     | 2020     | 54.45       | 4        |
| 4612484729275578694 | incomeRate=-0.9638 | income=1.17672844  | winRate=0.9583 maxRetraction=1 tradeDays=595 followerCount=0 followerProfit=-12.2314 chart非0点=89/91 | -96.3800  | 1.18     | 8016     | 14.28       | 48       |

### 抽查名单 #5 和 #6

这两人在三个窗口最近一次榜单抓取里的原始字段：

| 行          | 交易员               | 窗口 | 抓取时间                 | 原始 ROI 字段      | 原始 PnL 字段       | 其他                                                                          |
| ----------- | -------------------- | ---- | ------------------------ | ------------------ | ------------------- | ----------------------------------------------------------------------------- |
| 抽查名单 #5 | bdb048738bba3b52ac97 | 7D   | 2026-12-17T23:57:10.020Z | profit_rate=-85.31 | total_income=-999   | max_retracement=85.31 winning_rate=66.66 total_follow_profit=0 portfolioId=有 |
| 抽查名单 #5 | bdb048738bba3b52ac97 | 30D  | 2026-12-17T23:59:16.186Z | profit_rate=-85.31 | total_income=-999   | max_retracement=85.31 winning_rate=66.66 total_follow_profit=0 portfolioId=有 |
| 抽查名单 #5 | bdb048738bba3b52ac97 | 90D  | 2026-12-18T00:01:41.756Z | profit_rate=-85.31 | total_income=-999   | max_retracement=85.31 winning_rate=66.66 total_follow_profit=0 portfolioId=有 |
| 抽查名单 #6 | b0b24f7188b7395fad90 | 7D   | 2026-12-17T23:57:10.020Z | profit_rate=-6.19  | total_income=267.79 | max_retracement=36.66 winning_rate=100 total_follow_profit=0 portfolioId=无   |
| 抽查名单 #6 | b0b24f7188b7395fad90 | 30D  | 2026-12-17T23:59:16.186Z | profit_rate=-56.46 | total_income=267.79 | max_retracement=149.58 winning_rate=100 total_follow_profit=0 portfolioId=无  |
| 抽查名单 #6 | b0b24f7188b7395fad90 | 90D  | 2026-12-18T00:01:41.756Z | profit_rate=-73.28 | total_income=267.79 | max_retracement=236.82 winning_rate=100 total_follow_profit=0 portfolioId=无  |

- **#6（`b0b24f7188b7395fad90`）**：三个窗口 `total_income` 都是 267.79，`profit_rate` 分别是 -6.19、-56.46、-73.28。PnL 没有随窗口变化。主页数据显示他只有 1 笔已平仓交易，盈利 276.94（`extras.largest_profit`），标签里有"不活跃"。回撤字段 236.82 大于 100，入库时被置空。上一轮记录的 ROI -74.84% 现在是 -73.28%，在变动，说明 ROI 含未平仓的浮动部分；这一句是根据"已平仓只有 1 笔盈利单而 ROI 持续为负且在变"推出来的，**没有交易所文档佐证**。
- **#5（`bdb048738bba3b52ac97`）**：三个窗口的 ROI、PnL、回撤、胜率完全相同（-85.31 / -999 / 85.31 / 66.66）。主页数据 `trading_days = 2`，最后下单时间 2026-12-15。账号太新，三个窗口覆盖的是同一段历史，数字相同是正常的。符号一致，不属于本节的问题。

### PnL 是否随窗口变化（全量）

取每个来源 7、30、90 天各自最近一次抓取，按人对齐：

| 来源            | 分组           | 三个窗口都在榜的人数 | 90 天 PnL 非 0 | 三窗口 PnL 完全相同 | 其中 ROI 不全相同 | 三窗口 ROI 完全相同 | 90 天符号相反 | 符号相反且三窗口 PnL 相同 |
| --------------- | -------------- | -------------------- | -------------- | ------------------- | ----------------- | ------------------- | ------------- | ------------------------- |
| bitget_futures  | 无 portfolioId | 265                  | 264            | 75                  | 73                | 2                   | 35            | 13                        |
| bitget_futures  | 有 portfolioId | 630                  | 630            | 152                 | 26                | 127                 | 88            | 8                         |
| xt_futures      | 全部           | 1978                 | 263            | 5                   | 0                 | 6                   | 18            | 0                         |
| toobit_futures  | 全部           | 2797                 | 543            | 24                  | 0                 | 29                  | 34            | 0                         |
| bitget_spot     | 有 portfolioId | 5402                 | 127            | 1                   | 1                 | 1                   | 15            | 0                         |
| bitunix_futures | 全部           | 4878                 | 1118           | 85                  | 0                 | 90                  | 0             | 0                         |
| bybit_copytrade | 全部           | 7000                 | 6857           | 211                 | 8                 | 203                 | 0             | 0                         |
| binance_futures | 全部           | 13721                | 12886          | 1457                | 1                 | 1173                | 0             | 0                         |

读法：

- bitget_futures 没有 `portfolioId` 的 265 人里，75 人三个窗口 PnL 完全相同，其中 73 人 ROI 不全相同。有 `portfolioId` 的 630 人里，152 人 PnL 相同，但其中 127 人 ROI 也相同（新账号，像 #5），只有 26 人是"PnL 相同、ROI 不同"。
- 符号相反且三窗口 PnL 相同的：13 加 8，共 21 人。90 天符号相反一共 35 加 88，共 123 人（这张表只统计三个窗口都在榜的人，所以比 117 略有出入）。
- xt、toobit 这一列是 0：它们的符号相反不是窗口造成的。
- 对照组 binance_futures、bybit_copytrade、bitunix：符号相反为 0。

### 字段来源和口径

| 来源           | ROI 字段                  | PnL 字段                   | 窗口参数                                                                      | 代码里对口径的说明                                                                                                                                      |
| -------------- | ------------------------- | -------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| bitget_futures | `itemVoList[profit_rate]` | `itemVoList[total_income]` | 请求体 `dataCycle` = 7/30/90（`lib/ingest/adapters/bitget/index.ts:270-285`） | 只说明 `total_income` 是带单员自己的盈亏，`total_follow_profit` 才是跟单者盈亏（`bitget/parsers.ts:202-206`）。分母、是否含未实现、是否按窗口：没有说明 |
| toobit_futures | `leaderAvgProfitRatio`    | `pnl`                      | `dataType` = 7/30/90（`toobit/index.ts:185`）                                 | 把它当窗口 ROI 用，并注明和主页雷达图的 ROI 一致（`toobit/index.ts:13-14,24-25`）。字段名里 Avg 的含义、分母：没有说明                                  |
| xt             | `incomeRate`              | `income`                   | `days` = 7/30/90（`xt/index.ts:155`）                                         | 只有一句"榜单行按窗口"（`xt/parsers.ts:19-24`）。没有说明                                                                                               |

所以三个来源都不是"一个取交易员收益、一个取带单总收益"这种取错字段的情况：跟单者收益是另外的字段（`total_follow_profit`、`followTotalProfit`、`followerProfit`），我们没有把它当 PnL。

### 能看到但不能下结论的线索

- toobit 样本 `91968873`：窗口内 3 笔带单全部盈利（`leaderProfitOrderRatio = 1`），ROI +2.8%，PnL 却是 -217.58。全胜而 PnL 为负，说明 `pnl` 里有已平仓带单盈亏以外的东西（手续费、资金费、非带单仓位或未平仓浮亏之一）。是哪一种：**未查清**。
- xt 样本：ROI -47.52%，PnL +50.39，回撤 100%。和"窗口内先亏光再充值，后来小赚"相符，也和"ROI 按净值算、PnL 只算已实现"相符。**未查清**。

### 现有的拦截

评分前有一条"离群"规则会把大额的符号相反整行排除（`lib/rankings/publication/scoring-helpers.ts:60-62`）：PnL 大于 500 且 ROI 低于 -50，或 PnL 小于 -500 且 ROI 高于 50。所以留在榜上的都是没达到这条线的。抽查名单 #6（PnL 267.79）就是因为 PnL 没到 500 才留在榜上。其余符号相反只计数、不处理（`score-traders.ts:246-251`）。

### 记录但不修的问题

1. bitget_futures 的 `total_income` 对一部分账号不按窗口统计，但我们把它登记成了 7/30/90 的窗口值（`supabase/migrations/20261115160917_public_source_exhaustion_and_total_capture_contracts.sql:114`）。这批人的 30D、7D PnL 是错的窗口。
2. bitget 的 `max_retracement` 会超过 100%，入库即置空。
3. toobit、xt 两个来源 ROI 与 PnL 的口径差异没有文档，页面上并排展示会让人以为是同一口径。

---

## 4. Arena Score 缺输入时怎么算

### 结论

实际生效的是 v4 的"只要求 ROI 和 PnL"模式（`roi_pnl`）。缺输入的处理不是统一的一种，而是三种：

- **缺回撤**：这一项按 0 分算，0.2 的权重留在分母里。比全榜回撤最差的人得分还低。
- **缺 Sharpe**：去掉这一项，剩下的权重重新分配。Sharpe 排名靠后的人，没有 Sharpe 反而分更高。
- **缺交易笔数**：按 1 笔算，置信度上限约 0.53。

三者都另外扣置信度。没有任何一处用平均值或中位数补。

影响是实打实的：90D 的 USDT 榜前 100 名里，有回撤的 99 人，没有回撤的 1 人；没有交易笔数的 0 人。这主要不是交易员好坏的差别，而是来源的差别：okx_web3_solana、gmx、binance_web3、gate_cfd 这些来源根本不提供回撤，它们的人在这套算法下进不了前列。

方法论页面写的就是这一套 v4，主体一致，有五处不一致，见下。

### 实际生效的是哪一套

- 评分 worker 的环境变量：本机 `~/arena-releases/scoring/current/worker/.env:41` 是 `PUBLIC_RANKING_ROW_ELIGIBILITY=roi_pnl`。
- 评分日志：`2026-12-17 16:10:00: [rank-publication] [90D] row eligibility: roi_pnl`（`scoring-out.log:518`）。
- 数据：当前公开行 `arena_score` 与 `arena_score_v4` 不相等的为 0 行（下面 F 表）。
- 写入位置：`lib/rankings/publication/score-traders.ts:570-575`。`arena_score` 取 v4；v3 只写进 `arena_score_v3` 留作回滚（`:416`）。
- 数据库里的 SQL 评分函数（`arena.compute_arena_scores_v4_json`）不在发布路径上，应用代码没有调用它（`lib/utils/arena-score.ts:1098-1100` 的注释也这么写）。
- 前端读的是 `arena_score`：`app/api/rankings/route.ts:110,224`，`lib/data/trader/public-profile-ranking.ts:25`。

### v4 公式

`lib/utils/arena-score.ts:921-1063`：

- 权重（`:732`）：PnL 0.3，ROI 0.2，回撤 0.2，Sharpe 0.2，一致性 0.1。
- PnL：对数刻度，1,000 美元得 0，1,000 万美元得 1；PnL 不大于 0 得 0（`:966-973`）。
- ROI、回撤、Sharpe：榜内百分位（`:956-958`）。
- 一致性：0.6 × 胜率百分位 + 0.4 × 盈利因子百分位，只在有值的项之间归一（`:975-988`）。
- 质量 = 各项加权和 ÷ 分母里的权重和（`:992-1014`）。
- 置信度 = 0.35 + 0.65 × 立方根(笔数 ÷ (笔数 + 50) × 有值的风险指标数 ÷ 4)（`:1018-1031`）。
- 显示分 = 100 × (0.4 × 综合分的榜内百分位 + 0.6 × 综合分 ÷ 榜内最高综合分)（`:1038-1051`，0.4 来自 `:761`）。
- v4 没有按窗口区分的系数，也没有 trustWeight。跟单人数、关注数不参与评分。

### 缺输入的逐项处理

| 缺的输入                          | 处理                                                                 | 代码                                       |
| --------------------------------- | -------------------------------------------------------------------- | ------------------------------------------ |
| 最大回撤为空                      | 这一项记 0 分，权重 0.2 留在分母；置信度里少算一项                   | `arena-score.ts:998-1003`                  |
| 最大回撤为 0                      | 窗口亏损时判为矛盾并清空，按缺失算；否则"中性"：去掉这一项和它的权重 | `score-traders.ts:159-166,187-189,345-351` |
| ROI 大于 1000% 且回撤小于 2%      | 回撤按中性处理                                                       | 同上                                       |
| 回撤不在 0 到 100（不含 100）之内 | 清空，按缺失算                                                       | `lib/rankings/metric-eligibility.ts:40-44` |
| 胜率为空                          | 一致性只用盈利因子；两者都缺则一致性记 0 分，权重 0.1 留在分母       | `arena-score.ts:1008-1013`                 |
| Sharpe 为空                       | 去掉这一项，其余权重重新分配                                         | `arena-score.ts:1004-1007`                 |
| 交易笔数未知                      | 按 1 笔算                                                            | `arena-score.ts:744,1019-1023`             |
| ROI 或 PnL 为空                   | 不评分，不上榜                                                       | `score-traders.ts:321-323`                 |

置信度的实际取值（按公式算）：100 笔且四项风险指标齐全是 0.918；笔数未知且四项齐全是 0.525；笔数未知且只有一项或没有是 0.490。

### 用公式推算的例子

百分位取决于当时的榜单，下面的百分位是为演示公式设的，不是测出来的。设 PnL 10 万美元（因子 0.5），ROI 百分位 0.8，Sharpe 百分位 0.6，一致性 0.5，100 笔交易。

| 情况                     | 质量 | 置信度 | 综合分 |
| ------------------------ | ---- | ------ | ------ |
| 回撤百分位 0.8（回撤小） | 0.64 | 0.918  | 0.587  |
| 回撤百分位 0.2（回撤大） | 0.52 | 0.918  | 0.477  |
| 回撤全榜最差（百分位 0） | 0.48 | 0.918  | 0.441  |
| 没有回撤                 | 0.48 | 0.866  | 0.416  |

| 情况（回撤百分位 0.8） | 质量 | 置信度 | 综合分 |
| ---------------------- | ---- | ------ | ------ |
| Sharpe 百分位 0.6      | 0.64 | 0.918  | 0.587  |
| Sharpe 百分位 0.2      | 0.56 | 0.918  | 0.514  |
| 没有 Sharpe            | 0.65 | 0.866  | 0.563  |

### 用数据说明影响

有回撤和没有回撤的人的分数分布（空窗行单列）：

| 窗口 | 榜单 | 分组     | 人数 | 最低  | q1    | 中位数 | q3    | 最高   | 前100 | 前500 | 前1000 |
| ---- | ---- | -------- | ---- | ----- | ----- | ------ | ----- | ------ | ----- | ----- | ------ |
| 30D  | usd  | 1 有回撤 | 6640 | 0.40  | 26.33 | 42.20  | 56.48 | 100.00 | 100   | 494   | 978    |
| 30D  | usd  | 2 无回撤 | 2502 | 0.04  | 12.33 | 21.68  | 32.06 | 76.07  | 0     | 6     | 22     |
| 30D  | usd  | 3 空窗行 | 4795 | 0.01  | 0.01  | 0.01   | 0.01  | 0.01   | 0     | 0     | 0      |
| 30D  | usdx | 1 有回撤 | 433  | 21.24 | 48.82 | 63.41  | 75.49 | 100.00 | 91    | 346   | 433    |
| 30D  | usdx | 2 无回撤 | 503  | 0.49  | 14.64 | 31.64  | 51.22 | 88.71  | 9     | 154   | 503    |
| 30D  | usdx | 3 空窗行 | 578  | 0.01  | 0.01  | 0.01   | 0.01  | 0.01   | 0     | 0     | 64     |
| 7D   | usd  | 1 有回撤 | 7122 | 0.09  | 30.11 | 45.27  | 58.97 | 100.00 | 100   | 500   | 998    |
| 7D   | usd  | 2 无回撤 | 2210 | 0.02  | 9.86  | 18.96  | 29.44 | 71.15  | 0     | 0     | 2      |
| 7D   | usd  | 3 空窗行 | 5012 | 0.01  | 0.01  | 0.01   | 0.01  | 0.01   | 0     | 0     | 0      |
| 7D   | usdx | 1 有回撤 | 296  | 21.75 | 50.79 | 66.08  | 78.60 | 100.00 | 73    | 279   | 296    |
| 7D   | usdx | 2 无回撤 | 433  | 0.68  | 17.93 | 37.52  | 60.10 | 95.77  | 27    | 221   | 433    |
| 7D   | usdx | 3 空窗行 | 785  | 0.01  | 0.01  | 0.01   | 0.01  | 0.01   | 0     | 0     | 271    |
| 90D  | usd  | 1 有回撤 | 6538 | 1.03  | 23.85 | 42.54  | 56.51 | 100.00 | 99    | 488   | 949    |
| 90D  | usd  | 2 无回撤 | 3074 | 0.10  | 14.95 | 25.37  | 35.41 | 85.32  | 1     | 12    | 51     |
| 90D  | usd  | 3 空窗行 | 5182 | 0.01  | 0.01  | 0.01   | 0.01  | 0.01   | 0     | 0     | 0      |
| 90D  | usdx | 1 有回撤 | 606  | 20.10 | 49.20 | 64.07  | 78.93 | 100.00 | 96    | 384   | 606    |
| 90D  | usdx | 2 无回撤 | 558  | 0.59  | 14.14 | 32.56  | 49.57 | 90.54  | 4     | 116   | 394    |
| 90D  | usdx | 3 空窗行 | 350  | 0.01  | 0.01  | 0.01   | 0.01  | 0.01   | 0     | 0     | 0      |

90D 的 USDT 榜：有回撤的 6,538 人中位数 42.54，没有回撤的 3,074 人中位数 25.37。前 100 名里 99 比 1，前 1,000 名里 949 比 51。

有无 Sharpe：

| 窗口 | 榜单 | 分组        | 人数 | 最低  | q1    | 中位数 | q3    | 最高   | 前100 | 前500 | 前1000 |
| ---- | ---- | ----------- | ---- | ----- | ----- | ------ | ----- | ------ | ----- | ----- | ------ |
| 30D  | usd  | 1 有 Sharpe | 2761 | 1.72  | 32.91 | 49.55  | 62.54 | 97.91  | 79    | 322   | 632    |
| 30D  | usd  | 2 无 Sharpe | 6381 | 0.04  | 17.07 | 30.19  | 44.90 | 100.00 | 21    | 178   | 368    |
| 30D  | usd  | 3 空窗行    | 4795 | 0.01  | 0.01  | 0.01   | 0.01  | 0.01   | 0     | 0     | 0      |
| 30D  | usdx | 1 有 Sharpe | 923  | 0.49  | 28.28 | 48.39  | 66.60 | 100.00 | 100   | 492   | 923    |
| 30D  | usdx | 2 无 Sharpe | 13   | 15.73 | 41.49 | 50.88  | 57.06 | 66.50  | 0     | 8     | 13     |
| 30D  | usdx | 3 空窗行    | 578  | 0.01  | 0.01  | 0.01   | 0.01  | 0.01   | 0     | 0     | 64     |
| 7D   | usd  | 1 有 Sharpe | 2699 | 0.92  | 32.15 | 49.30  | 63.81 | 100.00 | 86    | 343   | 603    |
| 7D   | usd  | 2 无 Sharpe | 6633 | 0.02  | 19.32 | 33.88  | 50.59 | 94.32  | 14    | 157   | 397    |
| 7D   | usd  | 3 空窗行    | 5012 | 0.01  | 0.01  | 0.01   | 0.01  | 0.01   | 0     | 0     | 0      |
| 7D   | usdx | 1 有 Sharpe | 709  | 0.68  | 30.78 | 52.63  | 70.10 | 100.00 | 100   | 485   | 709    |
| 7D   | usdx | 2 无 Sharpe | 20   | 7.44  | 37.63 | 44.97  | 51.92 | 72.70  | 0     | 15    | 20     |
| 7D   | usdx | 3 空窗行    | 785  | 0.01  | 0.01  | 0.01   | 0.01  | 0.01   | 0     | 0     | 271    |
| 90D  | usd  | 1 有 Sharpe | 2985 | 2.00  | 28.33 | 47.01  | 60.21 | 98.32  | 73    | 321   | 586    |
| 90D  | usd  | 2 无 Sharpe | 6627 | 0.10  | 17.80 | 30.85  | 46.01 | 100.00 | 27    | 179   | 414    |
| 90D  | usd  | 3 空窗行    | 5182 | 0.01  | 0.01  | 0.01   | 0.01  | 0.01   | 0     | 0     | 0      |
| 90D  | usdx | 1 有 Sharpe | 1155 | 0.59  | 31.00 | 50.17  | 69.90 | 100.00 | 100   | 496   | 992    |
| 90D  | usdx | 2 无 Sharpe | 9    | 15.62 | 40.32 | 54.90  | 58.21 | 67.26  | 0     | 4     | 8      |
| 90D  | usdx | 3 空窗行    | 350  | 0.01  | 0.01  | 0.01   | 0.01  | 0.01   | 0     | 0     | 0      |

有无交易笔数：

| 窗口 | 榜单 | 分组     | 人数 | 最低 | q1    | 中位数 | q3    | 最高   | 前100 | 前500 | 前1000 |
| ---- | ---- | -------- | ---- | ---- | ----- | ------ | ----- | ------ | ----- | ----- | ------ |
| 30D  | usd  | 1 有笔数 | 3258 | 0.04 | 30.42 | 50.36  | 65.09 | 100.00 | 100   | 490   | 919    |
| 30D  | usd  | 2 无笔数 | 5884 | 0.08 | 16.96 | 29.77  | 43.32 | 76.21  | 0     | 10    | 81     |
| 30D  | usd  | 3 空窗行 | 4795 | 0.01 | 0.01  | 0.01   | 0.01  | 0.01   | 0     | 0     | 0      |
| 30D  | usdx | 2 无笔数 | 936  | 0.49 | 28.41 | 48.43  | 66.39 | 100.00 | 100   | 500   | 936    |
| 30D  | usdx | 3 空窗行 | 578  | 0.01 | 0.01  | 0.01   | 0.01  | 0.01   | 0     | 0     | 64     |
| 7D   | usd  | 1 有笔数 | 2515 | 0.50 | 33.46 | 52.56  | 68.09 | 100.00 | 100   | 456   | 739    |
| 7D   | usd  | 2 无笔数 | 6817 | 0.02 | 19.73 | 33.88  | 49.79 | 84.10  | 0     | 44    | 261    |
| 7D   | usd  | 3 空窗行 | 5012 | 0.01 | 0.01  | 0.01   | 0.01  | 0.01   | 0     | 0     | 0      |
| 7D   | usdx | 2 无笔数 | 729  | 0.68 | 30.86 | 52.14  | 69.86 | 100.00 | 100   | 500   | 729    |
| 7D   | usdx | 3 空窗行 | 785  | 0.01 | 0.01  | 0.01   | 0.01  | 0.01   | 0     | 0     | 271    |
| 90D  | usd  | 1 有笔数 | 3707 | 0.10 | 24.78 | 45.01  | 62.87 | 100.00 | 100   | 492   | 905    |
| 90D  | usd  | 2 无笔数 | 5905 | 0.23 | 17.81 | 30.86  | 45.09 | 74.54  | 0     | 8     | 95     |
| 90D  | usd  | 3 空窗行 | 5182 | 0.01 | 0.01  | 0.01   | 0.01  | 0.01   | 0     | 0     | 0      |
| 90D  | usdx | 2 无笔数 | 1164 | 0.59 | 31.07 | 50.21  | 69.70 | 100.00 | 100   | 500   | 1000   |
| 90D  | usdx | 3 空窗行 | 350  | 0.01 | 0.01  | 0.01   | 0.01  | 0.01   | 0     | 0     | 0      |

评分标记和因子为空的行数：

| 窗口 | 行数  | idle_window | mdd_contradiction | mdd_zero_unverified | roi_mdd_implausible | small_capital | 回撤因子为空 | sharpe因子为空 | 一致性因子为空 | arena_score≠v4 | arena_score=v3 |
| ---- | ----- | ----------- | ----------------- | ------------------- | ------------------- | ------------- | ------------ | -------------- | -------------- | -------------- | -------------- |
| 30D  | 15451 | 5373        | 75                | 772                 | 12                  | 3413          | 9151         | 11767          | 7204           | 0              | 2              |
| 7D   | 15858 | 5797        | 22                | 1661                | 14                  | 4379          | 10106        | 12450          | 7547           | 0              | 0              |
| 90D  | 16308 | 5532        | 60                | 777                 | 12                  | 3453          | 9929         | 12168          | 6755           | 0              | 3              |

上一轮说"90D 有 38% 的人没有回撤"，那是把空窗行也算进去了。去掉空窗行后，90D 有业绩的 10,776 行里没有回撤的是 3,632 行（USDT 榜 3,074 加 USDx 榜 558）。

90D 各来源缺项和分数：

| 来源            | 行数 | 空窗行 | 无回撤 | 无sharpe | 无笔数 | 非空窗中位分 | 最高分 | 前100 |
| --------------- | ---- | ------ | ------ | -------- | ------ | ------------ | ------ | ----- |
| binance_futures | 999  | 0      | 0      | 999      | 646    | 54.52        | 100.00 | 23    |
| binance_spot    | 1000 | 157    | 20     | 843      | 843    | 20.13        | 60.80  | 0     |
| binance_web3    | 226  | 0      | 226    | 226      | 226    | 22.86        | 55.51  | 0     |
| bingx           | 1000 | 0      | 83     | 40       | 0      | 56.13        | 98.32  | 49    |
| bitget_cfd      | 207  | 0      | 6      | 207      | 0      | 59.51        | 84.92  | 2     |
| bitget_futures  | 967  | 0      | 117    | 967      | 882    | 26.06        | 85.94  | 2     |
| bitget_spot     | 999  | 983    | 16     | 16       | 16     | 16.76        | 40.96  | 0     |
| bitunix         | 1000 | 704    | 0      | 296      | 296    | 43.82        | 74.54  | 0     |
| blofin          | 321  | 108    | 24     | 15       | 2      | 32.28        | 78.32  | 0     |
| blofin_spot     | 156  | 132    | 4      | 1        | 0      | 39.26        | 70.37  | 0     |
| bybit           | 1000 | 5      | 5      | 26       | 995    | 32.49        | 69.79  | 0     |
| bybit_mt5       | 1000 | 322    | 72     | 1        | 678    | 61.38        | 100.00 | 96    |
| gate_cfd        | 514  | 28     | 486    | 8        | 486    | 29.17        | 90.54  | 4     |
| gateio          | 576  | 0      | 11     | 28       | 317    | 54.79        | 94.57  | 17    |
| gmx             | 1000 | 3      | 997    | 997      | 0      | 25.60        | 81.63  | 0     |
| gtrade          | 25   | 0      | 25     | 25       | 0      | 58.21        | 67.01  | 0     |
| htx_futures     | 540  | 253    | 126    | 287      | 287    | 16.18        | 60.64  | 0     |
| htx_spot        | 1000 | 974    | 1      | 26       | 26     | 36.95        | 52.07  | 0     |
| mexc            | 283  | 0      | 113    | 154      | 0      | 46.71        | 92.34  | 7     |
| okx_futures     | 159  | 25     | 134    | 134      | 134    | 9.09         | 64.69  | 0     |
| okx_spot        | 117  | 50     | 67     | 67       | 67     | 6.57         | 26.14  | 0     |
| okx_web3_solana | 1000 | 0      | 1000   | 1000     | 1000   | 28.85        | 65.29  | 0     |
| phemex          | 223  | 0      | 77     | 223      | 0      | 10.80        | 79.01  | 0     |
| toobit_futures  | 998  | 830    | 12     | 10       | 168    | 34.87        | 69.26  | 0     |
| xt              | 998  | 958    | 10     | 40       | 0      | 43.81        | 81.03  | 0     |

读法：okx_web3_solana 1,000 人全部没有回撤、Sharpe、笔数，最高分 65.29，前 100 名 0 人。gmx 997 人没有回撤，前 100 名 0 人。binance_futures 没有 Sharpe（999 行全缺）但有回撤，前 100 名 23 人。bingx 四项基本齐全，前 100 名 49 人。前 100 名的构成很大程度上由"哪个交易所给的字段全"决定。

### 方法论页面与实际 v4 的对照

页面源码 `app/(app)/methodology/MethodologyPageClient.tsx`，文案在 `lib/i18n/zh.ts:2229-2247,3778-3843` 和 `lib/i18n/en.ts:2284-2302,3875-3946`。权重数字直接读配置（`MethodologyPageClient.tsx:392-396`），不会和代码不一致。线上英文页面做了一次 GET，文字与源码一致；线上中文页面没有单独核对。

| 页面上写的                                                | 实际                                                                    | 判定                      |
| --------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------- |
| Arena 评分 = 100 × 质量 × 置信度                          | 显示分是综合分的百分位与相对值按 40/60 混合；页面"显示分数"一段另有说明 | 一致（简化写法）          |
| 盈利（PnL + ROI）50%，实力（回撤 + Sharpe + 一致性）50%   | 0.3 + 0.2，0.2 + 0.2 + 0.1                                              | 一致                      |
| 五个权重 0.30 / 0.20 / 0.20 / 0.20 / 0.10                 | 相同                                                                    | 一致                      |
| PnL 按对数量级                                            | 是                                                                      | 一致                      |
| 一致性 = 胜率与盈利因子                                   | 0.6 / 0.4                                                               | 一致（页面没写比例）      |
| 缺回撤或一致性按 0 计                                     | 是                                                                      | 一致                      |
| 缺 Sharpe 不计入，其余权重放大                            | 是                                                                      | 一致                      |
| 置信度 = 交易数 ÷ (交易数 + 50)，并取决于可得风险指标数   | 是，另外开立方并加 0.35 的底                                            | 一致（页面没写立方根）    |
| 显示分按 40/60 混合                                       | 是                                                                      | 一致                      |
| 综合分 90D 70% / 30D 25% / 7D 5%，只在公开接口提供        | 是（`app/api/rankings/route.ts:448-501`）                               | 一致                      |
| 同时有 ROI 和 PnL 才计分                                  | 是                                                                      | 一致                      |
| **置信度范围 0.35–1.0**                                   | 实际最低 0.49（公式里有 `max(0.01, …)`）                                | **不一致**                |
| **成交少于 10 笔会降低分数**                              | 10 笔门槛只在 v3 里；v4 是连续的 笔数 ÷ (笔数 + 50)                     | **不一致**（v3 遗留说法） |
| **异常值"会被标记"**                                      | 实际是整行不上榜（`publication-policy.ts:252`）                         | **不一致**                |
| **常见问题：Arena Score 侧重长期一致性（90 天 = 70%）**   | 榜单和主页显示的是单窗口分数，70% 只用于接口里的综合分                  | **不一致**                |
| **常见问题：结合 ROI、绝对 PnL 和数据质量因素**           | 漏了回撤、Sharpe、一致性这 50% 的权重                                   | **不一致**（v3 遗留说法） |
| （页面没写）交易笔数未知按 1 笔算                         | 有，而且是影响最大的一条：90D 的 USDT 榜有业绩行里 5,905 行没有笔数     | 页面没写                  |
| （页面没写）推算本金低于 1,000 美元时置信度封顶 0.6       | 有；90D 有 3,453 行带这个标记                                           | 页面没写                  |
| （页面没写）0% 回撤按中性处理；亏损窗口里的 0% 回撤被清空 | 有                                                                      | 页面没写                  |
| （页面没写）空窗行固定 0.01 分                            | 有                                                                      | 页面没写                  |

其他文档：

- 仓库 main 上的 `CLAUDE.md:252-282` 写的是 v4，和代码一致。
- `/Users/adelinewen/ranking-arena` 这个目录当前检出的是落后分支，它的 `CLAUDE.md` 还是旧的 v3 公式。上一轮我说"CLAUDE.md 写的还是 v3"，看的是这一份，**说错了**：main 上的已经是 v4。
- `lib/utils/arena-score.ts:3-16` 的文件头注释仍然只描述 v3；`:680-683` 的 v4 设计注释里的权重（ROI .30、PnL .30、回撤 .18、Sharpe .12）是定稿前的旧数字。

### 记录但不修的问题

1. 缺回撤按 0 分算，使不提供回撤的来源整体进不了前列。这是有意的设计（防止"不报回撤反而占便宜"），但和规格 `Arena_data_spec_v1.md` 第 6.2 条"综合分只能用所有来源都有的字段"直接冲突。
2. 缺 Sharpe 是重新分配权重，和缺回撤的处理方向相反：Sharpe 差的人不如没有 Sharpe 的人。
3. 交易笔数未知按 1 笔算。bybit（995 行无笔数）、okx_web3_solana、binance_web3、USDx 榜全部 1,164 行都受影响。
4. 方法论页面五处不一致，四处没写。

---

## 5. 线上落后 main 的提交

### 结论

线上网站现在已经是 `origin/main`（`5bac4d372`），不再落后。从上一轮的线上版本 `c42387402` 到现在一共 71 个提交（25 个 PR 合并，42 个普通提交，4 个分支内部的合并）。这段范围里没有回退提交，没有新增跳过的测试，只有 2 个数据库迁移，都是删除类，都已经应用到生产。

部署后留下的事只有一件：这段范围里有 3 处抓取 worker 的改动。抓取 worker 的发布目录名是 `5bac4d372923-…-20261218T001313Z`，说明它也已经在 12-18 00:13 UTC 换成了这个版本。评分 worker 还在 `60495173f`，但评分相关文件在两个版本之间没有差异。

关于"32"：上一轮测量时 main 在 `7533e70fe` 前后，按"含合并提交"的口径数是 32。这个数字当时就在变，我写报告时没有注明口径和 main 的位置。

### 提交清单

一行一个 PR 合并（main 的第一父链）。时间是本机时间（UTC-8）。

| 短哈希      | 时间        | PR    | 改了什么                                                                                                                        | 用户能看到的变化                            | 迁移                                                                | 评分或发布                                           |
| ----------- | ----------- | ----- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------- |
| `878e22e28` | 12-16 21:29 | #1532 | 删掉交易员详情页的空区块：extras 组件、曲线、回撤、资产分布、日收益、日历热图、跟单模拟器、排名走势小图。55 个文件，减 7,579 行 | 详情页概览和统计两个标签少了这些区块        | 无                                                                  | 只动了读取侧（`lib/data/serving/legacy-adapter.ts`） |
| `0c205e83d` | 12-16 21:33 | #1537 | 用户主页去掉只有一个标签的标签栏                                                                                                | `/u/[handle]` 不再有标签栏                  | 无                                                                  | 否                                                   |
| `9d89284fc` | 12-16 21:51 | #1538 | 删 3 个 cron 路由：`warm-cache`、`generate-profiles`、`data-reconciliation`                                                     | 界面不变；3 个 `/api/cron/*` 地址变 404     | 无                                                                  | 删了首页缓存的主动回填函数，读取路径没动             |
| `822503dfc` | 12-16 22:11 | #1540 | 删 #1532 之后没人用的代码，减 988 行                                                                                            | 否                                          | 无                                                                  | 在 `lib/scoring/` 下，但是没接线的死代码             |
| `2756e9241` | 12-16 22:52 | #1543 | 台账文档                                                                                                                        | 否                                          | 无                                                                  | 否                                                   |
| `f13f811b5` | 12-16 23:40 | #1545 | 删四张市场表和三个函数                                                                                                          | 否                                          | `20261216221541_drop_dead_market_tables_and_functions.sql`          | 否                                                   |
| `21d99d79e` | 12-16 23:53 | #1547 | 信息流的两个 RPC 改用实时互动数，删 `posts.hot_score` 列                                                                        | 间接：个性化信息流的排序口径变了            | `20261216222443_feed_rpcs_live_engagement_drop_posts_hot_score.sql` | 否（帖子排序，不是交易员评分）                       |
| `7533e70fe` | 12-17 00:05 | #1542 | 名字被打码时，复制按钮改为复制交易员 ID                                                                                         | 详情页头部的复制按钮                        | 无                                                                  | 否                                                   |
| `e21f8cf35` | 12-17 00:27 | #1549 | 台账文档：记录上面两个迁移已应用到生产                                                                                          | 否                                          | 无                                                                  | 否                                                   |
| `a1c88bf1e` | 12-17 00:43 | #1553 | 关注页搜索按显示名和交易员 ID 匹配                                                                                              | `/following` 的搜索结果                     | 无                                                                  | 否                                                   |
| `4f81c5e29` | 12-17 00:48 | #1554 | phemex 头像的相对路径拼成完整地址                                                                                               | 抓取 worker 重新抓取后，phemex 头像能显示   | 无                                                                  | 是（抓取适配器）                                     |
| `11b130a28` | 12-17 00:50 | #1556 | 暗色模式三处对比度                                                                                                              | 颜色                                        | 无                                                                  | 否                                                   |
| `c389c7139` | 12-17 01:19 | #1560 | 搜索下拉的中文提示改一行                                                                                                        | 中文文案                                    | 无                                                                  | 否                                                   |
| `9d3f3073b` | 12-17 01:19 | #1558 | bitget 历史带单的多空方向映射改正                                                                                               | 抓取 worker 重新抓取后，bitget 历史仓位方向 | 无                                                                  | 是（抓取适配器和来源事实契约）                       |
| `bbfdfb499` | 12-17 01:31 | #1561 | 本机 Chrome 克隆目录的清理逻辑                                                                                                  | 否                                          | 无                                                                  | 只影响 worker 主机的磁盘清理                         |
| `3063230dc` | 12-17 02:00 | #1563 | 手机端详情页头部：头像替代文字、吸顶小标题高度                                                                                  | 手机端详情页                                | 无                                                                  | 否                                                   |
| `ede83c3f1` | 12-17 02:28 | #1565 | 反馈按钮的读屏文字改用翻译键                                                                                                    | 仅读屏                                      | 无                                                                  | 否                                                   |
| `de40d5602` | 12-17 02:38 | #1567 | 29 个文件的关闭按钮读屏文字                                                                                                     | 仅读屏                                      | 无                                                                  | 否                                                   |
| `a58ae115e` | 12-17 02:38 | #1569 | 消息和频道按钮读屏文字                                                                                                          | 仅读屏                                      | 无                                                                  | 否                                                   |
| `c85a35be3` | 12-17 03:10 | #1571 | "我的帖子"加载失败页文案改翻译键                                                                                                | 该错误页文案随语言变化                      | 无                                                                  | 否                                                   |
| `033ec7059` | 12-17 03:10 | #1573 | 404 标题和下拉刷新提示改翻译键                                                                                                  | 404 标题、下拉刷新提示                      | 无                                                                  | 否                                                   |
| `9617c970d` | 12-17 03:10 | #1575 | 11 个文件的图片替代文字                                                                                                         | 仅读屏                                      | 无                                                                  | 否                                                   |
| `e5b61f99a` | 12-17 03:10 | #1576 | 全屏按钮和头像预览的替代文字                                                                                                    | 仅读屏                                      | 无                                                                  | 否                                                   |
| `9ae055fdc` | 12-17 03:22 | #1578 | 走势图、搜索结果、面包屑的读屏文字                                                                                              | 仅读屏                                      | 无                                                                  | 否                                                   |
| `5bac4d372` | 12-17 03:46 | #1580 | 账号切换和表情回应的读屏文字                                                                                                    | 仅读屏                                      | 无                                                                  | 否                                                   |

整段合计 176 个文件，加 2,168 行，减 10,160 行。前 7 行是 `21d99d79e` 及之前，其余是之后新增的。

### 两个迁移在生产的状态

只读核对（`scripts/audit/76-migration-ledger.mjs`）：两个版本都在迁移台账里；四张表、七个函数、`posts.hot_score` 列都已不存在；两个信息流 RPC 的函数体已不再读 `p.hot_score`。

```json
{
  "now": "2026-12-18T00:28:47.726Z",
  "ledger": [
    {
      "version": "20261216221541",
      "name": "drop_dead_market_tables_and_functions"
    },
    {
      "version": "20261216222443",
      "name": "feed_rpcs_live_engagement_drop_posts_hot_score"
    }
  ],
  "ledger_latest": [
    {
      "version": "20261216222443",
      "name": "feed_rpcs_live_engagement_drop_posts_hot_score"
    },
    {
      "version": "20261216221541",
      "name": "drop_dead_market_tables_and_functions"
    },
    {
      "version": "20261216145654",
      "name": "register_phemex_profile_capture_contract"
    },
    {
      "version": "20261216131438",
      "name": "register_xt_futures_profile_capture_contract"
    },
    {
      "version": "20261216123944",
      "name": "register_bitget_futures_profile_capture_contract"
    }
  ],
  "tables_still_exist": [],
  "functions_still_exist": [],
  "posts_hot_score_column": [],
  "feed_rpcs_reference_hot_score_column": [
    {
      "proname": "get_following_posts_page",
      "still_reads_column": false
    },
    {
      "proname": "get_personalized_feed",
      "still_reads_column": false
    }
  ]
}
```

两个迁移文件头部还写着"Generated only; not applied to any environment"，和生产实际状态不符，属于文件注释过期。

### 已知风险和遗留

网站已经部署，所以下面是"部署之后还要留意的"，每条都有代码证据：

1. **旧版本和库曾经错位，现在已消除。** 旧线上版本的 `data-reconciliation` 路由调用已被迁移删掉的函数 `get_data_gap_summary`（`c42387402:app/api/cron/data-reconciliation/route.ts:23`）。从迁移应用（12-16）到网站部署之间，这条路由如果被调用会报错。现在路由已删。仓库里找不到调用它的调度；仓库外有没有：未查清。
2. **bitget 历史仓位方向（#1558）语义变了但契约版本号没升。** `position-history-source-facts.ts:9-10` 的契约标识仍是 `…bitget.position_history@1`。已经入库的历史行不会自动更正，是否需要重抓：未查清。
3. **类型文件残留。** `lib/supabase/database.types.ts:9856` 起仍声明 `calculate_hot_score` 的两个重载，生产里已经没有这个函数。没有调用方，不影响运行；"Types live drift check"在 main 上会不会因此报漂移：未查清。
4. **#1538 删掉了首页缓存的主动回填。** 首页缓存现在只靠请求时回填。之前有没有人定时调用 `warm-cache`：未查清。
5. **#1532 是大面积删除。** 依据是提交说明里的"这些区块只能收到空数据"。上一轮审计独立确认过 Stats 标签和历史曲线对所有人显示"验证中"、rank-history 接口为空，和这个说法相符；其余被删区块没有逐个核对。
6. **25 个新翻译键不在首屏核心语言包里**（例如 `breadcrumbNav`、`feedbackTitle`）。完整语言包加载完成之前，这些读屏文字会不会短暂显示成键名：未查清。只影响读屏属性。
7. 整段范围没有回退提交，没有新增 `.skip`、`.todo`、`.only`。
8. 最新 PR #1580 上构建、类型检查、单元测试通过；生产端到端金丝雀、数据一致性检查、类型漂移检查在 PR 上是跳过状态。main 合并之后那次运行的结果没有查。

---

## 6. 备份和 12-16 的集中失败

### 结论

**备份。** 数据库在持续归档 WAL（预写日志）：归档开关是开的，最近一次归档成功是 12-18 00:27:52 UTC，自上次重启以来 3,532 次归档、0 次失败。这说明 Supabase 平台侧的备份通道在工作。但"每日备份保留几天、PITR 有没有开"这两个开关在 Supabase 控制台里，我这边没有管理接口的登录凭据，**未查清**，需要 Adeline 打开控制台看一眼（Database → Backups）。除此之外没有任何第二份备份：GitHub 的备份工作流是关的，本机没有定时备份任务。备份能不能恢复，从来没有验证过。

**12-16 集中失败。** 是同一个时间段：全部 122 次失败集中在 18:05 到 19:12 UTC，全部发生在本机这台 Mac 的抓取 worker 上，全部是同一个错误。原因是这台 Mac 的登录会话在 18:02 UTC 换了，PM2 守护进程留在旧会话里，从它启动的 Chromium 全部起不来。Adeline 在 20:34 UTC 重建了 PM2 守护进程，之后恢复。这是这台机器第二次出同样的事（上一次是 12-01）。

另外查到一件上一轮没提的事：数据库在 12-16 03:07:44 UTC 重启过一次。原因没有查。

### 备份：证据

数据库自身能看到的（`scripts/audit/75-backup-evidence.mjs`）：

```json
{
  "now": {
    "now": "2026-12-18T00:28:08.521Z",
    "version": "PostgreSQL 17.6 on aarch64-unknown-linux-gnu, compiled by gcc (GCC) 15.2.0, 64-bit",
    "started": "2026-12-16T03:07:44.501Z"
  },
  "archive_mode": "on",
  "archive_command": "（省略）",
  "archive_timeout": "2min",
  "wal_level": "logical",
  "max_wal_senders": "10",
  "pg_stat_archiver": {
    "archived_count": "3532",
    "last_archived_wal": "00000001000009EA000000F5",
    "last_archived_time": "2026-12-18T00:27:52.365Z",
    "failed_count": "0",
    "last_failed_wal": null,
    "last_failed_time": null,
    "stats_reset": "2026-12-16T03:07:44.667Z"
  },
  "replication_slots": [],
  "db_size": "181 GB"
}
```

读法：

- `archive_mode = on`，`archive_timeout = 2min`：每 2 分钟至少归档一次 WAL。
- `pg_stat_archiver`：`last_archived_time` 是测量前 16 秒，`failed_count = 0`。
- `stats_reset` 和 `started` 都是 12-16 03:07:44：计数是从那次重启开始算的。
- 数据库 181 GB。

这些能说明什么、不能说明什么：能说明 WAL 在被持续送到 Supabase 的备份存储。不能说明套餐里的保留策略，也不能说明 PITR 这个付费功能有没有开通；这两样不在数据库里。

其他备份通道：

- GitHub 工作流 `DB Backup to R2`：`disabled_manually`（`gh workflow list --all`）。同一命令显示 21 个工作流里 16 个是关闭状态，开着的 5 个是 CI、Dependabot、Payment Path Canary、Public Data Freshness Probe 和一个临时诊断工作流。
- 本机 `crontab -l`：没有任何条目。
- 本机 `~/Library/LaunchAgents` 里和 Arena 有关的有 `com.arena.daily-checkpoint`、`com.arena.enrich-master`、`com.arena.blofin-scraper`、`com.arena.bybit-proxy`，`launchctl list` 里一个都没有加载。其中没有数据库备份任务。
- 私有 R2 桶里有 18 个加密的旧备份（2026-11-16 迁移进去的，见 11 月的工作记录）；最新一个是哪天的，本轮没有查。

未查清的：

1. Supabase 每日备份的保留天数，PITR 是否开通。
2. 有没有做过恢复演练。仓库里的 `restore-from-r2` 脚本不认 `.enc` 文件（11 月的记录），所以 R2 里那批旧备份目前没有现成的恢复路径。
3. 12-16 03:07 UTC 数据库重启的原因。

### 12-16 失败：证据

口径和上一轮 2.1 B 相同：失败 = 终态为 `processing_failed` 的抓取尝试，加未通过人数核对的快照。日期按 UTC。

当天全部抓取尝试按终态分组：

| terminal_state    | failure_stage  | reason_code         | termination_reason          | n   | 来源数 | 最早                     | 最晚                     |
| ----------------- | -------------- | ------------------- | --------------------------- | --- | ------ | ------------------------ | ------------------------ |
| complete          | —              | —                   | reported_population_reached | 202 | 13     | 2026-12-16T01:10:06.336Z | 2026-12-16T23:15:18.427Z |
| unknown           | —              | population_unknown  | short_page                  | 183 | 12     | 2026-12-16T01:10:06.361Z | 2026-12-16T23:43:53.727Z |
| processing_failed | upstream_fetch | unknown_failure     | —                           | 122 | 17     | 2026-12-16T18:05:42.949Z | 2026-12-16T19:11:46.420Z |
| unknown           | —              | population_unknown  | reported_page_count_reached | 39  | 3      | 2026-12-16T01:13:16.773Z | 2026-12-16T23:14:41.941Z |
| unknown           | —              | population_unknown  | empty_page                  | 27  | 3      | 2026-12-16T00:26:04.003Z | 2026-12-16T23:47:47.371Z |
| (无终态记录)      | —              | —                   | —                           | 16  | 9      | 2026-12-16T02:53:41.624Z | 2026-12-16T18:02:34.813Z |
| unknown           | —              | population_unknown  | cursor_exhausted            | 15  | 1      | 2026-12-16T02:55:26.989Z | 2026-12-16T22:59:12.232Z |
| unknown           | —              | upstream_http_error | upstream_error              | 10  | 3      | 2026-12-16T01:15:29.146Z | 2026-12-16T23:26:35.511Z |
| unknown           | —              | pagination_unknown  | unknown                     | 6   | 1      | 2026-12-16T03:06:51.361Z | 2026-12-16T23:07:46.744Z |
| unknown           | —              | pagination_unknown  | reported_page_count_reached | 5   | 3      | 2026-12-16T03:18:38.363Z | 2026-12-16T21:17:02.206Z |
| partial           | —              | population_partial  | reported_population_reached | 1   | 1      | 2026-12-16T03:17:36.567Z | 2026-12-16T03:17:36.567Z |

按小时：

| 小时  | 尝试 | processing_failed | 失败来源数 | 无终态 |
| ----- | ---- | ----------------- | ---------- | ------ |
| 00:00 | 1    | 0                 | 0          | 0      |
| 01:00 | 21   | 0                 | 0          | 0      |
| 02:00 | 27   | 0                 | 0          | 2      |
| 03:00 | 57   | 0                 | 0          | 5      |
| 04:00 | 2    | 0                 | 0          | 0      |
| 05:00 | 20   | 0                 | 0          | 0      |
| 07:00 | 47   | 0                 | 0          | 0      |
| 08:00 | 27   | 0                 | 0          | 0      |
| 09:00 | 24   | 0                 | 0          | 0      |
| 11:00 | 20   | 0                 | 0          | 0      |
| 12:00 | 25   | 0                 | 0          | 0      |
| 13:00 | 46   | 0                 | 0          | 0      |
| 14:00 | 1    | 0                 | 0          | 0      |
| 15:00 | 20   | 0                 | 0          | 0      |
| 17:00 | 45   | 0                 | 0          | 2      |
| 18:00 | 83   | 68                | 9          | 7      |
| 19:00 | 56   | 54                | 8          | 0      |
| 21:00 | 24   | 0                 | 0          | 0      |
| 22:00 | 29   | 0                 | 0          | 0      |
| 23:00 | 51   | 0                 | 0          | 0      |

按来源：

| source_slug     | processing_failed | 最早                     | 最晚                     | 阶段和原因                       | 节点  | 运行版本  |
| --------------- | ----------------- | ------------------------ | ------------------------ | -------------------------------- | ----- | --------- |
| binance_futures | 9                 | 2026-12-16T18:10:42.370Z | 2026-12-16T18:12:15.570Z | upstream_fetch / unknown_failure | local | 213ef4926 |
| binance_spot    | 9                 | 2026-12-16T18:10:42.463Z | 2026-12-16T18:12:15.694Z | upstream_fetch / unknown_failure | local | 213ef4926 |
| bitget_cfd      | 9                 | 2026-12-16T19:10:06.554Z | 2026-12-16T19:11:42.363Z | upstream_fetch / unknown_failure | local | 213ef4926 |
| bitget_spot     | 9                 | 2026-12-16T18:10:42.427Z | 2026-12-16T18:12:15.455Z | upstream_fetch / unknown_failure | local | 213ef4926 |
| bitunix_futures | 9                 | 2026-12-16T18:10:42.437Z | 2026-12-16T18:12:15.750Z | upstream_fetch / unknown_failure | local | 213ef4926 |
| blofin_futures  | 9                 | 2026-12-16T19:10:06.553Z | 2026-12-16T19:11:39.968Z | upstream_fetch / unknown_failure | local | 213ef4926 |
| blofin_spot     | 9                 | 2026-12-16T19:10:06.554Z | 2026-12-16T19:11:41.182Z | upstream_fetch / unknown_failure | local | 213ef4926 |
| bybit_copytrade | 9                 | 2026-12-16T18:10:42.408Z | 2026-12-16T18:12:15.746Z | upstream_fetch / unknown_failure | local | 213ef4926 |
| bybit_mt5       | 9                 | 2026-12-16T18:10:42.474Z | 2026-12-16T18:12:15.746Z | upstream_fetch / unknown_failure | local | 213ef4926 |
| gate_cfd        | 9                 | 2026-12-16T19:10:07.658Z | 2026-12-16T19:11:44.915Z | upstream_fetch / unknown_failure | local | 213ef4926 |
| bingx_futures   | 6                 | 2026-12-16T18:10:42.447Z | 2026-12-16T18:12:14.926Z | upstream_fetch / unknown_failure | local | 213ef4926 |
| gate_futures    | 6                 | 2026-12-16T18:10:42.391Z | 2026-12-16T18:12:14.884Z | upstream_fetch / unknown_failure | local | 213ef4926 |
| lbank_futures   | 6                 | 2026-12-16T19:10:08.201Z | 2026-12-16T19:11:45.532Z | upstream_fetch / unknown_failure | local | 213ef4926 |
| phemex_futures  | 6                 | 2026-12-16T19:10:08.909Z | 2026-12-16T19:11:46.420Z | upstream_fetch / unknown_failure | local | 213ef4926 |
| htx_futures     | 3                 | 2026-12-16T19:10:07.633Z | 2026-12-16T19:11:42.375Z | upstream_fetch / unknown_failure | local | 213ef4926 |
| kucoin_futures  | 3                 | 2026-12-16T19:10:07.635Z | 2026-12-16T19:11:42.961Z | upstream_fetch / unknown_failure | local | 213ef4926 |
| btcc_futures    | 2                 | 2026-12-16T18:05:42.949Z | 2026-12-16T18:06:43.623Z | upstream_fetch / unknown_failure | local | 213ef4926 |

前后几天对比：

| 日期       | 尝试 | processing_failed | 失败来源数 |
| ---------- | ---- | ----------------- | ---------- |
| 2026-12-13 | 348  | 1                 | 1          |
| 2026-12-14 | 403  | 0                 | 0          |
| 2026-12-15 | 420  | 0                 | 0          |
| 2026-12-16 | 626  | 122               | 17         |
| 2026-12-17 | 536  | 1                 | 1          |

读法：

- 122 次 `processing_failed` 全部在 18:05:42 到 19:11:46 UTC 之间，17 个来源，失败阶段都是 `upstream_fetch`，原因码都是 `unknown_failure`。每次从开始到失败只有 0.1 到 0.2 秒，是启动即失败，不是交易所拒绝。
- 节点一栏全部是 `local`，运行版本全部是 `213ef4926`。
- 上一轮看到的"十几个来源各 9 次"就是这一批：一个来源 3 个窗口，每个窗口重试 3 次。
- 数据库里没有存错误原文（`diagnostic_storage_path` 为空，`reason_code` 只有 `unknown_failure`）。错误原文在本机日志里。

本机证据（`scripts/audit/74-1216-logs.sh`；日志时间是本机时间，比 UTC 晚 8 小时）：

```
## last -6（登录会话）
adelinewen ttys025                         Wed Dec 16 12:34   still logged in
adelinewen console                         Wed Dec 16 10:02   still logged in
adelinewen console                         Thu Dec  3 21:57 - 10:02 (12+12:04)
reboot time                                Thu Dec  3 21:57
adelinewen console                         Thu Dec  3 21:56 - crash  (00:00)
reboot time                                Thu Dec  3 21:56

## PM2 守护进程启动时间
Wed Dec 16 12:34:22 2026

## 抓取 worker 错误日志里 mach_port_rendezvous 的条数与首末时间
ingest-error__2026-12-15_00-00-00.log  条数=0  首=  末=
ingest-error__2026-12-16_00-00-00.log  条数=0  首=  末=
ingest-error__2026-12-16_10-26-05.log  条数=13452  首=2026-12-16 10:05:42  末=2026-12-16 10:25:54
ingest-error__2026-12-16_11-26-05.log  条数=13861  首=2026-12-16 10:35:37  末=2026-12-16 11:25:43
ingest-error__2026-12-17_00-00-00.log  条数=12747  首=2026-12-16 11:35:31  末=2026-12-16 12:26:28
ingest-error.log  条数=0  首=  末=

## 原文一条
2026-12-16 10:05:42: [pid=24334][err] [1216/100542.838121:FATAL:base/apple/mach_port_rendezvous_mac.cc:159] Check failed: kr == KERN_SUCCESS. bootstrap_check_in org.chromium.Chromium.MachPortRendezvousServer.24334: unknown error code (141)

## 10:10:42（UTC 18:10:42）前后的一次启动失败
2026-12-16 10:10:42: [tier-b] xt_futures trader 4612345041556476070 7d failed: browserType.launchPersistentContext: Target page, context or browser has been closed
2026-12-16 10:10:42: Browser logs:
2026-12-16 10:10:42:
2026-12-16 10:10:42: <launching> /Users/adelinewen/ranking-arena-releases/213ef4926d6b-563348e3e461-20261216T013115Z/.playwright-browsers/chromium_headless_shell-1217/chrome-headless-shell-mac-arm64/chrome-headless-shell --disable-field-trial-config --disable-

## 非浏览器类失败（fetch failed / ENOTFOUND / getaddrinfo）在同一日志里的条数
ingest-error__2026-12-16_10-26-05.log fetch_failed=1 dns=0
ingest-error__2026-12-16_11-26-05.log fetch_failed=0 dns=0
```

时间线（UTC）：

| 时间           | 事件                                                                     | 证据                                                                    |
| -------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| 18:02          | 这台 Mac 的登录会话更换                                                  | `last`：console 会话 12-03 21:57 到 12-16 10:02 结束，新会话 10:02 开始 |
| 18:05:42       | 第一条 Chromium 启动失败，第一次抓取失败                                 | 日志首条 10:05:42；数据库首条失败 18:05:42                              |
| 18:05 到 20:26 | 约 4 万条 `mach_port_rendezvous … bootstrap_check_in … error code (141)` | 三个日志文件共 40,060 条                                                |
| 19:11:46       | 数据库里最后一次 `processing_failed`                                     | 之后到 21:00 没有新的抓取尝试                                           |
| 20:34          | PM2 守护进程重建                                                         | `ps -o lstart`：12-16 12:34:22；`last`：ttys025 12:34 登录              |
| 21:00 起       | 抓取恢复                                                                 | 按小时表 21:00 起失败为 0                                               |

原因链：登录会话更换后，旧会话里的 PM2 守护进程失去了向系统注册 Mach 端口的权限，从它拉起的 Chromium 在启动的第一步（`bootstrap_check_in`）就失败。同一日志里同时有 `DNS config watch failed to start`。用 `pm2 restart` 不够，必须在新会话里 `pm2 kill` 再 `pm2 resurrect`。

没有查清的一点：binance、bybit 这些来源走的是不是浏览器。日志里 `fetch failed` 只有 1 条，绝大多数是 Chromium 启动失败，和"这 17 个来源当时都要先起浏览器"相符，但我没有逐个来源去核对它们的抓取方式。

### 记录但不修的问题

1. 抓取 worker 的主要节点是一台个人 Mac，登录会话一换就全线失败，12-01 和 12-16 已经发生两次。这次从出事到恢复 2.5 小时，靠的是人发现。
2. 失败原因在数据库里只有 `unknown_failure`，查原因必须上这台机器翻日志。
3. 数据库之外没有第二份备份，恢复也没有演练过。

---

## 附：没有查清的事项汇总

| 节  | 事项                                        | 要查清需要什么                             |
| --- | ------------------------------------------- | ------------------------------------------ |
| 1   | bitget_spot 空窗行没有直接的"无交易"字段    | 抓这批人的主页接口看最后下单时间           |
| 2   | phemex、htx_futures 的 ROI 分母             | 交易所文档，或人工对一个账号的资金流水     |
| 2   | 交易所网页显示的 ROI 是否和接口一致         | 人工打开抽样表里的 10 个主页               |
| 3   | bitget_futures 其余约 100 个符号相反的原因  | 对几个账号拉历史仓位，分别算已实现和未实现 |
| 3   | toobit `pnl`、xt `income` 的口径            | 同上                                       |
| 4   | 线上中文方法论页面的文字                    | 一次带中文语言设置的访问                   |
| 5   | 仓库外有没有调度在调用已删的 3 个 cron 路由 | Vercel 和外部调度的配置                    |
| 5   | bitget 历史仓位已入库的行是否需要重抓       | 数一下 `position` 字段的取值分布           |
| 6   | Supabase 每日备份保留天数、PITR 是否开通    | Supabase 控制台，或给我一个管理接口令牌    |
| 6   | 12-16 03:07 UTC 数据库重启的原因            | Supabase 控制台的日志                      |
| 6   | 17 个失败来源是否全部走浏览器               | 逐个读适配器                               |

## 附：上一轮报告里要更正的三处

1. "CLAUDE.md 写的还是 v3"：看的是落后分支的副本，main 上的已经是 v4。
2. "90D 有 38% 的人没有回撤"：分母里含空窗行。有业绩的行里是 3,632 ÷ 10,776。
3. "34% 的行 ROI 和 PnL 同时为 0，原因没查"：这些是有专门处理的空窗行，列表默认不显示。上一轮把它列为"必须修"的第一条，定性过重。
