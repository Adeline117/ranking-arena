### 可疑值读数

只做了计数和举例，没有判断原因。几个值得先看的点：

- **ROI 和 PnL 同时为 0**（90D 共 5,533 行，34%）：bitget_spot 987/999、htx_spot 975/1000、xt 954/998、toobit_futures 831/998、bitunix 709/1000。这些来源的榜单上绝大多数人是一排 0。可能是这些人在窗口内确实没有交易，也可能是抓取或解析问题，没有查。
- **ROI 低于 -100%**（90D 共 169 行）：phemex 88 行（占该来源 41%）、htx_futures 73 行、blofin 7 行、bybit 1 行。最极端的是 htx_futures 的 -7085%。
- **ROI 与 PnL 符号相反**（90D 共 161 行）：bitget_futures 109 行、toobit_futures 24 行、xt 14 行。例如 bitget_futures 一个交易员 ROI +48.54%，PnL -30,814。
- **PnL 没有币种标记**：90D 的 16,284 行里 13,719 行 `pnl_currency` 为空，只有 binance_futures、gmx、gtrade、mexc、okx_futures、okx_spot 有值。页面上这些 PnL 按什么币种显示，没有查。
- 没有任何一行 ROI 触到 ±10000 的上限。
