## 人数对账（规格第 8 节 对 2026-12-18 测量）

偏差按“最长窗口抓到人数 对 规格预计”算。

| 来源                | 规格预计 | 7D    | 30D   | 90D   | 最长窗口抓取日 | 偏差  | 交易所自报总数 | 页数 | 停止原因                    | 库里登记的预期 | 状态                       |
| ------------------- | -------- | ----- | ----- | ----- | -------------- | ----- | -------------- | ---- | --------------------------- | -------------- | -------------------------- |
| binance_spot        | 2520     | 2419  | 2419  | 2419  | 12-18          | -4%   | 2419           | 25   | reported_population_reached | 2520           | active/serving             |
| binance_futures     | 9640     | 13740 | 13712 | 13646 | 12-18          | 42%   | 不报           | 459  | short_page                  | 9640           | active/serving             |
| bybit_mt5           | 29424    | 32998 | 32998 | 32998 | 12-17          | 12%   | 不报           | 2063 | short_page                  | 29424          | active/serving             |
| bybit_copytrade     | 8800     | 7003  | 7003  | 7003  | 12-18          | -20%  | 7003           | 141  | reported_population_reached | 8800           | active/serving             |
| bitget_futures      | 1860     | 895   | 1012  | 1186  | 12-18          | -36%  | 不报           | 40   | cursor_exhausted            | 1860           | active/serving             |
| bitget_cfd          | 210      | 209   | 210   | 208   | 12-18          | -1%   | 不报           | 5    | short_page                  | 210            | active/serving             |
| bitget_bots_futures | 未给     | —     | 200   | —     | 12-18          | —     | 200            | 10   | reported_population_reached | 180            | active/serving             |
| bitget_bots_spot    | 未给     | —     | 141   | —     | 12-18          | —     | 141            | 8    | reported_population_reached | 184            | active/serving             |
| bitget_spot         | 5550     | 5404  | 5405  | 5403  | 12-18          | -3%   | 不报           | 109  | short_page                  | 5550           | active/serving             |
| okx_futures         | 未给     | —     | —     | 153   | 12-18          | —     | 不报           | 8    | reported_page_count_reached | 355            | active/serving             |
| okx_spot            | 未给     | —     | —     | 116   | 12-18          | —     | 不报           | 6    | reported_page_count_reached | 248            | active/serving             |
| mexc_futures        | 23640    | 6659  | —     | —     | 12-18          | -72%  | 不报           | 67   | short_page                  | 7660           | active/serving             |
| binance_web3_bsc    | 240      | 87    | 125   | 226   | 12-18          | -6%   | 不报           | 10   | reported_page_count_reached | 781            | active/serving             |
| coinex_futures      | 192      | —     | —     | —     | 30 天内无      | —     | 不报           | —    | —                           | 192            | inactive/shadow            |
| htx_spot            | 24       | —     | —     | 1367  | 12-17          | 5596% | 1367           | 28   | reported_population_reached | 538            | active/serving             |
| htx_futures         | 60       | —     | —     | 543   | 12-18          | 805%  | 543            | 11   | reported_population_reached | 532            | active/serving             |
| gate_futures        | 168–180  | 976   | 707   | 603   | 12-18          | —     | 不报           | 51   | short_page                  | 1097           | active/serving             |
| gate_cfd            | 2580     | 518   | 518   | 518   | 12-18          | -80%  | 不报           | 44   | short_page                  | 472            | active/serving             |
| bingx_futures       | 2076     | 1111  | 1111  | 1111  | 12-18          | -46%  | 不报           | 102  | empty_page                  | 1012           | active/serving             |
| bingx_spot          | 72       | —     | —     | —     | 30 天内无      | —     | 不报           | —    | —                           | 72             | blocked_pending_vps/shadow |
| xt_futures          | 1880     | 1978  | 1978  | 1978  | 12-17          | 5%    | 1978           | 1    | reported_population_reached | 1873           | active/serving             |
| xt_spot             | 30       | —     | —     | —     | 30 天内无      | —     | 不报           | —    | —                           | 46             | inactive/shadow            |
| blofin_futures      | 1656     | 321   | 321   | 321   | 12-18          | -81%  | 321            | 17   | reported_population_reached | 1656           | active/serving             |
| blofin_spot         | 84       | 131   | 150   | 156   | 12-18          | 86%   | 156            | 8    | reported_population_reached | 84             | active/serving             |
| btcc_futures        | 1824     | —     | 1905  | —     | 12-14          | 4%    | 不报           | 0    | unknown                     | 1564           | active/serving             |
| bitunix_futures     | 4005     | 4878  | 4878  | 4878  | 12-18          | 22%   | 不报           | 25   | short_page                  | 4005           | active/serving             |
| toobit_futures      | 未给     | 2797  | 2797  | 2797  | 12-17          | —     | 2797           | 1    | reported_population_reached | 1587           | active/serving             |
| bitfinex            | 未给     | 162   | 162   | —     | 12-17          | —     | 不报           | 1    | short_page                  | 211            | active/shadow              |
| kucoin_futures      | 120      | —     | 155   | —     | 12-18          | 29%   | 140            | 2    | reported_population_reached | 713            | active/serving             |
| okx_web3_solana     | 3900     | 2464  | 3383  | 4663  | 12-18          | 20%   | 不报           | 234  | short_page                  | 7309           | active/serving             |
| phemex_futures      | 240      | —     | 223   | 223   | 12-18          | -7%   | 223            | 5    | reported_population_reached | 空             | active/serving             |
| hyperliquid         | 382130   | —     | 47106 | —     | 11-30          | -88%  | 不报           | —    | —                           | 10000          | inactive/serving           |
| gmx                 | 60       | 1915  | 3307  | 4998  | 12-17          | 8230% | 不报           | 1    | short_page                  | 空             | active/serving             |
| gtrade              | 35       | 25    | 25    | 25    | 12-17          | -29%  | 不报           | 1    | short_page                  | 25             | active/serving             |
| bitmart_futures     | 58       | —     | —     | —     | 30 天内无      | —     | 不报           | —    | —                           | 21             | active/serving             |
| lbank_futures       | 140      | 180   | 180   | —     | 12-18          | 29%   | 180            | 9    | reported_population_reached | 189            | active/serving             |

