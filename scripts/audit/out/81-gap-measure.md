## 差距分析测量

测量时间：2026-12-18T04:49:01.621Z。

### A. 来源登记

| slug                | product_type | kind  | status              | serving_mode | 原生    | 派生  | 预期人数 | 每页   | 翻页      | 榜单间隔 | 主页间隔 | 持仓间隔 | 主页前n | 持仓前n | 出口   | 间隔毫秒 | 公开名              | 序列回填前n |
| ------------------- | ------------ | ----- | ------------------- | ------------ | ------- | ----- | -------- | ------ | --------- | -------- | -------- | -------- | ------- | ------- | ------ | -------- | ------------------- | ----------- |
| binance_futures     | futures      | human | active              | serving      | 7,30,90 |       | 9640     | 30     | numeric   | 05:00:00 | 19:28:42 | 02:00:00 | 300     | 100     | local  | 2500     | binance_futures     | 3000        |
| binance_spot        | spot         | human | active              | serving      | 7,30,90 |       | 2520     | 100    | numeric   | 05:00:00 | 18:11:52 | 02:00:00 | 300     | 100     | local  | 2500     | binance_spot        | 3000        |
| binance_web3_bsc    | onchain      | human | active              | serving      | 7,30,90 |       | 781      | 25     | numeric   | 05:00:00 | 19:08:42 | 02:00:00 | 0       | 0       | local  | 2500     | binance_web3        | —           |
| bingx_futures       | futures      | human | active              | serving      | 7,30,90 |       | 1012     | 12     | numeric   | 05:00:00 | 18:24:05 | 02:00:00 | 300     | 100     | local  | 1000     | bingx               | —           |
| bingx_spot          | spot         | human | blocked_pending_vps | shadow       | 7,30,90 |       | 72       | 12     | numeric   | 05:00:00 | 18:00:00 | 02:00:00 | 300     | 100     | local  | 2500     | bingx_spot          | —           |
| bitfinex            | futures      | human | active              | shadow       | 7,30    |       | 211      | 2500   | numeric   | 12:00:00 | 19:01:31 | 02:00:00 | 0       | 0       | local  | 2500     | bitfinex            | —           |
| bitget_bots_futures | futures      | bot   | active              | serving      | 30      | 7     | 180      | 20     | numeric   | 05:00:00 | 19:16:34 | 02:00:00 | 300     | 100     | local  | 2500     | bitget_bots_futures | 3000        |
| bitget_bots_spot    | spot         | bot   | active              | serving      | 30      | 7     | 184      | 20     | numeric   | 05:00:00 | 19:15:50 | 02:00:00 | 300     | 100     | local  | 2500     | bitget_bots_spot    | 3000        |
| bitget_cfd          | cfd          | human | active              | serving      | 7,30,90 |       | 210      | 50     | numeric   | 02:00:00 | 18:46:51 | 02:00:00 | 300     | 100     | local  | 2500     | bitget_cfd          | 3000        |
| bitget_futures      | futures      | human | active              | serving      | 7,30,90 |       | 1860     | 30     | numeric   | 05:00:00 | 18:47:33 | 02:00:00 | 300     | 100     | local  | 2500     | bitget_futures      | 3000        |
| bitget_spot         | spot         | human | active              | serving      | 7,30,90 |       | 5550     | 50     | numeric   | 05:00:00 | 18:42:12 | 02:00:00 | 300     | 100     | local  | 2500     | bitget_spot         | 3000        |
| bitmart_futures     | futures      | mixed | active              | serving      | 7,30,90 |       | 21       | 20     | numeric   | 05:00:00 | 18:46:31 | 02:00:00 | 300     | 100     | vps_sg | 2500     | bitmart_futures     | 3000        |
| bitunix_futures     | futures      | human | active              | serving      | 7,30,90 |       | 4005     | 200    | numeric   | 05:00:00 | 18:56:42 | 02:00:00 | 300     | 100     | local  | 2500     | bitunix             | 3000        |
| blofin_futures      | futures      | mixed | active              | serving      | 7,30,90 |       | 1656     | 20     | numeric   | 02:00:00 | 18:08:51 | 02:00:00 | 300     | 0       | local  | 2500     | blofin              | 3000        |
| blofin_spot         | spot         | human | active              | serving      | 7,30,90 |       | 84       | 20     | numeric   | 02:00:00 | 18:50:26 | 02:00:00 | 300     | 0       | local  | 2500     | blofin_spot         | 3000        |
| btcc_futures        | futures      | human | active              | serving      | 30      | 7,90  | 1564     | 20     | numeric   | 05:00:00 | 19:07:27 | 02:00:00 | 300     | 100     | local  | 2500     | btcc                | 3000        |
| bybit_copytrade     | futures      | mixed | active              | serving      | 7,30,90 |       | 8800     | 50     | numeric   | 05:00:00 | 18:09:33 | 02:00:00 | 300     | 100     | local  | 2500     | bybit               | 3000        |
| bybit_mt5           | cfd          | human | active              | serving      | 7,30,90 |       | 29424    | 16     | numeric   | 05:00:00 | 18:11:31 | 02:00:00 | 300     | 100     | local  | 1000     | bybit_mt5           | 3000        |
| coinex_futures      | futures      | human | inactive            | shadow       | 7,30,90 |       | 192      | 100    | numeric   | 05:00:00 | 18:00:00 | 02:00:00 | 300     | 100     | local  | 2500     | coinex              | —           |
| gate_cfd            | cfd          | human | active              | serving      | 7,30,90 |       | 472      | 12     | numeric   | 02:00:00 | 18:36:09 | 02:00:00 | 300     | 0       | local  | 2500     | gate_cfd            | 3000        |
| gate_futures        | futures      | human | active              | serving      | 7,30,90 |       | 1097     | 12     | numeric   | 05:00:00 | 19:11:06 | 02:00:00 | 300     | 100     | local  | 2500     | gateio              | 3000        |
| gmx                 | onchain      | human | active              | serving      | 7,30,90 |       | —        | 50000  | numeric   | 05:00:00 | 18:47:58 | 02:00:00 | 300     | 100     | local  | 2500     | gmx                 | 3000        |
| gtrade              | onchain      | human | active              | serving      | 7,30,90 |       | 25       | 1000   | numeric   | 05:00:00 | 18:30:27 | 02:00:00 | 300     | 100     | local  | 2500     | gtrade              | —           |
| htx_futures         | futures      | human | active              | serving      | 90      |       | 532      | 50     | numeric   | 02:00:00 | 18:54:26 | 02:00:00 | 300     | 100     | local  | 2500     | htx_futures         | 3000        |
| htx_spot            | spot         | human | active              | serving      | 90      |       | 538      | 50     | numeric   | 05:00:00 | 19:12:17 | 02:00:00 | 300     | 100     | local  | 2500     | htx_spot            | 3000        |
| hyperliquid         | onchain      | human | inactive            | serving      | 7,30    | 90    | 10000    | 250000 | numeric   | 06:00:00 | 18:07:41 | 02:00:00 | 500     | 100     | local  | 1100     | hyperliquid         | 3000        |
| kucoin_futures      | futures      | mixed | active              | serving      | 30      |       | 713      | 100    | numeric   | 02:00:00 | 18:48:47 | 02:00:00 | 300     | 100     | local  | 2500     | kucoin              | 3000        |
| lbank_futures       | futures      | human | active              | serving      | 7,30    |       | 189      | 20     | numeric   | 02:00:00 | 18:06:50 | 02:00:00 | 300     | 100     | local  | 2500     | lbank               | 3000        |
| mexc_futures        | futures      | mixed | active              | serving      | 7       | 30,90 | 7660     | 100    | numeric   | 05:00:00 | 18:15:52 | 02:00:00 | 300     | 100     | local  | 2500     | mexc                | 3000        |
| okx_futures         | futures      | human | active              | serving      | 90      | 7,30  | 355      | 20     | numeric   | 02:00:00 | 18:21:14 | 02:00:00 | 400     | 100     | local  | 2500     | okx_futures         | 3000        |
| okx_spot            | spot         | human | active              | serving      | 90      | 7,30  | 248      | 20     | numeric   | 02:00:00 | 18:42:16 | 02:00:00 | 400     | 100     | local  | 2500     | okx_spot            | 3000        |
| okx_web3_solana     | onchain      | human | active              | serving      | 7,30,90 |       | 7309     | 20     | numeric   | 05:00:00 | 18:48:01 | 02:00:00 | 300     | 100     | local  | 2500     | okx_web3_solana     | 3000        |
| phemex_futures      | futures      | mixed | active              | serving      | 30,90   |       | —        | 50     | numeric   | 02:00:00 | 18:42:43 | 02:00:00 | 300     | 100     | local  | 2500     | phemex              | 3000        |
| toobit_futures      | futures      | human | active              | serving      | 7,30,90 |       | 1587     | 5000   | numeric   | 05:00:00 | 18:15:15 | 02:00:00 | 300     | 100     | local  | 1500     | toobit_futures      | 3000        |
| xt_futures          | futures      | human | active              | serving      | 7,30,90 |       | 1873     | 5000   | numeric   | 05:00:00 | 18:25:08 | 02:00:00 | 300     | 100     | local  | 2500     | xt                  | 3000        |
| xt_spot             | spot         | human | inactive            | shadow       | 7,30,90 |       | 46       | 10     | next_prev | 05:00:00 | 18:53:11 | 02:00:00 | 300     | 100     | local  | 2500     | xt_spot             | 3000        |

