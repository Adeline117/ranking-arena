## 可疑行与抓取值逐行比对（90D）

测量时间：2026-12-18T00:29:24.039Z。“相同”指差值不超过 0.01。榜单和抓取不是同一时刻，找不到或不同的行不一定是错。

| 类型           | 来源           | 榜单行数 | 抓取里找到 | ROI 相同 | PnL 相同 | 两项都相同 | 抓取时间                 | 派生抓取 |
| -------------- | -------------- | -------- | ---------- | -------- | -------- | ---------- | ------------------------ | -------- |
| both_zero      | bitget_spot    | 983      | 983        | 983      | 983      | 983        | 2026-12-17T19:25:31.772Z | false    |
| both_zero      | htx_spot       | 974      | 974        | 974      | 974      | 974        | 2026-12-17T23:55:02.607Z | false    |
| both_zero      | xt             | 958      | 958        | 958      | 958      | 958        | 2026-12-17T23:54:17.379Z | false    |
| both_zero      | toobit_futures | 830      | 830        | 830      | 830      | 830        | 2026-12-17T23:54:26.987Z | false    |
| both_zero      | bitunix        | 704      | 704        | 704      | 704      | 704        | 2026-12-18T00:08:23.003Z | false    |
| both_zero      | bybit_mt5      | 322      | 322        | 322      | 322      | 322        | 2026-12-17T21:27:15.078Z | false    |
| both_zero      | htx_futures    | 253      | 253        | 253      | 253      | 253        | 2026-12-17T23:12:32.007Z | false    |
| both_zero      | binance_spot   | 157      | 157        | 157      | 157      | 157        | 2026-12-18T00:06:43.060Z | false    |
| both_zero      | blofin_spot    | 132      | 132        | 132      | 132      | 132        | 2026-12-17T23:11:19.479Z | false    |
| both_zero      | blofin         | 108      | 108        | 108      | 108      | 108        | 2026-12-17T23:13:00.025Z | false    |
| both_zero      | okx_spot       | 50       | 50         | 50       | 50       | 50         | 2026-12-17T23:13:56.149Z | false    |
| both_zero      | gate_cfd       | 28       | 28         | 28       | 28       | 28         | 2026-12-17T23:17:50.159Z | false    |
| both_zero      | okx_futures    | 25       | 25         | 25       | 25       | 25         | 2026-12-17T23:13:36.308Z | false    |
| both_zero      | bybit          | 5        | 5          | 5        | 5        | 5          | 2026-12-17T19:48:37.841Z | false    |
| both_zero      | gmx            | 3        | 3          | 3        | 3        | 3          | 2026-12-17T23:57:37.917Z | false    |
| roi*below*-100 | phemex         | 93       | 93         | 93       | 93       | 93         | 2026-12-17T23:14:28.271Z | false    |
| roi*below*-100 | htx_futures    | 74       | 74         | 74       | 74       | 74         | 2026-12-17T23:12:32.007Z | false    |
| roi*below*-100 | blofin         | 7        | 7          | 7        | 7        | 7          | 2026-12-17T23:13:00.025Z | false    |
| roi*below*-100 | bybit          | 1        | 1          | 1        | 1        | 1          | 2026-12-17T19:48:37.841Z | false    |
| sign_mismatch  | bitget_futures | 117      | 117        | 117      | 117      | 117        | 2026-12-18T00:01:41.756Z | false    |
| sign_mismatch  | toobit_futures | 25       | 25         | 25       | 25       | 25         | 2026-12-17T23:54:26.987Z | false    |
| sign_mismatch  | xt             | 13       | 13         | 13       | 13       | 13         | 2026-12-17T23:54:17.379Z | false    |
| sign_mismatch  | bitget_spot    | 9        | 9          | 9        | 9        | 9          | 2026-12-17T19:25:31.772Z | false    |
| sign_mismatch  | phemex         | 7        | 7          | 7        | 7        | 7          | 2026-12-17T23:14:28.271Z | false    |
| sign_mismatch  | blofin_spot    | 1        | 1          | 1        | 1        | 1          | 2026-12-17T23:11:19.479Z | false    |
