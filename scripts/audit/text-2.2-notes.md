### 2.2 读数

- ROI、PnL、Arena Score 三项是 100%，这是发布规则决定的：ROI 或 PnL 为空的行不进榜（`lib/rankings/publication/publish-season.ts:548-550`）。所以这三项的 100% 说明规则在生效，不说明来源本身提供得全。
- **最大回撤完全没有的来源（90D）**：binance_web3、bitget_spot、gate_cfd、gmx、gtrade、okx_futures、okx_spot、okx_web3_solana，另有 xt 只有 3.2%。
- **胜率完全没有的来源**：binance_spot（三个窗口都是 0%）；bitget 机器人两个榜、kucoin（30D）；okx_futures 和 okx_spot 在 7D、30D 是 0%，在 90D 是 100%（7D、30D 是从 90D 派生的窗口，派生窗口不发布胜率）。
- **胜率很低的来源**：bitunix（16%–27.5%）、blofin_spot（2%–9%）、blofin（7D 11.6%，90D 61.9%）、gmx（7D 19.5%，90D 69.7%）。
- Arena Score 在这些缺胜率、缺回撤的行上也是 100% 有值。缺输入的行分数怎么算的，本轮没有查，见功能表里 Arena Score 一行。