### B. 最近一次通过核对的原生榜单抓取

| slug                | 窗口 | 抓取时间                 | 抓到人数 | 预期人数 | 基线  |
| ------------------- | ---- | ------------------------ | -------- | -------- | ----- |
| binance_futures     | 7    | 2026-12-18T00:51:05.832Z | 13740    | 9640     | 13628 |
| binance_futures     | 30   | 2026-12-18T02:07:26.843Z | 13712    | 9640     | 13728 |
| binance_futures     | 90   | 2026-12-18T03:11:52.121Z | 13646    | 9640     | 13688 |
| binance_spot        | 7    | 2026-12-18T00:03:44.377Z | 2419     | 2520     | 2421  |
| binance_spot        | 30   | 2026-12-18T00:05:14.506Z | 2419     | 2520     | 2421  |
| binance_spot        | 90   | 2026-12-18T00:06:43.060Z | 2419     | 2520     | 2420  |
| binance_web3_bsc    | 7    | 2026-12-18T00:02:42.456Z | 87       | 781      | 89    |
| binance_web3_bsc    | 30   | 2026-12-18T00:03:04.952Z | 125      | 781      | 135   |
| binance_web3_bsc    | 90   | 2026-12-18T00:03:41.524Z | 226      | 781      | 224   |
| bingx_futures       | 7    | 2026-12-17T23:57:51.013Z | 1111     | 1012     | 1092  |
| bingx_futures       | 30   | 2026-12-18T00:00:41.487Z | 1111     | 1012     | 1090  |
| bingx_futures       | 90   | 2026-12-18T00:03:13.687Z | 1111     | 1012     | 1090  |
| bitfinex            | 7    | 2026-12-17T21:20:08.286Z | 162      | 211      | 164   |
| bitfinex            | 30   | 2026-12-17T21:20:17.423Z | 162      | 211      | 163   |
| bitget_bots_futures | 30   | 2026-12-18T00:02:23.547Z | 200      | 180      | 200   |
| bitget_bots_spot    | 30   | 2026-12-18T00:02:25.754Z | 141      | 184      | 146   |
| bitget_cfd          | 7    | 2026-12-18T03:10:22.188Z | 209      | 210      | 207   |
| bitget_cfd          | 30   | 2026-12-18T03:10:38.421Z | 210      | 210      | 212   |
| bitget_cfd          | 90   | 2026-12-18T03:10:53.298Z | 208      | 210      | 209   |
| bitget_futures      | 7    | 2026-12-17T23:57:10.020Z | 895      | 1860     | 882   |
| bitget_futures      | 30   | 2026-12-17T23:59:16.186Z | 1012     | 1860     | 1001  |
| bitget_futures      | 90   | 2026-12-18T00:01:41.756Z | 1186     | 1860     | 1174  |
| bitget_spot         | 7    | 2026-12-18T00:08:17.950Z | 5404     | 5550     | 5403  |
| bitget_spot         | 30   | 2026-12-18T00:51:54.808Z | 5405     | 5550     | 5403  |
| bitget_spot         | 90   | 2026-12-18T00:38:34.725Z | 5403     | 5550     | 5404  |
| bitunix_futures     | 7    | 2026-12-18T00:04:03.572Z | 4878     | 4005     | 4873  |
| bitunix_futures     | 30   | 2026-12-18T00:06:03.959Z | 4878     | 4005     | 4873  |
| bitunix_futures     | 90   | 2026-12-18T00:08:23.003Z | 4878     | 4005     | 4873  |
| blofin_futures      | 7    | 2026-12-18T03:10:57.586Z | 321      | 1656     | 321   |
| blofin_futures      | 30   | 2026-12-18T03:12:13.941Z | 321      | 1656     | 321   |
| blofin_futures      | 90   | 2026-12-18T03:13:11.495Z | 321      | 1656     | 321   |
| blofin_spot         | 7    | 2026-12-18T03:10:26.173Z | 131      | 84       | 131   |
| blofin_spot         | 30   | 2026-12-18T03:10:52.417Z | 150      | 84       | 150   |
| blofin_spot         | 90   | 2026-12-18T03:11:20.509Z | 156      | 84       | 156   |
| btcc_futures        | 30   | 2026-12-14T06:03:54.140Z | 1905     | 1564     | 1906  |
| bybit_copytrade     | 7    | 2026-12-18T00:34:32.807Z | 7003     | 8800     | 6997  |
| bybit_copytrade     | 30   | 2026-12-18T00:42:35.062Z | 7003     | 8800     | 6997  |
| bybit_copytrade     | 90   | 2026-12-18T00:50:32.853Z | 7003     | 8800     | 6997  |
| bybit_mt5           | 7    | 2026-12-18T03:11:00.767Z | 32998    | 29424    | 32988 |
| bybit_mt5           | 30   | 2026-12-18T03:56:15.019Z | 32998    | 29424    | 32989 |
| bybit_mt5           | 90   | 2026-12-17T21:27:15.078Z | 32998    | 29424    | 32988 |
| gate_cfd            | 7    | 2026-12-18T03:13:37.934Z | 518      | 472      | 520   |
| gate_cfd            | 30   | 2026-12-18T03:15:55.203Z | 518      | 472      | 522   |
| gate_cfd            | 90   | 2026-12-18T03:18:08.378Z | 518      | 472      | 522   |
| gate_futures        | 7    | 2026-12-18T00:31:08.083Z | 976      | 1097     | 908   |
| gate_futures        | 30   | 2026-12-17T23:58:11.852Z | 707      | 1097     | 705   |
| gate_futures        | 90   | 2026-12-18T00:10:33.636Z | 603      | 1097     | 600   |
| gmx                 | 7    | 2026-12-17T23:57:07.476Z | 1915     | —        | 1915  |
| gmx                 | 30   | 2026-12-17T23:57:22.463Z | 3307     | —        | 3307  |
| gmx                 | 90   | 2026-12-17T23:57:37.917Z | 4998     | —        | 4998  |
| gtrade              | 7    | 2026-12-17T23:55:15.494Z | 25       | 25       | 25    |
| gtrade              | 30   | 2026-12-17T23:55:22.728Z | 25       | 25       | 25    |
| gtrade              | 90   | 2026-12-17T23:55:28.473Z | 25       | 25       | 25    |
| htx_futures         | 90   | 2026-12-18T03:12:43.115Z | 543      | 532      | 541   |
| htx_spot            | 90   | 2026-12-17T23:55:02.607Z | 1367     | 538      | 1364  |
| hyperliquid         | 30   | 2026-11-30T17:00:41.522Z | 47106    | 10000    | 47165 |
| kucoin_futures      | 30   | 2026-12-18T01:29:30.753Z | 155      | 713      | 157   |
| lbank_futures       | 7    | 2026-12-18T03:13:42.538Z | 180      | 189      | 185   |
| lbank_futures       | 30   | 2026-12-18T03:14:10.966Z | 180      | 189      | 185   |
| mexc_futures        | 7    | 2026-12-18T00:01:47.202Z | 6659     | 7660     | 6435  |
| okx_futures         | 90   | 2026-12-18T03:13:47.345Z | 153      | 355      | 159   |
| okx_spot            | 90   | 2026-12-18T03:14:08.985Z | 116      | 248      | 116   |
| okx_web3_solana     | 7    | 2026-12-18T00:33:26.123Z | 2464     | 7309     | 2424  |
| okx_web3_solana     | 30   | 2026-12-18T00:12:58.804Z | 3383     | 7309     | 3232  |
| okx_web3_solana     | 90   | 2026-12-18T00:45:51.760Z | 4663     | 7309     | 4554  |
| phemex_futures      | 30   | 2026-12-18T03:14:27.011Z | 223      | —        | 227   |
| phemex_futures      | 90   | 2026-12-18T03:14:41.891Z | 223      | —        | 227   |
| toobit_futures      | 7    | 2026-12-17T23:53:14.477Z | 2797     | 1587     | 2786  |
| toobit_futures      | 30   | 2026-12-17T23:53:45.699Z | 2797     | 1587     | 2786  |
| toobit_futures      | 90   | 2026-12-17T23:54:26.987Z | 2797     | 1587     | 2786  |
| xt_futures          | 7    | 2026-12-17T23:53:15.705Z | 1978     | 1873     | 1979  |
| xt_futures          | 30   | 2026-12-17T23:53:46.963Z | 1978     | 1873     | 1979  |
| xt_futures          | 90   | 2026-12-17T23:54:17.379Z | 1978     | 1873     | 1979  |