## 抓取量

| 项目                                                                           | 数值   |
| ------------------------------------------------------------------------------ | ------ |
| 名单层：过去 7 天实测，每天抓取尝试                                            | 439    |
| 名单层：过去 7 天实测，每天页数（约等于请求数）                                | 48699  |
| 指标层：过去 7 天实测，每天“交易员×窗口”抓取尝试（只含有抓取契约的 18 个来源） | 18953  |
| 指标层：按规格“在榜全员每天一次”估算，每天请求数                               | 721246 |
| 指标层：按规格“前 200 每 6 小时”估算，额外每天请求数                           | 119223 |
| 在榜人数合计（各来源取人数最多的窗口；不含已停抓的 hyperliquid）               | 97412  |

### 名单层页数最多的来源（过去 7 天日均）

| 来源            | 每天尝试 | 每天页数 |
| --------------- | -------- | -------- |
| bybit_mt5       | 17.4     | 27966    |
| binance_futures | 18.0     | 6799     |
| okx_web3_solana | 16.3     | 2688     |
| bybit_copytrade | 17.1     | 2140     |
| bingx_futures   | 23.3     | 2071     |
| bitget_spot     | 17.0     | 1626     |
| gate_futures    | 21.0     | 1143     |
| gate_cfd        | 23.1     | 919      |

### 指标层按规格频率的逐来源估算

“单会话每天上限”= 86,400 秒 ÷ 该来源登记的请求间隔；超过 100% 表示一个会话按现在的间隔跑不完。

