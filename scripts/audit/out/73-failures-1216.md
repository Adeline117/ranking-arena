## 12-16 集中失败

测量时间：2026-12-18T00:27:10.960Z。日期 2026-12-16（UTC）。

### A. 当天全部抓取尝试，按终态和原因分组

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

### B. 按小时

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

### C. processing_failed 按来源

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

### D. 当天未过数量核对的快照

| slug             | timeframe | 未过核对快照 | 最早                     | 最晚                     | 最少人数 | 预期人数 |
| ---------------- | --------- | ------------ | ------------------------ | ------------------------ | -------- | -------- |
| bitget_bots_spot | 30        | 3            | 2026-12-16T03:03:40.705Z | 2026-12-16T18:02:11.382Z | 77       | 184      |

### E. 前后几天对比

| 日期                 | 尝试 | processing_failed | 失败来源数 |
| -------------------- | ---- | ----------------- | ---------- |
| 2026-12-13T08:00:00Z | 348  | 1                 | 1          |
| 2026-12-14T08:00:00Z | 403  | 0                 | 0          |
| 2026-12-15T08:00:00Z | 420  | 0                 | 0          |
| 2026-12-16T08:00:00Z | 626  | 122               | 17         |
| 2026-12-17T08:00:00Z | 536  | 1                 | 1          |

### F. 失败尝试明细（最早 12 条）

| attempt_seq | source_slug     | timeframe | recorded_started_at      | recorded_completed_at    | failure_stage  | reason_code     | termination_reason | acquisition_state | population_state | capture_evidence_state | observed_population | diagnostic_storage_path |
| ----------- | --------------- | --------- | ------------------------ | ------------------------ | -------------- | --------------- | ------------------ | ----------------- | ---------------- | ---------------------- | ------------------- | ----------------------- |
| 12434       | btcc_futures    | 30        | 2026-12-16T18:05:42.949Z | 2026-12-16T18:05:43.083Z | upstream_fetch | unknown_failure | —                  | unknown           | unknown          | unassessed             | —                   | —                       |
| 12437       | btcc_futures    | 30        | 2026-12-16T18:06:43.623Z | 2026-12-16T18:06:43.783Z | upstream_fetch | unknown_failure | —                  | unknown           | unknown          | unassessed             | —                   | —                       |
| 12439       | binance_futures | 7         | 2026-12-16T18:10:42.370Z | 2026-12-16T18:10:42.500Z | upstream_fetch | unknown_failure | —                  | unknown           | unknown          | unassessed             | —                   | —                       |
| 12440       | gate_futures    | 30        | 2026-12-16T18:10:42.391Z | 2026-12-16T18:10:42.504Z | upstream_fetch | unknown_failure | —                  | unknown           | unknown          | unassessed             | —                   | —                       |
| 12441       | bybit_copytrade | 7         | 2026-12-16T18:10:42.408Z | 2026-12-16T18:10:42.564Z | upstream_fetch | unknown_failure | —                  | unknown           | unknown          | unassessed             | —                   | —                       |
| 12442       | bitget_spot     | 7         | 2026-12-16T18:10:42.427Z | 2026-12-16T18:10:42.564Z | upstream_fetch | unknown_failure | —                  | unknown           | unknown          | unassessed             | —                   | —                       |
| 12443       | bitunix_futures | 7         | 2026-12-16T18:10:42.437Z | 2026-12-16T18:10:42.575Z | upstream_fetch | unknown_failure | —                  | unknown           | unknown          | unassessed             | —                   | —                       |
| 12444       | bingx_futures   | 7         | 2026-12-16T18:10:42.447Z | 2026-12-16T18:10:42.593Z | upstream_fetch | unknown_failure | —                  | unknown           | unknown          | unassessed             | —                   | —                       |
| 12445       | binance_spot    | 7         | 2026-12-16T18:10:42.463Z | 2026-12-16T18:10:42.612Z | upstream_fetch | unknown_failure | —                  | unknown           | unknown          | unassessed             | —                   | —                       |
| 12446       | bybit_mt5       | 7         | 2026-12-16T18:10:42.474Z | 2026-12-16T18:10:42.596Z | upstream_fetch | unknown_failure | —                  | unknown           | unknown          | unassessed             | —                   | —                       |
| 12447       | binance_futures | 30        | 2026-12-16T18:10:42.598Z | 2026-12-16T18:10:42.698Z | upstream_fetch | unknown_failure | —                  | unknown           | unknown          | unassessed             | —                   | —                       |
| 12448       | gate_futures    | 90        | 2026-12-16T18:10:42.599Z | 2026-12-16T18:10:42.690Z | upstream_fetch | unknown_failure | —                  | unknown           | unknown          | unassessed             | —                   | —                       |