### B2. 最近一次有终态的榜单抓取的翻页情况

| slug                | 窗口 | 开始                     | 终态     | 停止原因                    | 交易所报的总数 | 看到  | 接受  | 拒绝 | 去重 | 页数 | 交易所报的页数 | 调用方限量 | 安全限量 |
| ------------------- | ---- | ------------------------ | -------- | --------------------------- | -------------- | ----- | ----- | ---- | ---- | ---- | -------------- | ---------- | -------- |
| binance_futures     | 7    | 2026-12-18T00:26:53.011Z | unknown  | short_page                  | —              | 13746 | 13740 | 0    | 6    | 459  | —              | false      | false    |
| binance_futures     | 30   | 2026-12-18T01:43:27.300Z | unknown  | short_page                  | —              | 13746 | 13712 | 0    | 34   | 459  | —              | false      | false    |
| binance_futures     | 90   | 2026-12-18T02:47:59.053Z | unknown  | short_page                  | —              | 13749 | 13646 | 0    | 103  | 459  | —              | false      | false    |
| binance_spot        | 7    | 2026-12-18T00:02:24.954Z | complete | reported_population_reached | 2419           | 2419  | 2419  | 0    | 0    | 25   | —              | false      | false    |
| binance_spot        | 30   | 2026-12-18T00:03:55.058Z | complete | reported_population_reached | 2419           | 2419  | 2419  | 0    | 0    | 25   | —              | false      | false    |
| binance_spot        | 90   | 2026-12-18T00:05:24.078Z | complete | reported_population_reached | 2419           | 2419  | 2419  | 0    | 0    | 25   | —              | false      | false    |
| binance_web3_bsc    | 7    | 2026-12-18T00:02:26.919Z | unknown  | reported_page_count_reached | —              | 87    | 87    | 0    | 0    | 4    | 4              | false      | false    |
| binance_web3_bsc    | 30   | 2026-12-18T00:02:44.988Z | unknown  | reported_page_count_reached | —              | 125   | 125   | 0    | 0    | 6    | 6              | false      | false    |
| binance_web3_bsc    | 90   | 2026-12-18T00:03:09.284Z | unknown  | reported_page_count_reached | —              | 226   | 226   | 0    | 0    | 10   | 10             | false      | false    |
| bingx_futures       | 7    | 2026-12-17T23:55:30.195Z | unknown  | empty_page                  | —              | 1111  | 1111  | 0    | 0    | 102  | —              | false      | false    |
| bingx_futures       | 30   | 2026-12-17T23:57:57.636Z | unknown  | empty_page                  | —              | 1111  | 1111  | 0    | 0    | 102  | —              | false      | false    |
| bingx_futures       | 90   | 2026-12-18T00:00:47.923Z | unknown  | empty_page                  | —              | 1111  | 1111  | 0    | 0    | 102  | —              | false      | false    |
| bitfinex            | 7    | 2026-12-17T21:20:01.780Z | unknown  | short_page                  | —              | 179   | 162   | 0    | 17   | 1    | —              | false      | false    |
| bitfinex            | 30   | 2026-12-17T21:20:10.051Z | unknown  | short_page                  | —              | 179   | 162   | 0    | 17   | 1    | —              | false      | false    |
| bitget_bots_futures | 30   | 2026-12-18T00:01:45.196Z | complete | reported_population_reached | 200            | 200   | 200   | 0    | 0    | 10   | —              | false      | false    |
| bitget_bots_spot    | 30   | 2026-12-18T00:01:57.454Z | complete | reported_population_reached | 141            | 141   | 141   | 0    | 0    | 8    | —              | false      | false    |
| bitget_cfd          | 7    | 2026-12-18T03:10:06.304Z | unknown  | short_page                  | —              | 212   | 209   | 0    | 3    | 5    | —              | false      | false    |
| bitget_cfd          | 30   | 2026-12-18T03:10:24.473Z | unknown  | short_page                  | —              | 213   | 210   | 0    | 3    | 5    | —              | false      | false    |
| bitget_cfd          | 90   | 2026-12-18T03:10:40.456Z | unknown  | short_page                  | —              | 210   | 208   | 0    | 2    | 5    | —              | false      | false    |
| bitget_futures      | 7    | 2026-12-17T23:55:18.416Z | unknown  | cursor_exhausted            | —              | 930   | 895   | 0    | 35   | 31   | —              | false      | false    |
| bitget_futures      | 30   | 2026-12-17T23:57:12.637Z | unknown  | cursor_exhausted            | —              | 1050  | 1012  | 0    | 38   | 35   | —              | false      | false    |
| bitget_futures      | 90   | 2026-12-17T23:59:18.532Z | unknown  | cursor_exhausted            | —              | 1200  | 1186  | 0    | 14   | 40   | —              | false      | false    |
| bitget_spot         | 7    | 2026-12-18T00:02:35.719Z | unknown  | short_page                  | —              | 5406  | 5404  | 0    | 2    | 109  | —              | false      | false    |
| bitget_spot         | 30   | 2026-12-18T00:46:09.848Z | unknown  | short_page                  | —              | 5407  | 5405  | 0    | 2    | 109  | —              | false      | false    |
| bitget_spot         | 90   | 2026-12-18T00:32:57.921Z | unknown  | short_page                  | —              | 5406  | 5403  | 0    | 3    | 109  | —              | false      | false    |
| bitunix_futures     | 7    | 2026-12-18T00:02:45.765Z | unknown  | short_page                  | —              | 4878  | 4878  | 0    | 0    | 25   | —              | false      | false    |
| bitunix_futures     | 30   | 2026-12-18T00:04:48.848Z | unknown  | short_page                  | —              | 4878  | 4878  | 0    | 0    | 25   | —              | false      | false    |
| bitunix_futures     | 90   | 2026-12-18T00:07:08.124Z | unknown  | short_page                  | —              | 4878  | 4878  | 0    | 0    | 25   | —              | false      | false    |
| blofin_futures      | 7    | 2026-12-18T03:10:06.294Z | complete | reported_population_reached | 321            | 321   | 321   | 0    | 0    | 17   | 17             | false      | false    |
| blofin_futures      | 30   | 2026-12-18T03:11:04.757Z | complete | reported_population_reached | 321            | 321   | 321   | 0    | 0    | 17   | 17             | false      | false    |
| blofin_futures      | 90   | 2026-12-18T03:12:21.236Z | complete | reported_population_reached | 321            | 321   | 321   | 0    | 0    | 17   | 17             | false      | false    |
| blofin_spot         | 7    | 2026-12-18T03:10:06.403Z | complete | reported_population_reached | 131            | 131   | 131   | 0    | 0    | 7    | 7              | false      | false    |
| blofin_spot         | 30   | 2026-12-18T03:10:29.076Z | complete | reported_population_reached | 150            | 150   | 150   | 0    | 0    | 8    | 8              | false      | false    |
| blofin_spot         | 90   | 2026-12-18T03:10:56.416Z | complete | reported_population_reached | 156            | 156   | 156   | 0    | 0    | 8    | 8              | false      | false    |
| btcc_futures        | 30   | 2026-12-18T00:04:23.832Z | unknown  | unknown                     | —              | 0     | 0     | 0    | 0    | 0    | —              | false      | false    |
| bybit_copytrade     | 7    | 2026-12-18T00:27:05.619Z | complete | reported_population_reached | 7003           | 7003  | 7003  | 0    | 0    | 141  | 141            | false      | false    |
| bybit_copytrade     | 30   | 2026-12-18T00:35:12.012Z | complete | reported_population_reached | 7003           | 7003  | 7003  | 0    | 0    | 141  | 141            | false      | false    |
| bybit_copytrade     | 90   | 2026-12-18T00:43:09.932Z | complete | reported_population_reached | 7003           | 7003  | 7003  | 0    | 0    | 141  | 141            | false      | false    |
| bybit_mt5           | 7    | 2026-12-18T02:27:21.210Z | unknown  | short_page                  | —              | 32998 | 32998 | 0    | 0    | 2063 | —              | false      | false    |
| bybit_mt5           | 30   | 2026-12-18T03:13:19.770Z | unknown  | short_page                  | —              | 32998 | 32998 | 0    | 0    | 2063 | —              | false      | false    |
| bybit_mt5           | 90   | 2026-12-17T20:44:11.525Z | unknown  | short_page                  | —              | 32998 | 32998 | 0    | 0    | 2063 | —              | false      | false    |
| gate_cfd            | 7    | 2026-12-18T03:10:55.873Z | unknown  | short_page                  | —              | 518   | 518   | 0    | 0    | 44   | —              | false      | false    |
| gate_cfd            | 30   | 2026-12-18T03:13:41.400Z | unknown  | short_page                  | —              | 518   | 518   | 0    | 0    | 44   | —              | false      | false    |
| gate_cfd            | 90   | 2026-12-18T03:15:58.591Z | unknown  | short_page                  | —              | 518   | 518   | 0    | 0    | 44   | —              | false      | false    |
| gate_futures        | 7    | 2026-12-18T00:26:51.895Z | unknown  | short_page                  | —              | 976   | 976   | 0    | 0    | 82   | —              | false      | false    |
| gate_futures        | 30   | 2026-12-17T23:55:04.825Z | unknown  | short_page                  | —              | 707   | 707   | 0    | 0    | 59   | —              | false      | false    |
| gate_futures        | 90   | 2026-12-18T00:07:45.677Z | unknown  | short_page                  | —              | 603   | 603   | 0    | 0    | 51   | —              | false      | false    |
| gmx                 | 7    | 2026-12-17T23:57:02.279Z | unknown  | short_page                  | —              | 1915  | 1915  | 0    | 0    | 1    | —              | false      | false    |
| gmx                 | 30   | 2026-12-17T23:57:16.643Z | unknown  | short_page                  | —              | 3307  | 3307  | 0    | 0    | 1    | —              | false      | false    |
| gmx                 | 90   | 2026-12-17T23:57:32.979Z | unknown  | short_page                  | —              | 4998  | 4998  | 0    | 0    | 1    | —              | false      | false    |
| gtrade              | 7    | 2026-12-17T23:55:11.447Z | unknown  | short_page                  | —              | 25    | 25    | 0    | 0    | 1    | —              | false      | false    |
| gtrade              | 30   | 2026-12-17T23:55:17.040Z | unknown  | short_page                  | —              | 25    | 25    | 0    | 0    | 1    | —              | false      | false    |
| gtrade              | 90   | 2026-12-17T23:55:24.174Z | unknown  | short_page                  | —              | 25    | 25    | 0    | 0    | 1    | —              | false      | false    |
| htx_futures         | 90   | 2026-12-18T03:11:29.976Z | complete | reported_population_reached | 543            | 543   | 543   | 0    | 0    | 11   | —              | false      | false    |
| htx_spot            | 90   | 2026-12-17T23:53:13.108Z | complete | reported_population_reached | 1367           | 1367  | 1367  | 0    | 0    | 28   | —              | false      | false    |
| kucoin_futures      | 30   | 2026-12-18T03:12:48.022Z | complete | reported_population_reached | 140            | 140   | 140   | 0    | 0    | 2    | 2              | false      | false    |
| lbank_futures       | 7    | 2026-12-18T03:13:15.558Z | complete | reported_population_reached | 180            | 180   | 180   | 0    | 0    | 9    | 9              | false      | false    |
| lbank_futures       | 30   | 2026-12-18T03:13:45.106Z | complete | reported_population_reached | 180            | 180   | 180   | 0    | 0    | 9    | 9              | false      | false    |
| mexc_futures        | 7    | 2026-12-17T23:57:53.713Z | unknown  | short_page                  | —              | 6673  | 6659  | 0    | 14   | 67   | —              | false      | false    |
| okx_futures         | 90   | 2026-12-18T03:13:23.036Z | unknown  | reported_page_count_reached | —              | 153   | 153   | 0    | 0    | 8    | 8              | false      | false    |
| okx_spot            | 90   | 2026-12-18T03:13:51.780Z | unknown  | reported_page_count_reached | —              | 116   | 116   | 0    | 0    | 6    | 6              | false      | false    |
| okx_web3_solana     | 7    | 2026-12-18T00:26:53.491Z | unknown  | short_page                  | —              | 2473  | 2464  | 0    | 9    | 124  | —              | false      | false    |
| okx_web3_solana     | 30   | 2026-12-18T00:04:00.295Z | unknown  | short_page                  | —              | 3383  | 3383  | 0    | 0    | 170  | —              | false      | false    |
| okx_web3_solana     | 90   | 2026-12-18T00:33:38.151Z | unknown  | short_page                  | —              | 4665  | 4663  | 0    | 2    | 234  | —              | false      | false    |
| phemex_futures      | 30   | 2026-12-18T03:14:13.068Z | complete | reported_population_reached | 223            | 223   | 223   | 0    | 0    | 5    | —              | false      | false    |
| phemex_futures      | 90   | 2026-12-18T03:14:29.264Z | complete | reported_population_reached | 223            | 223   | 223   | 0    | 0    | 5    | —              | false      | false    |
| toobit_futures      | 7    | 2026-12-17T23:53:13.123Z | complete | reported_population_reached | 2797           | 2797  | 2797  | 0    | 0    | 1    | 1              | false      | false    |
| toobit_futures      | 30   | 2026-12-17T23:53:43.891Z | complete | reported_population_reached | 2797           | 2797  | 2797  | 0    | 0    | 1    | 1              | false      | false    |
| toobit_futures      | 90   | 2026-12-17T23:54:24.642Z | complete | reported_population_reached | 2797           | 2797  | 2797  | 0    | 0    | 1    | 1              | false      | false    |
| xt_futures          | 7    | 2026-12-17T23:53:13.045Z | complete | reported_population_reached | 1978           | 1978  | 1978  | 0    | 0    | 1    | —              | false      | false    |
| xt_futures          | 30   | 2026-12-17T23:53:44.436Z | complete | reported_population_reached | 1978           | 1978  | 1978  | 0    | 0    | 1    | —              | false      | false    |
| xt_futures          | 90   | 2026-12-17T23:54:14.474Z | complete | reported_population_reached | 1978           | 1978  | 1978  | 0    | 0    | 1    | —              | false      | false    |