| 来源                | 在榜人数 | 每人请求数 | 全员每天一次 | 前200加抓 | 名单层每天页数 | 合计   | 单会话每天上限 | 占上限 |
| ------------------- | -------- | ---------- | ------------ | --------- | -------------- | ------ | -------------- | ------ |
| bybit_mt5           | 32998    | 5          | 164990       | 3000      | 27966          | 195956 | 86400          | 227%   |
| mexc_futures        | 6659     | 21         | 139839       | 12600     | 362            | 152801 | 34560          | 442%   |
| binance_futures     | 13740    | 10         | 137400       | 6000      | 6799           | 150199 | 34560          | 435%   |
| btcc_futures        | 1905     | 18         | 34290        | 10800     | 224            | 45314  | 34560          | 131%   |
| bitget_spot         | 5405     | 7          | 37835        | 4200      | 1626           | 43661  | 34560          | 126%   |
| bybit_copytrade     | 7003     | 5          | 35015        | 3000      | 2140           | 40155  | 34560          | 116%   |
| gmx                 | 4998     | 6          | 29988        | 3600      | 14             | 33602  | 34560          | 97%    |
| bitunix_futures     | 4878     | 6          | 29268        | 3600      | 411            | 33279  | 34560          | 96%    |
| binance_spot        | 2419     | 10         | 24190        | 6000      | 364            | 30554  | 34560          | 88%    |
| toobit_futures      | 2797     | 7          | 19579        | 4200      | 14             | 23793  | 57600          | 41%    |
| okx_web3_solana     | 4663     | 3          | 13989        | 1800      | 2688           | 18477  | 34560          | 53%    |
| xt_futures          | 1978     | 7          | 13846        | 4200      | 14             | 18060  | 34560          | 52%    |
| bitget_futures      | 1186     | 7          | 8302         | 4200      | 571            | 13073  | 34560          | 38%    |
| gate_futures        | 976      | 7          | 6832         | 4200      | 1143           | 12175  | 34560          | 35%    |
| blofin_futures      | 321      | 12         | 3852         | 7200      | 355            | 11407  | 34560          | 33%    |
| lbank_futures       | 180      | 12         | 2160         | 6480      | 147            | 8787   | 34560          | 25%    |
| gate_cfd            | 518      | 7          | 3626         | 4200      | 919            | 8745   | 34560          | 25%    |
| htx_spot            | 1367     | 4          | 5468         | 2400      | 130            | 7998   | 34560          | 23%    |
| blofin_spot         | 156      | 12         | 1872         | 5616      | 161            | 7649   | 34560          | 22%    |
| kucoin_futures      | 155      | 12         | 1860         | 5580      | 14             | 7454   | 34560          | 22%    |
| phemex_futures      | 223      | 8          | 1784         | 4800      | 79             | 6663   | 34560          | 19%    |
| htx_futures         | 543      | 4          | 2172         | 2400      | 85             | 4657   | 34560          | 13%    |
| okx_futures         | 153      | 7          | 1071         | 3213      | 57             | 4341   | 34560          | 13%    |
| bitget_cfd          | 210      | 4          | 840          | 2400      | 100            | 3340   | 34560          | 10%    |
| okx_spot            | 116      | 7          | 812          | 2436      | 43             | 3291   | 34560          | 10%    |
| bingx_futures       | 1111     | 0          | 0            | 0         | 2071           | 2071   | 86400          | 2%     |
| bitget_bots_futures | 200      | 1          | 200          | 600       | 47             | 847    | 34560          | 2%     |
| bitget_bots_spot    | 141      | 1          | 141          | 423       | 35             | 599    | 34560          | 2%     |
| gtrade              | 25       | 1          | 25           | 75        | 14             | 114    | 34560          | 0%     |
| binance_web3_bsc    | 226      | 0          | 0            | 0         | 102            | 102    | 34560          | 0%     |
| bitfinex            | 162      | 0          | 0            | 0         | 4              | 4      | 34560          | 0%     |