### C. 主页指标各字段的非空人数（只算最近 7 天在榜单里出现过的交易员）

| slug                | 窗口 | 人数  | 7天内更新 | roi   | pnl   | 胜率  | 回撤  | sharpe | 盈利笔数 | 总笔数 | 跟单者收益 | 跟单人数 | aum   | 成交量 | 持仓时长 | 交易偏好 | 有主页证据 |
| ------------------- | ---- | ----- | --------- | ----- | ----- | ----- | ----- | ------ | -------- | ------ | ---------- | -------- | ----- | ------ | -------- | -------- | ---------- |
| binance_futures     | 7    | 15447 | 12723     | 15447 | 15447 | 15447 | 15446 | 3052   | 4415     | 4415   | 15447      | 15444    | 15439 | 0      | 0        | 4415     | 2267       |
| binance_futures     | 30   | 15470 | 12749     | 15470 | 15470 | 15470 | 15465 | 3053   | 4416     | 4408   | 15470      | 15467    | 15462 | 0      | 0        | 4416     | 2267       |
| binance_futures     | 90   | 15485 | 12759     | 15485 | 15485 | 15485 | 15477 | 3054   | 4417     | 4417   | 15485      | 15482    | 15477 | 0      | 0        | 4417     | 2271       |
| binance_spot        | 7    | 2484  | 248       | 2484  | 2484  | 2236  | 2484  | 1999   | 0        | 0      | 2484       | 2484     | 2484  | 0      | 0        | 2236     | 0          |
| binance_spot        | 30   | 2484  | 248       | 2484  | 2484  | 2236  | 2484  | 1999   | 0        | 0      | 2484       | 2484     | 2484  | 0      | 0        | 2236     | 0          |
| binance_spot        | 90   | 2483  | 247       | 2483  | 2483  | 2236  | 2483  | 1999   | 0        | 0      | 2483       | 2483     | 2483  | 0      | 0        | 2236     | 0          |
| binance_web3_bsc    | 7    | 354   | 148       | 354   | 354   | 354   | 0     | 0      | 0        | 0      | 0          | 0        | 116   | 353    | 0        | 0        | 0          |
| binance_web3_bsc    | 30   | 373   | 158       | 373   | 373   | 373   | 0     | 0      | 0        | 0      | 0          | 0        | 131   | 371    | 0        | 0        | 0          |
| binance_web3_bsc    | 90   | 367   | 191       | 367   | 367   | 367   | 0     | 0      | 0        | 0      | 0          | 0        | 147   | 367    | 0        | 0        | 0          |
| bingx_futures       | 7    | 1601  | 1546      | 1601  | 1601  | 1601  | 1601  | 1481   | 1601     | 1601   | 1601       | 1601     | 1601  | 0      | 0        | 0        | 0          |
| bingx_futures       | 30   | 1591  | 1537      | 1591  | 1591  | 1591  | 1591  | 1480   | 1591     | 1591   | 1591       | 1591     | 1591  | 0      | 0        | 0        | 0          |
| bingx_futures       | 90   | 1626  | 1571      | 1626  | 1626  | 1626  | 1626  | 1498   | 1626     | 1626   | 1626       | 1626     | 1626  | 0      | 0        | 0        | 0          |
| bitfinex            | 7    | 313   | 178       | 0     | 313   | 0     | 0     | 0      | 0        | 0      | 0          | 0        | 0     | 110    | 0        | 0        | 0          |
| bitfinex            | 30   | 312   | 131       | 0     | 312   | 0     | 0     | 0      | 0        | 0      | 0          | 0        | 0     | 123    | 0        | 0        | 0          |
| bitget_bots_futures | 0    | 365   | 358       | 365   | 365   | 0     | 0     | 0      | 0        | 0      | 365        | 365      | 365   | 0      | 0        | 0        | 0          |
| bitget_bots_futures | 7    | 365   | 358       | 365   | 365   | 0     | 0     | 0      | 0        | 0      | 0          | 0        | 0     | 0      | 0        | 0        | 295        |
| bitget_bots_futures | 30   | 420   | 413       | 365   | 365   | 0     | 383   | 0      | 0        | 0      | 0          | 0        | 0     | 0      | 0        | 0        | 365        |
| bitget_bots_spot    | 0    | 269   | 265       | 269   | 269   | 0     | 0     | 0      | 0        | 0      | 269        | 269      | 269   | 0      | 0        | 0        | 0          |
| bitget_bots_spot    | 7    | 269   | 265       | 269   | 269   | 0     | 0     | 0      | 0        | 0      | 0          | 0        | 0     | 0      | 0        | 0        | 222        |
| bitget_bots_spot    | 30   | 304   | 300       | 269   | 269   | 0     | 272   | 0      | 0        | 0      | 0          | 0        | 0     | 0      | 0        | 0        | 269        |
| bitget_cfd          | 7    | 437   | 420       | 437   | 437   | 414   | 413   | 0      | 418      | 418    | 418        | 437      | 386   | 0      | 1        | 1        | 417        |
| bitget_cfd          | 30   | 436   | 417       | 436   | 435   | 424   | 409   | 0      | 418      | 418    | 418        | 426      | 388   | 0      | 1        | 1        | 417        |
| bitget_cfd          | 90   | 436   | 417       | 436   | 435   | 435   | 413   | 0      | 418      | 418    | 418        | 424      | 387   | 0      | 1        | 1        | 417        |
| bitget_futures      | 7    | 1670  | 1315      | 1670  | 1670  | 1670  | 1650  | 0      | 1616     | 1616   | 1634       | 1664     | 1616  | 0      | 325      | 325      | 265        |
| bitget_futures      | 30   | 1669  | 1316      | 1669  | 1669  | 1669  | 1565  | 0      | 1617     | 1617   | 1635       | 1664     | 1617  | 0      | 325      | 325      | 265        |
| bitget_futures      | 90   | 1682  | 1329      | 1682  | 1682  | 1682  | 1570  | 0      | 1616     | 1616   | 1634       | 1677     | 1616  | 0      | 325      | 325      | 265        |
| bitget_spot         | 7    | 5419  | 3259      | 5419  | 5419  | 5419  | 2998  | 0      | 683      | 683    | 3000       | 5419     | 3000  | 0      | 683      | 3000     | 0          |
| bitget_spot         | 30   | 5419  | 3258      | 5419  | 5418  | 5419  | 2991  | 0      | 683      | 683    | 3000       | 5418     | 3000  | 0      | 683      | 3000     | 0          |
| bitget_spot         | 90   | 5419  | 3259      | 5419  | 5419  | 5419  | 2983  | 0      | 683      | 683    | 3000       | 5419     | 3000  | 0      | 683      | 3000     | 0          |
| bitunix_futures     | 7    | 5006  | 2091      | 5006  | 5006  | 676   | 5006  | 0      | 4254     | 4254   | 4254       | 5006     | 5006  | 0      | 0        | 4254     | 0          |
| bitunix_futures     | 30   | 5006  | 2077      | 5005  | 5005  | 997   | 5005  | 0      | 4254     | 4254   | 4254       | 5006     | 5005  | 0      | 0        | 4254     | 0          |
| bitunix_futures     | 90   | 5007  | 2070      | 5006  | 5006  | 1396  | 5006  | 0      | 4254     | 4254   | 4254       | 5007     | 5006  | 0      | 0        | 4254     | 0          |
| blofin_futures      | 7    | 330   | 329       | 330   | 330   | 48    | 120   | 330    | 330      | 330    | 0          | 330      | 319   | 330    | 0        | 47       | 321        |
| blofin_futures      | 30   | 330   | 329       | 330   | 330   | 112   | 176   | 330    | 330      | 330    | 0          | 330      | 319   | 330    | 0        | 112      | 321        |
| blofin_futures      | 90   | 330   | 329       | 330   | 330   | 210   | 262   | 330    | 330      | 330    | 0          | 330      | 319   | 330    | 0        | 210      | 321        |
| blofin_spot         | 7    | 157   | 157       | 157   | 157   | 5     | 136   | 157    | 157      | 157    | 0          | 132      | 132   | 0      | 0        | 5        | 157        |
| blofin_spot         | 30   | 157   | 157       | 157   | 157   | 7     | 132   | 157    | 157      | 157    | 0          | 151      | 151   | 0      | 0        | 7        | 157        |
| blofin_spot         | 90   | 157   | 157       | 157   | 157   | 18    | 133   | 157    | 157      | 157    | 0          | 157      | 157   | 0      | 0        | 19       | 157        |
| btcc_futures        | 7    | 1863  | 383       | 1863  | 1863  | 1635  | 1794  | 0      | 1863     | 1863   | 0          | 1863     | 1863  | 0      | 1863     | 488      | 438        |
| btcc_futures        | 30   | 1907  | 427       | 1907  | 1907  | 1907  | 1825  | 0      | 1863     | 1863   | 0          | 1907     | 1907  | 0      | 1863     | 522      | 319        |
| btcc_futures        | 90   | 1863  | 383       | 1863  | 1863  | 1692  | 1779  | 0      | 1863     | 1863   | 0          | 1863     | 1863  | 0      | 1863     | 628      | 438        |
| bybit_copytrade     | 7    | 7196  | 3644      | 7196  | 7196  | 7196  | 7196  | 5787   | 4030     | 4030   | 4030       | 7196     | 4030  | 0      | 4030     | 0        | 1027       |
| bybit_copytrade     | 30   | 7196  | 3887      | 7196  | 7196  | 7196  | 7196  | 6201   | 4030     | 4030   | 4030       | 7196     | 4030  | 0      | 4030     | 0        | 1031       |
| bybit_copytrade     | 90   | 7196  | 4286      | 7196  | 7196  | 7196  | 7194  | 6836   | 4029     | 4029   | 4029       | 7196     | 4029  | 0      | 4029     | 0        | 1038       |
| bybit_mt5           | 7    | 32998 | 27524     | 32998 | 32998 | 32998 | 32998 | 32998  | 7632     | 7632   | 7632       | 7632     | 7632  | 0      | 7632     | 0        | 0          |
| bybit_mt5           | 30   | 32998 | 27523     | 32998 | 32998 | 32998 | 32998 | 32998  | 7632     | 7632   | 7632       | 7632     | 7632  | 0      | 7632     | 0        | 0          |
| bybit_mt5           | 90   | 32998 | 27523     | 32998 | 32998 | 32998 | 32998 | 32998  | 7632     | 7632   | 7632       | 7632     | 7632  | 0      | 7632     | 0        | 0          |
| gate_cfd            | 7    | 861   | 822       | 861   | 861   | 861   | 0     | 861    | 851      | 851    | 851        | 861      | 861   | 0      | 0        | 0        | 0          |
| gate_cfd            | 30   | 861   | 822       | 861   | 861   | 861   | 0     | 861    | 851      | 851    | 851        | 861      | 861   | 0      | 0        | 0        | 0          |
| gate_cfd            | 90   | 862   | 823       | 862   | 862   | 862   | 0     | 862    | 851      | 851    | 851        | 862      | 862   | 0      | 0        | 0        | 0          |
| gate_futures        | 7    | 2464  | 1767      | 2464  | 2464  | 2323  | 2446  | 2451   | 2245     | 2245   | 2245       | 2463     | 2464  | 2245   | 0        | 1941     | 1401       |
| gate_futures        | 30   | 2350  | 1621      | 2350  | 2350  | 2250  | 2259  | 2327   | 2246     | 2246   | 2246       | 2316     | 2345  | 2246   | 0        | 2144     | 1402       |
| gate_futures        | 90   | 2331  | 1614      | 2331  | 2331  | 2290  | 2244  | 2305   | 2247     | 2247   | 2247       | 2308     | 2327  | 2247   | 0        | 2225     | 1398       |
| gmx                 | 7    | 3063  | 2188      | 2986  | 2986  | 2031  | 0     | 0      | 1041     | 2326   | 0          | 0        | 2986  | 1589   | 0        | 0        | 0          |
| gmx                 | 30   | 3923  | 3059      | 3882  | 3882  | 3080  | 0     | 0      | 1075     | 3421   | 0          | 0        | 3882  | 1767   | 0        | 0        | 0          |
| gmx                 | 90   | 5114  | 4495      | 5114  | 5114  | 4391  | 0     | 0      | 1211     | 5031   | 0          | 0        | 5114  | 2021   | 0        | 0        | 0          |
| gtrade              | 7    | 98    | 94        | 61    | 98    | 72    | 0     | 4      | 90       | 92     | 0          | 0        | 0     | 0      | 0        | 0        | 51         |
| gtrade              | 30   | 90    | 85        | 73    | 90    | 76    | 0     | 30     | 89       | 90     | 0          | 0        | 0     | 0      | 0        | 0        | 61         |
| gtrade              | 90   | 91    | 86        | 85    | 91    | 91    | 0     | 41     | 90       | 90     | 0          | 0        | 0     | 0      | 0        | 0        | 73         |
| htx_futures         | 7    | 11    | 0         | 11    | 11    | 11    | 11    | 0      | 11       | 11     | 11         | 11       | 11    | 0      | 11       | 11       | 0          |
| htx_futures         | 30   | 11    | 0         | 11    | 11    | 11    | 11    | 0      | 11       | 11     | 11         | 11       | 11    | 0      | 11       | 11       | 0          |
| htx_futures         | 90   | 626   | 619       | 626   | 626   | 626   | 381   | 0      | 623      | 623    | 623        | 626      | 626   | 0      | 623      | 608      | 0          |
| htx_spot            | 7    | 2     | 0         | 2     | 2     | 2     | 2     | 0      | 2        | 2      | 2          | 2        | 2     | 0      | 2        | 0        | 0          |
| htx_spot            | 30   | 2     | 0         | 2     | 2     | 2     | 2     | 0      | 2        | 2      | 2          | 2        | 2     | 0      | 2        | 0        | 0          |
| htx_spot            | 90   | 1367  | 899       | 1367  | 1367  | 1367  | 1367  | 0      | 1366     | 1366   | 1366       | 1367     | 1367  | 0      | 1366     | 72       | 0          |
| kucoin_futures      | 7    | 1     | 0         | 1     | 1     | 0     | 0     | 0      | 0        | 0      | 1          | 1        | 1     | 0      | 0        | 1        | 0          |
| kucoin_futures      | 30   | 328   | 315       | 328   | 328   | 0     | 0     | 0      | 0        | 0      | 299        | 328      | 328   | 0      | 0        | 299      | 0          |
| kucoin_futures      | 90   | 1     | 0         | 1     | 1     | 0     | 0     | 0      | 0        | 0      | 1          | 1        | 1     | 0      | 0        | 1        | 0          |
| lbank_futures       | 7    | 263   | 262       | 263   | 263   | 263   | 263   | 0      | 0        | 256    | 256        | 256      | 263   | 0      | 0        | 256      | 0          |
| lbank_futures       | 30   | 263   | 262       | 263   | 263   | 263   | 263   | 0      | 0        | 256    | 256        | 256      | 263   | 0      | 0        | 256      | 0          |
| mexc_futures        | 7    | 9232  | 7998      | 9232  | 9232  | 9232  | 9232  | 372    | 2205     | 2205   | 2205       | 9232     | 9232  | 0      | 2123     | 2205     | 0          |
| mexc_futures        | 30   | 2208  | 973       | 2208  | 2208  | 2208  | 2208  | 491    | 2208     | 2208   | 2208       | 2208     | 2208  | 0      | 2192     | 2208     | 1258       |
| mexc_futures        | 90   | 2209  | 973       | 2209  | 2209  | 2209  | 2209  | 614    | 2205     | 2209   | 2209       | 2209     | 2209  | 0      | 2197     | 2209     | 1103       |
| okx_futures         | 7    | 199   | 193       | 199   | 199   | 199   | 0     | 0      | 0        | 0      | 199        | 0        | 0     | 0      | 0        | 191      | 198        |
| okx_futures         | 30   | 199   | 193       | 199   | 199   | 199   | 0     | 0      | 0        | 0      | 199        | 0        | 0     | 0      | 0        | 191      | 198        |
| okx_futures         | 90   | 200   | 194       | 200   | 200   | 200   | 0     | 0      | 0        | 0      | 199        | 196      | 111   | 0      | 0        | 191      | 137        |
| okx_spot            | 7    | 132   | 127       | 132   | 132   | 132   | 0     | 0      | 0        | 0      | 132        | 0        | 0     | 0      | 0        | 81       | 131        |
| okx_spot            | 30   | 132   | 127       | 132   | 132   | 132   | 0     | 0      | 0        | 0      | 132        | 0        | 0     | 0      | 0        | 81       | 131        |
| okx_spot            | 90   | 135   | 130       | 135   | 135   | 135   | 0     | 0      | 0        | 0      | 132        | 135      | 135   | 0      | 0        | 81       | 80         |
| okx_web3_solana     | 7    | 10017 | 8057      | 10017 | 10017 | 10017 | 0     | 0      | 0        | 0      | 0          | 0        | 0     | 3650   | 0        | 0        | 0          |
| okx_web3_solana     | 30   | 11054 | 9193      | 11054 | 11054 | 11054 | 0     | 0      | 0        | 0      | 0          | 0        | 0     | 3652   | 0        | 0        | 0          |
| okx_web3_solana     | 90   | 13266 | 11851     | 13266 | 13266 | 13266 | 0     | 0      | 0        | 0      | 0          | 0        | 0     | 3652   | 0        | 0        | 0          |
| phemex_futures      | 30   | 276   | 272       | 276   | 276   | 276   | 276   | 0      | 269      | 273    | 273        | 276      | 276   | 273    | 273      | 267      | 236        |
| phemex_futures      | 90   | 276   | 272       | 276   | 276   | 276   | 276   | 0      | 273      | 273    | 273        | 276      | 276   | 273    | 273      | 267      | 236        |
| toobit_futures      | 7    | 2798  | 1521      | 2798  | 2798  | 2798  | 2788  | 2798   | 0        | 0      | 0          | 2798     | 2798  | 0      | 0        | 0        | 928        |
| toobit_futures      | 30   | 2798  | 1521      | 2798  | 2798  | 2798  | 2788  | 2798   | 0        | 0      | 0          | 2798     | 2798  | 0      | 0        | 0        | 935        |
| toobit_futures      | 90   | 2798  | 1521      | 2798  | 2798  | 2798  | 2788  | 2798   | 0        | 0      | 0          | 2798     | 2798  | 0      | 0        | 0        | 921        |
| xt_futures          | 7    | 1979  | 1080      | 1979  | 1979  | 1979  | 123   | 0      | 1976     | 1976   | 1976       | 1979     | 1979  | 0      | 86       | 81       | 375        |
| xt_futures          | 30   | 1979  | 1079      | 1979  | 1979  | 1979  | 178   | 0      | 1977     | 1977   | 1977       | 1979     | 1979  | 0      | 154      | 153      | 375        |
| xt_futures          | 90   | 1979  | 1079      | 1979  | 1979  | 1979  | 272   | 0      | 1977     | 1977   | 1977       | 1979     | 1979  | 0      | 260      | 256      | 375        |

### D. 明细表规模（统计信息估算）

| 表                    | 估算行数 | 占用    | 分区数 |
| --------------------- | -------- | ------- | ------ |
| leaderboard_entries   | 33167192 | 81 GB   | 17     |
| trader_series         | 14392998 | 4374 MB | 17     |
| order_records         | 3503345  | 2593 MB | 21     |
| copier_records        | 3194254  | 1685 MB | 52     |
| position_history      | 2798320  | 2668 MB | 13     |
| raw_objects           | 2606965  | 7028 MB | 1      |
| trader_stats          | 822390   | 570 MB  | 1      |
| traders               | 332724   | 194 MB  | 1      |
| transfer_history      | 267915   | 127 MB  | 42     |
| leaderboard_snapshots | 13025    | 14 MB   | 1      |
| positions_current     | 6891     | 38 MB   | 1      |

### D2. arena 里名字含 series / curve / history / daily 的表

| 表                                     | 类型 | 估算行数 |
| -------------------------------------- | ---- | -------- |
| first_party_snapshots                  | r    | -1       |
| metric_completeness_daily              | r    | 6840     |
| mv_source_capabilities                 | m    | 34       |
| mv_source_capabilities_legacy_20260703 | m    | 34       |
| position_history                       | p    | -1       |
| token_history_coverage_evidence        | r    | -1       |
| trader_history_continuation            | r    | 2145     |
| trader_series                          | p    | -1       |
| trader_series_quarantine               | r    | 404585   |
| trader_series_weekly                   | r    | 4622499  |
| transfer_history                       | p    | -1       |
| trust_scorecard_daily                  | r    | -1       |

### E. 最近 7 天每来源的榜单抓取尝试数和页数

| slug                | 尝试数 | 每天尝试 | 总页数 | 每天页数 | 失败 |
| ------------------- | ------ | -------- | ------ | -------- | ---- |
| binance_futures     | 126    | 18.0     | 47594  | 6799     | 9    |
| binance_spot        | 113    | 16.1     | 2550   | 364      | 9    |
| binance_web3_bsc    | 99     | 14.1     | 713    | 102      | 0    |
| bingx_futures       | 163    | 23.3     | 14494  | 2071     | 7    |
| bitfinex            | 28     | 4.0      | 28     | 4        | 0    |
| bitget_bots_futures | 34     | 4.9      | 330    | 47       | 0    |
| bitget_bots_spot    | 35     | 5.0      | 245    | 35       | 0    |
| bitget_cfd          | 159    | 22.7     | 702    | 100      | 9    |
| bitget_futures      | 110    | 15.7     | 3996   | 571      | 0    |
| bitget_spot         | 119    | 17.0     | 11385  | 1626     | 10   |
| bitunix_futures     | 125    | 17.9     | 2875   | 411      | 9    |
| blofin_futures      | 164    | 23.4     | 2486   | 355      | 9    |
| blofin_spot         | 157    | 22.4     | 1127   | 161      | 9    |
| btcc_futures        | 70     | 10.0     | 1569   | 224      | 2    |
| bybit_copytrade     | 120    | 17.1     | 14980  | 2140     | 9    |
| bybit_mt5           | 122    | 17.4     | 195765 | 27966    | 9    |
| gate_cfd            | 162    | 23.1     | 6433   | 919      | 9    |
| gate_futures        | 147    | 21.0     | 8000   | 1143     | 6    |
| gmx                 | 100    | 14.3     | 100    | 14       | 0    |
| gtrade              | 99     | 14.1     | 99     | 14       | 0    |
| htx_futures         | 59     | 8.4      | 595    | 85       | 3    |
| htx_spot            | 33     | 4.7      | 911    | 130      | 0    |
| kucoin_futures      | 53     | 7.6      | 95     | 14       | 3    |
| lbank_futures       | 112    | 16.0     | 1032   | 147      | 6    |
| mexc_futures        | 38     | 5.4      | 2532   | 362      | 0    |
| okx_futures         | 50     | 7.1      | 400    | 57       | 0    |
| okx_spot            | 50     | 7.1      | 300    | 43       | 0    |
| okx_web3_solana     | 114    | 16.3     | 18816  | 2688     | 0    |
| phemex_futures      | 116    | 16.6     | 550    | 79       | 6    |
| toobit_futures      | 99     | 14.1     | 99     | 14       | 0    |
| xt_futures          | 99     | 14.1     | 99     | 14       | 0    |

### E2. 最近 7 天每来源的主页抓取尝试数

| slug                | 尝试数 | 每天尝试 | 涉及交易员 | 非complete | 窗口    |
| ------------------- | ------ | -------- | ---------- | ---------- | ------- |
| binance_futures     | 11885  | 1698     | 1548       | 1321       | 30,7,90 |
| binance_spot        | 17493  | 2499     | 1306       | 251        | 30,7,90 |
| bitget_bots_futures | 2796   | 399      | 369        | 44         | 30,7    |
| bitget_bots_spot    | 1845   | 264      | 283        | 28         | 30,7    |
| bitget_cfd          | 6735   | 962      | 404        | 25         | 30,7,90 |
| bitget_futures      | 1317   | 188      | 266        | 0          | 30,7,90 |
| blofin_futures      | 8331   | 1190     | 319        | 4          | 30,7,90 |
| blofin_spot         | 4275   | 611      | 157        | 0          | 30,7,90 |
| btcc_futures        | 7884   | 1126     | 337        | 3600       | 30,7,90 |
| bybit_copytrade     | 16570  | 2367     | 719        | 4          | 30,7,90 |
| gate_futures        | 10708  | 1530     | 1282       | 4341       | 30,7,90 |
| gtrade              | 1125   | 161      | 79         | 318        | 30,7,90 |
| mexc_futures        | 6054   | 865      | 846        | 377        | 30,90   |
| okx_futures         | 8212   | 1173     | 193        | 3          | 30,7,90 |
| okx_spot            | 2954   | 422      | 127        | 4          | 30,7,90 |
| phemex_futures      | 898    | 128      | 236        | 0          | 30,90   |
| toobit_futures      | 21934  | 3133     | 864        | 5          | 30,7,90 |
| xt_futures          | 1662   | 237      | 375        | 0          | 30,7,90 |

### F. 最近 7 天原始对象按任务类型的数量（每个对象对应一次或一批请求的原始返回）

查询失败：canceling statement due to statement timeout
