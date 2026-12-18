# Tier-B profile 采集证据：来源接入规范

PR #489 规定：`arena.trader_stats` 里的值只有被 attempt-bound 证据认证过，才能进入公开打分。
板（Tier-A）不提供的必需指标（例如 binance_futures 的回撤、blofin 的胜率、bybit_copytrade 的 PnL）
只能来自 Tier-B profile 抓取。本文说明来源如何声明 profile 采集契约，让这些值得到同样严格的认证。

## 组成

| 层         | 位置                                                                       | 作用                                                                        |
| ---------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 契约       | `lib/ingest/profile-capture/contract.ts`                                   | 每个来源一份 `ProfileCaptureContract`：用哪些端点、哪个字段路径提供哪个指标 |
| 采集判定   | `lib/ingest/profile-capture/capture.ts`                                    | 纯函数 `buildProfileAcquisition`：给出带类型的终态，complete 时附清单       |
| 账本客户端 | `lib/ingest/profile-capture/ledger.ts`                                     | 调 `arena.start/finish_profile_acquisition_attempt`                         |
| 写入       | `lib/ingest/serving/profile-stats-sql.ts`、`publishProfile(opts.evidence)` | 给对应周期的 stats 块盖章                                                   |
| 数据库     | 迁移 `20261116215328`（predeploy）                                         | 契约注册表、只追加账本、`trader_stats` 的 profile 指针和守卫触发器          |
| 发布读取   | 迁移 `20261116215329`（postdeploy）                                        | `publication_score_rows_json@3`：板认证或 profile 认证都可采用              |
| 契约注册   | 迁移 `20261117015119`（postdeploy）                                        | 把代码注册表里的全部契约逐字段写进 `arena.profile_capture_contracts`        |
| 契约注册   | 迁移 `20261121000026`（postdeploy）                                        | 之后新增的来源各自一个迁移：`bitget_cfd`                                    |
| 契约注册   | 迁移 `20261204215228`（postdeploy）                                        | `gtrade`：收益率为自算值（`derivation`），周期 7 / 30 / 90                  |
| 契约注册   | 迁移 `20261216123944`（postdeploy）                                        | `bitget_futures`：type 1 账户的周期交易次数，周期 7 / 30 / 90               |
| 契约注册   | 迁移 `20261216131438`（postdeploy）                                        | `xt_futures`：周期交易笔数，周期 7 / 30 / 90                                |
| 契约注册   | 迁移 `20261216145654`（postdeploy）                                        | `phemex_futures`：周期交易笔数，周期 30 / 90                                |
| 契约注册   | 迁移 `20261217162346`（postdeploy）                                        | `bitget_futures`：type 2（UTA）账户的周期交易次数，周期 7 / 30 / 90         |
| 测试工具   | `lib/ingest/profile-capture/test-helper.ts`                                | 用录制的页面和真实解析器跑一遍 worker 的同一流程                            |

## 契约格式

```ts
import {
  PROFILE_CAPTURE_CONTRACT_DOCUMENT,
  type ProfileCaptureContract,
} from '@/lib/ingest/profile-capture/contract'

export const BINANCE_FUTURES_PROFILE_CAPTURE: ProfileCaptureContract = {
  document: PROFILE_CAPTURE_CONTRACT_DOCUMENT, // 'arena.profile-capture-contract@1'
  captureContract: 'binance_futures-profile-capture@1', // <source_slug>-profile-capture@<n>，任何改动都要升版本
  sourceSlug: 'binance_futures',
  timeframes: [7, 30, 90], // 只有这些周期会开 attempt
  endpoints: [
    {
      id: 'performance', // 小写标识，清单里记录
      origin: 'https://www.example.com', // 必须是裸 https origin
      pathname: '/bapi/.../performance',
      queryAllowlist: ['portfolioId', 'timeRange'], // 只有这些参数进入请求投影哈希
      required: true, // complete 要求每个 required 端点恰好一页
    },
  ],
  metrics: {
    // 指标名用 #489 的词表：roi pnl win_rate mdd sharpe copier_count total_positions sortino calmar volatility
    mdd: { endpoint: 'performance', path: ['data', 'mdd'], transform: 'abs_fraction_to_percent' },
    win_rate: {
      endpoint: 'performance',
      path: ['data', 'winRate'],
      transform: 'fraction_to_percent',
    },
  },
}
```

- `transform`：`identity`、`fraction_to_percent`（×100）、`abs`、`abs_fraction_to_percent`、
  `decimal_e2` / `decimal_e4` / `decimal_e8`（÷1e2 / ÷1e4 / ÷1e8，Bybit 的 `…E4`、`…E8` 定点字段；
  `…E4` 百分比字段是百分数的 E2，例如 `1771` → 17.71 %）。
  存储值 = transform(RAW 值)，按相对误差 1e-9 比较（只吸收浮点误差，不吸收单位或取整差异）。
- 指标只能来自 required 端点；`path` 里的数字是数组下标；RAW 值可以是数字或数字字符串。
- 一个响应里用周期前缀区分各周期字段的来源（例如 Bybit leader-income 的
  `sevenDayProfitE8` / `thirtyDayProfitE8` / `ninetyDayProfitE8`），`path` 里可以用
  `{ byTimeframe: { '7': …, '30': …, '90': … } }` 这一步，每个契约周期都必须有键；清单里记录解析后的具体路径。
- 窗口值是逐日序列最后一点、序列长度随交易员变化时（例如 BTCC profit 的最后一天 `dayTotalProfitRate`），
  `path` 里可以用 `{ last: true }` 这一步，表示该数组的最后一个元素（必须恰好是 `{ last: true }`）。
  清单记录实际读取的数组下标；空数组没有最后一个元素：解析器给 NULL 是如实缺失，给了值就是 `projection_mismatch`。
- `assertProfileCaptureContract` 会拒绝：名字和来源不符、周期不在 7/30/90、端点重复、非 https、
  不可认证的指标名、指标指向 optional 端点。

### 自算指标：`derivation`（#1002）

owner 2026-12-05 决定（#708）：纯 DEX 且上游不提供某个值时，可以由我们从原始数据算出（第一例是 gtrade 的收益率）。
这类指标不指字段路径，而是指一个登记了名字和版本的纯函数：

```ts
metrics: {
  roi: { endpoint: 'history', derivation: 'gtrade-peak-open-collateral-roi@1' },
}
```

- 函数登记在 `PROFILE_METRIC_DERIVATIONS`（`contract.ts`），签名 `(payload, timeframe) => number | null`，
  必须是纯函数：不读时钟、不做 I/O，同样的输入永远给同样的结果。
- 采集判定用该端点这次的原始响应重跑函数，结果和解析器的值相等（相对误差 1e-9）才写进清单；
  不等、函数抛错、或函数给不出解析器给了的值，都是 `projection_mismatch`。
- 清单里这类指标记 `{ endpoint, derivation, value }`；原始响应的哈希在 `requests` 里，所以任何人都能复算。
- 函数名带版本并且是契约文档的一部分：改算法必须新增一个版本（旧版本不改，由金样测试钉住输出），
  契约哈希随之变化，需要重新登记。
- 这类值的 provenance 是 `derived`，不是交易所提供的值，展示和登记时都要这样标注。
- `assertProfileCaptureContract` 会拒绝：名字不是 `<id>@<n>`、函数未登记、同一指标既写 `derivation` 又写 `path`。

### 路径里带交易员的端点：`{trader}`

个人页地址把交易员放在路径里的来源（例如 `/api/personal-trading-history/{trader}/stats`），`pathname` 里写一次
`{trader}`，必须是完整的一段。采集判定用本次 attempt 的交易员 id 代入后做精确匹配，请求投影记录代入后的实际路径，
所以别的交易员的响应会被判为 `undeclared_endpoint`。不含占位符的端点行为和哈希都不变。

## 采集判定（`buildProfileAcquisition`）

输入：契约、契约哈希、attempt id、交易员 id、周期、这次 attempt 的全部 RAW 页、解析器给出的该周期 stats 块
（`parsed`）、经过 staging 校验后实际存储的块（`stored`）。

| 终态 / 原因                                   | 条件                                                                                   |
| --------------------------------------------- | -------------------------------------------------------------------------------------- |
| `processing_failed / undeclared_endpoint`     | 有一页的 origin+pathname 不在契约里                                                    |
| `processing_failed / duplicate_endpoint_page` | 同一端点出现两页                                                                       |
| `processing_failed / response_not_canonical`  | 响应不是 strict-canonical JSON                                                         |
| `partial / endpoint_missing`                  | 缺 required 端点                                                                       |
| `processing_failed / stats_block_missing`     | 解析器没有给出这个周期的块                                                             |
| `processing_failed / projection_mismatch`     | 解析器给出了值，但声明的字段没有这个值或不相等（契约或解析器有错，整次采集都不算证据） |
| `complete`                                    | 以上都没有发生                                                                         |

worker 还会记录：`upstream_failed / upstream_gone|upstream_error`（抓取失败）、
`processing_failed / raw_persistence_failed|parse_failed`、`quality_rejected / quality_rejected`、
`partial / profile_window_incomplete`。

complete 时一个指标被认证，当且仅当：解析器值非空、等于 RAW 字段值、并且 staging 校验没有改动它
（被截断或置空的值不认证）。解析器给 NULL 的指标是如实缺失，不认证也不算失败。清单
（`profile-acquisition-manifest@1`）包含 attempt id、契约名和哈希、交易员、周期、每页的
`request_projection_sha256` / `response_sha256`、每个被认证指标的端点、路径、RAW 值和存储值；
`sourceRunId` = 清单的 strict-canonical sha256。

注意：Tier-B 按页依次发布，每次 upsert 都会整体替换该周期的类型化值，所以只有该周期**最后一个**块
（`lastStatsBlock`）的值会留在表里，也只有那次发布会盖章。端点分多页的来源，需要解析器在最后一页
给出完整的块，否则前几页的指标不会被认证（测试工具会照实反映这一点）。

## 数据库保证

- `arena.start_profile_acquisition_attempt`：契约必须已注册且哈希一致、周期在注册的周期内、来源 active、
  交易员属于该来源；attempt 序号和开始时间由数据库给出。
- `arena.finish_profile_acquisition_attempt`：每个 attempt 只能有一个终态。引用的 RAW 必须是
  同来源、同交易员、同周期的 `tier_b` RAW，写在 attempt 开始之后，且 `meta.profile_capture` 里的
  `attempt_id` 和 `capture_contract` 与 attempt 一致。complete 的清单必须与 attempt、契约哈希、交易员 id
  一致，请求哈希格式正确，指标都在注册的 `attestable_metrics` 内且值是数字。非 complete 终态不能带清单。
- 账本只能经这两个 RPC 写入；注册表只追加。
- 触发器 `trader_stats_profile_evidence`：
  - 设新 profile 指针的写入，指针必须指向同交易员、同周期的 complete 采集，否则报 22023；
    只认证存储值与清单值完全相等的指标；
  - 其他写入保留指针，但去掉它改动过的已认证值，全部去掉后清空指针；
  - 与 #489 的板指针并存，两者按指标合并，互不作废。
- `publication_score_rows_json@3`：值由板认证，或由 profile 认证且该 attempt 是同来源、同交易员、
  同周期的 complete 采集、开始时间（数据库时钟，抓取之前）晚于 `now - p_max_age_hours`，才会被采用；
  否则为 NULL 并列入 `unevidenced_metrics`。板缺 ROI/PnL/胜率时，profile 认证的值可以补上。
  行的 `as_of` 取板抓取时间、stats 行时间和 profile 开始时间中最早的。

## 如何声明一个来源

1. 在来源的 adapter 目录写契约（例如 `lib/ingest/adapters/<adapter>/profile-capture-contract.ts`），
   对照真实的 `getProfile` URL 和 `parseProfile` 代码写端点和字段路径。
2. 用录制的页面写测试（见下节），证明契约认证的正是你声明的指标。
3. 把契约加进 `contract.ts` 里的 `PROFILE_CAPTURE_CONTRACTS`（键 = source slug）。契约文件只能
   `import type` contract.ts（contract.ts 要导入它来建注册表，值导入会形成加载顺序循环），
   `document` 直接写字面量 `'arena.profile-capture-contract@1'`。
4. 用 `scripts/new-migration.sh register_<source>_profile_capture_contract` 生成注册迁移（首批五个来源
   binance_futures、binance_spot、bybit_copytrade、blofin_futures、toobit_futures 已由 `20261117015119`
   一次注册，PG17 证明 `profile-capture-contract-registration.pg17.sh` 校验行与代码注册表逐字段相等；
   之后新增的来源各写一个迁移，并把它加进该证明；blofin_spot 由 `20261120235710` 注册，
   自带以非超级用户执行的 PG17 证明 `blofin-spot-profile-capture.pg17.sh`）：
   ```sql
   INSERT INTO arena.profile_capture_contracts
     (source_id, capture_contract, contract_sha256, timeframes, attestable_metrics)
   SELECT id, '<source>-profile-capture@1', '<sha256>', '{7,30,90}', '{mdd,win_rate}'
   FROM arena.sources WHERE slug = '<source>';
   ```
   `<sha256>` 用 `npx tsx -e 'import {profileCaptureContractSha256} from "./lib/ingest/profile-capture/contract"; …'`
   算出，`attestable_metrics` 与契约的 `metrics` 键一致。迁移在 `apply-launch-migrations.sh` 里归类
   （它依赖 20261116215328；在 worker 发布前应用也是惰性的），并加 PG17 证明。
5. 契约有任何改动：升 `@n`，注册一行新的；旧行留着（只追加）。代码和注册哈希不一致时，
   start 会拒绝，worker 记错误日志并照常发布未认证的值（发布侧视为无证据）。

## 测试工具

```ts
import {
  expectProfileContractAttests,
  runProfileContractFixture,
} from '@/lib/ingest/profile-capture/test-helper'
import { parseProfile } from '../parsers'
import pages from './fixtures/profile-90d.json' // [{ pageIndex, url, payload, fetchedAt }]

it('binance_futures profile contract attests drawdown and win rate', () => {
  expectProfileContractAttests({
    contract: BINANCE_FUTURES_PROFILE_CAPTURE,
    timeframe: 90,
    pages,
    parseProfile,
    ctx: { tfLabelMap: { '90D': 90 } }, // 解析器需要的 ParseCtx 字段
    requiredFields: [], // sources.meta.profile_required_fields
    metrics: ['mdd', 'win_rate'],
  })
})
```

- `runProfileContractFixture` 返回终态、原因、清单、`parsed` 和 `stored`，可以断言反例
  （例如篡改 fixture 的字段后应得到 `projection_mismatch`）。
- `expectProfileContractAttests` 在非 complete 或认证的指标集合不等于 `metrics` 时抛出，消息里带终态和原因。
- 不访问数据库、网络，也不依赖 jest。

## 现状

数据库注册表是空的：上线这些迁移和 worker 后，行为与 #489 完全一样，直到某个来源的注册迁移落地。

代码里已声明（注册迁移由集成统一编写）：

| 来源              | 契约                                | 周期      | 认证指标                                        | sha256                                                             |
| ----------------- | ----------------------------------- | --------- | ----------------------------------------------- | ------------------------------------------------------------------ |
| `bybit_copytrade` | `bybit_copytrade-profile-capture@1` | 7, 30, 90 | `roi` `pnl` `win_rate` `mdd` `sharpe` `sortino` | `b9e04adab7fe2d1d31c54dadba418f71e56ba72a66c44abef8efd89bfa5bb212` |

bybit_copytrade：板没有 PnL 列，PnL 取 leader-income 的 `{seven|thirty|ninety}DayProfitE8`（交易所自己的
分周期值）。同一响应里还有交易所自己的分周期 ROI、胜率、回撤、Sharpe、Sortino，profile 发布会用它们覆盖板写入的值；
板认证只在值不变时保留（20261116205144），所以只认证 PnL 的话，回撤一漂移就会把板的回撤认证也撤掉。
因此 profile 写入的这些交易所值全部认证。不认证：交易次数（leader-income 没有分周期交易次数字段，解析器的
`totalPositions` 是 `WinCount + LossCount` 的和，与交易所自己的 `cumTradeCount` 不相等）；跟单人数（不分周期，
且解析器在 info 和 income 之间回退，声明单一路径会让回退变成 projection_mismatch）。
PG17 证明：`npm run qa:profile-capture-bybit-copytrade-pg17`（真实 getProfile、解析器、契约哈希、写入 SQL 和 @3 读取器）。

blofin_spot（`blofin_spot-profile-capture@1`，周期 7/30/90，认证 `total_positions` `win_rate`，
sha256 `005b581a9191952c7e28bbdfb121e431954a457e11e1b9cd80dc5e67a94f796a`）：现货详情页走
`/sapi/v1/spot_copy/trader/{info,stat/indicators,stat/performance}`（`/uapi/v1/copy` 那组接口对现货 uid
返回的是同一个人的合约带单账户，不能写进现货行）。胜率取 `indicators.data.win_ratio_all`，交易次数取
`indicators.data.trades`，都随周期变化；周期内零成交时交易所返回 "0"，解析器留空，不认证。
回撤 `max_drawdown` 不认证：2026-11-20 对全榜逐人逐周期实测，29 人三个周期各不相同，但 18 人三个周期是同一个
非零值，而且窗口内收益、盈亏、成交全为零的账户仍返回非零回撤（7D 39 个非零值里有 23 个），不是所选窗口的值。
榜单行的 `mdd` 与它逐一相等（431/431），所以榜单行不是这个数的独立证据，只是目前发布读取唯一接受的写入方；
profile 写入若改动了回撤数值，该值在下一次榜单写入前无证据。PG17 证明：`npm run qa:blofin-spot-profile-capture-pg17`。

btcc_futures、okx_futures、okx_spot（`20261128180606` 注册，周期 7/30/90，认证 `pnl` `roi`）：这三个来源只有一个
原生榜单周期（btcc 30D、okx 90D），其余周期的榜单由 profile 派生（btcc 7D/90D、okx 7D/30D）；#616 要求派生榜必须有
证据链。认证的都是交易所针对所请求周期给出的原值（provenance：native），没有任何 Arena 计算值：

| 来源                     | 契约                                                           | ROI                                         | PnL                        | sha256                                                             |
| ------------------------ | -------------------------------------------------------------- | ------------------------------------------- | -------------------------- | ------------------------------------------------------------------ |
| `btcc_futures`           | `btcc_futures-profile-capture@1`                               | `profit.data[last].dayTotalProfitRate`（%） | `gain.data.totalNetProfit` | `150fa07a05902a962be1de28085405d0f1f8e21a07586001db29ff4eb32eca19` |
| `okx_futures`/`okx_spot` | `okx_futures-profile-capture@1` / `okx_spot-profile-capture@1` | `pnl.data[0].pnlRatio` ×100                 | `pnl.data[0].pnl`          | `5ec0a242…cde9` / `d91877f0…a99b`                                  |

btcc 的请求是 POST `{reportType, traderId}`，页 url 用 gain 请求并把这两项写成查询参数，请求投影因此绑定交易员和周期；
okx 页 url 是 public-stats 请求（instType、uniqueCode、lastDays），public-pnl 用同样三项参数。两家的响应都不回显周期，
所以周期绑定只靠请求投影。不认证：btcc 的胜率（profitInfo.winRate 是终身值）、回撤和交易次数（只有 7D 录制样本，
无法证明随周期变化）；okx 的 winRatio（30D 样本里等于 profitDays/(profitDays+lossDays)，是盈利天数比）。
录制样本只有 btcc 7D 和 okx 30D，其余周期的单测和 PG17 证明用同一份样本，只证明请求绑定和字段路径。
PG17 证明：`npm run qa:btcc-okx-profile-capture-pg17`（含回滚）。

mexc_futures（`mexc_futures-profile-capture@1`，`20261201102006` 注册，登记 30D；90D 见下文 `@2`。认证 `pnl` `roi`，sha256
`e4fe57da9261486d8d150e3b75351b222f333e4f76aae26b8a8ba0e0a909bcb7`，#809）：mexc 只有 7D 原生榜，30D/90D 由 profile 派生。
ROI 取 `trader.data.roi`（小数，×100），PnL 取 `trader.data.pnl`，请求是
`GET /api/platform/futures/copyFutures/api/v1/trader?intervalType=THIRTY_DAYS&uid=`；页 url 就是这个请求（带 intervalType、uid），
响应不回显周期，周期绑定靠请求投影。30D 能证明：录到的 THIRTY_DAYS 样本里 `pnl` 2431.95904 等于同一响应的
`thirtyDaysPnl`，`roi` 0.5684 不等于 `sevenDaysRoi`（4.313）和终身 `totalRoi`（0.2732）；不管接口认不认 intervalType
（不认时默认返回 30D），THIRTY_DAYS 请求拿到的都是 30D 值。

**90D 由 `@2` 登记（#924）**：`mexc_futures-profile-capture@2`，`20261204140109` 注册，登记 30D 和 90D，认证
`pnl` `roi`，sha256 `527b93274cc62f5e3cb547c81456bbdd9111ddd86cfe534d0b5d272584825c64`。证据是同一名交易员
（uid 98113466）相隔 21 秒的两次生产采集，从 `arena.raw_objects` 6964716（THIRTY_DAYS）和 6964725（NINETY_DAYS）
原样录入 `fixtures/recorded-98113466-30d.json`、`recorded-98113466-90d.json`：不属于请求窗口的字段两份完全相同，
`roi`（0.1503 / 0.1346）和 `pnl`（1144.147… / 2486.630…）不同，30D 的 `pnl` 等于 `thirtyDaysPnl` 而 90D 的不等，
接口确实按 intervalType 返回。生产只读的 7D 前 300 名里有 197 人 90D 与 30D 的值不同。`@1` 当时只登记 30D，
是因为 12-01 唯一的样本三个窗口的值相同（这类短历史账户在 300 人里有 18 个），一个这样的样本说明不了问题。
7D 是原生榜，不需要 profile 证据。

`@1` 和 `@2` 两行并存：登记表主键是（来源，契约名）且只能追加，`@1` 不改不删，生产里引用 `@1` 的 attempt 和它
认证过的 30D 数据继续有效；`@1` 开出的 attempt 在迁移之后照常能完成。**上线顺序：先应用迁移 `20261204140109`，
再发带 `@2` 的 worker。** 迁移先到时不起作用（在跑的 `@1` worker 仍用 `@1` 那一行）；`@2` 的 worker 先到，每次
start 都被拒、详情不带证据写入，`@1` 正在公开的 mexc 30D 榜会掉下公开榜单，直到迁移应用。回滚
`scripts/maintenance/rollbacks/20261204140109_register_mexc_profile_capture_contract_v2.rollback.sql` 只删 `@2`
这一行，已有 attempt 引用 `@2` 时拒绝。PG17 证明：`npm run qa:mexc-profile-capture-contract-v2-pg17`（serving
连续性和 #508 对照组、两版契约的 start 接受与拒绝、迁移前开出的 `@1` attempt 迁移后完成、两份录制样本在 `@2` 下
认证 `{pnl,roi}`、7D 和错窗口采集不被认证的反例、回滚）。

**夏普、回撤、胜率、交易次数由 `@3` 登记（#953）**：`mexc_futures-profile-capture@3`，`20261204194819` 注册，登记
30D 和 90D，认证 `mdd` `pnl` `roi` `sharpe` `total_positions` `win_rate`，sha256
`95abd83e4da1a825493ce9f8e9dcbe636ffc3bb1c58689134f20627239706688`。发布只输出有证据的夏普、回撤、交易次数，`@1`、
`@2` 只列 `roi` `pnl`，所以这几项虽然入库却从不公开。当时不列的理由是只有一个周期的样本、证明不了随周期变化；
`@2` 录下的那两份样本（同一交易员 30D / 90D，相隔 21 秒）正好证明了：

| 字段                      | 30D    | 90D    | 取值       |
| ------------------------- | ------ | ------ | ---------- |
| `trader.data.sharpRatio`  | 3.6403 | 4.0587 | 原值       |
| `trader.data.maxDrawdown` | 0.0867 | 0.2413 | 小数，×100 |
| `trader.data.winRate`     | 0.678  | 0.674  | 小数，×100 |
| `trader.data.openTimes`   | 879    | 2350   | 整数       |

两份里 `winRate` 都等于本窗口的 `winTimes / openTimes`（596/879、1584/2350），终身 `totalWinRate` 两份同为 0.6765；
不属于请求窗口的字段两份完全相同。解析器此前不读夏普（存空），`@3` 的 worker 读 `trader.data.sharpRatio`；2026-06-11
录的旧样本 `trader-30.json` 没有这个键，解析为空，按「如实缺失」处理，其余五项照常认证。六项都是交易所对请求窗口
给出的原值，Arena 不推算。跟单人数仍不认证（不是窗口值）。7D 是原生榜，不需要 profile 证据。

`@1`、`@2`、`@3` 三行并存，`@1`、`@2` 不改不删；`@2` 开出的 attempt 在迁移之后照常能完成，且只认证 `{pnl,roi}`
（即使写入方要求六项，触发器也只留这两项）。**上线顺序：先应用迁移 `20261204194819`，再发带 `@3` 的 worker。**
迁移先到时不起作用（在跑的 `@2` worker 仍用 `@2` 那一行）；`@3` 的 worker 先到，每次 start 都被拒、详情不带证据
写入，`@2` 正在公开的 mexc 30D / 90D 榜会掉下公开榜单，直到迁移应用。回滚
`scripts/maintenance/rollbacks/20261204194819_register_mexc_profile_capture_contract_v3.rollback.sql` 只删 `@3`
这一行，已有 attempt 引用 `@3` 时拒绝（先把 worker 退回 `@2` 版本）。PG17 证明：
`npm run qa:mexc-profile-capture-contract-v3-pg17`（serving 连续性和 #508 对照组、三版契约的 start 接受与拒绝、
迁移前开出的 `@2` attempt 迁移后完成且只认证两项、两份录制样本在 `@3` 下认证六项且六项的 30D 与 90D 值各不相同、
7D 和错窗口采集不被认证的反例、回滚）。

解析器把 ROI、回撤、胜率舍入到百分数 4 位小数；录制值最多 4 位小数，舍入不改变值，超过 6 位小数的原值会
projection_mismatch，整次采集不认证（失败即关闭）。`@1`、`@2` 不认证胜率、回撤、交易次数、夏普，三个版本都不认证
跟单人数。登记只写 `arena.profile_capture_contracts`，expected 集合和
serving 读侧都不读它，登记前后各周期公开行数不变。PG17 证明：`npm run qa:mexc-profile-capture-contract-pg17`
（`@1` 的证明：serving 连续性、#508 形态对照组、`@1` 下 7D/90D 不被认证的反例和回滚）。

gate_futures（`gate_futures-profile-capture@1`，`20261204200352` 注册，登记 7D / 30D / 90D，只认证 `total_positions`，sha256
`0e570f2d8952a145d27483d7e93e5945cbbdd6c21be50dd94971db19d069b381`，#953）：发布只输出有证据的交易次数，gate 的榜单解析器
不取交易次数，主页的周期交易次数入库了却因为没有契约而不公开。`trader/detail/{id}` 一次响应带回全部周期，分别在
`data.seven_profit` / `month_profit` / `three_month_profit` 下，旁边是终身块 `data.profit`。录制样本 `detail-fut.json`
（leader 16553，2026-06-11 实采）里 `trade_num` 是各块自己窗口的次数：23 / 59 / 178（终身 356），每块都等于本块的
`win_num + loss_num`（17+6、33+26、110+68），响应自带的日均交易次数 `trading_frequency` 也正好是它除以窗口天数
（3.28 = 23/7，1.96 = 59/30，1.97 = 178/90）。契约用 `byTimeframe` 按周期取对应块的 `trade_num`，原值、不换算。

页 url 是同一次采集里按周期发出的 `GET /apiw/v2/copy/leader/profit_chart?sub_website_id=0&leader_id=&data_type=`
（`seven` / `month` / `threemonth`），请求投影因此绑定交易员和周期；detail 的路径里带交易员 id、不带周期，所以不用它做页
url。响应哈希覆盖整个采集包（含 detail）。为了让被认证的数据确实是在本次 attempt 内取的，适配器不再对 detail 做会话内缓存
（同 bybit 的 leader-income），每个交易员每轮多 2 个请求（3 个周期各取一次 detail，原来共取一次）。

不认证：夏普（样本里三个周期块和终身块都是 3.56，证明不了是周期值）、跟单人数（各块都是 80，是当前值）、胜率（解析器用
`win_num / trade_num` 算出，不是交易所字段）、ROI / PnL / 回撤（各块不同，但榜单已经带榜单证据给出，列进来不增加任何公开
内容，反而会让其中任何一项的舍入差异作废整次采集、连带交易次数）。gate_cfd 共用适配器但端点不同，没有契约。

gate_futures 三个周期都是原生榜、没有派生周期，derive-boards 只在契约列了排序指标（roi 或 pnl）时才改走证据模式，所以登记
不改变任何榜单的派生方式和可信等级。登记只写 `arena.profile_capture_contracts`，expected 集合和 serving 读侧都不读它，
登记前后各周期公开行数不变。worker 与迁移先后都可以：迁移先到时在跑的 worker 没有 gate 契约、不开 attempt；worker 先到时
每次 start 被拒（有日志）、照旧不带证据发布。回滚
`scripts/maintenance/rollbacks/20261204200352_register_gate_futures_profile_capture_contract.rollback.sql`（已有 attempt 引用
时拒绝）。PG17 证明：`npm run qa:gate-futures-profile-capture-contract-pg17`（serving 连续性和 #508 对照组、三个周期各自认证
本窗口的次数 23 / 59 / 178、要求更多指标的写入被收窄到 `{total_positions}`、跨周期和跨交易员不能挪用 attempt、回滚）。

xt_futures（`xt_futures-profile-capture@1`，`20261216131438` 注册，登记 7D / 30D / 90D，只认证 `total_positions`，sha256
`ce66e2e5d89ecc2ed990ff55d428dd39e13ae7401a3ca878e8b4acb57a887d9a`，#1421）：期货榜（`leader-list-v3`）没有交易笔数列，
发布只输出有证据的交易笔数，xt 90D 前 500 行的交易笔数因此全空。主页按周期请求公开接口（无需登录）
`GET /fapi/user/v1/public/copy-trade/leader-stats?accountId=&recentDays={7|30|90}`，解析器把 `result.totalTransactions`
存为交易笔数。录制样本 `profile-stats-{交易员}-{7,30,90}.json`（两个交易员，2026-12-16T21:09:37Z 几秒内实采）：
4612442474598781734 为 4 / 81 / 344，4612451058478890182 为 2 / 8 / 37；每块都等于本块 `profitCount + lossCount`
（第一人 90D 206 + 138），`winRate` 是 `profitCount / totalTransactions` 截到 4 位（0.5988 = 206/344），`tradeFrequency` 是
`totalTransactions / cycleTradeDays`（26.46 = 344/13）。`cycleTradeDays` 是窗口内有交易的天数，不是窗口长度；终身的
`tradeDays`（668 / 321）三个周期相同。旧样本 `leader-stats-30.json`（`cycleTradeDays` 7、频率 3.43 = 24/7）按这个关系是
30D 的。`leader-symbol-prefer` 不一定列全所有币种（第一人 30D、90D 各列 3 个，和 80 < 81、287 < 344；第二人 90D 列 5 个，和 37 = 37），不能拿来核对总数，不进契约。

页 url 原来记成不带周期的 `leader-detail-v2`，契约绑不住周期；现在是本周期的 `leader-stats` 请求，响应既不带交易员也不带
周期，靠请求投影（`accountId`、`recentDays`）绑定两者；响应哈希覆盖整个采集包（detail、stats、symbolPrefer）。解析器按采集包
里的 `timeframe` 出块，别的周期的页面在本周期没有块。`leader-stats` 请求失败时采集包里 stats 为空，交易笔数不入库、不认证。
覆盖 `src.meta.endpoints.base` 的部署会让页面落到未声明端点（`undeclared_endpoint`），不认证。

不认证：ROI / PnL / 回撤 / 胜率（榜单已有证据，列进来会让舍入差异作废整次采集）；跟单人数（`leader-detail-v2` 不分周期）；
夏普（XT 不给）。xt_spot 共用适配器、已停用，没有契约。XT 主页端点不分账户类型，所有 xt_futures 主页采集都在契约内。
xt_futures 三个周期都是原生榜，契约不列排序指标，派生榜和可信等级不受影响。登记只写 `arena.profile_capture_contracts`，
expected 集合、serving 读侧和发布打分读取函数体都不读它，登记前后各周期公开行数不变。worker 与迁移先后都可以。回滚
`scripts/maintenance/rollbacks/20261216131438_register_xt_futures_profile_capture_contract.rollback.sql`（已有 attempt 引用时拒绝）。
PG17 证明：`npm run qa:xt-futures-profile-capture-contract-pg17`（serving 连续性和 #508 对照组、三个周期各自认证 4 / 81 / 344、
另一交易员 30D 认证 8、要求更多指标的写入被收窄、跨周期和跨交易员不能挪用 attempt、拒绝登记的情形、回滚）。

phemex_futures（`phemex_futures-profile-capture@1`，`20261216145654` 注册，登记 30D / 90D，只认证 `total_positions`，sha256
`8267ba9ffaf72a8052086edb27b3e618e28936b88a676231e395e1a99f87f7f1`，#1448）：榜单（`v3/user/recommend`）没有交易笔数列，
发布只输出有证据的交易笔数，phemex 90D 前 500 行的交易笔数因此全空。phemex 只有 30D、90D 两个原生周期（没有 7D 榜）。
主页的 `GET /phemex-lb/public/data/v3/user?lang=en&userId=` 一份响应同时带所有周期，按周期分字段，解析器把
`data.tradeData.tradeCount{30|90}d` 存为本周期的交易笔数。录制样本 `user-detail.json`（交易员 2874961，2026-06-11 实采）：
`tradeCount30d` 31、`tradeCount90d` 119、`tradeCount180d` 419，终身 `totalTradeCount` 1071，字段名自带周期、随周期递增；
`tradeWinCount90d / tradeCount90d` = 77/119 恰好等于 `tradeWinRate90d` 0.64705882，180D 的 239/419 恰好等于
`tradeWinRate180d`；`accountData.tradeCount30d` 也是 31。30D 是唯一对不齐的块：`tradeWinRate30d` 0.7813 ≈ 25/32，比笔数 31
多一笔（`tradeWinCount30d` 25）。胜率不认证，所以不影响契约，这里如实记下。样本只有这一个交易员、一份响应；没有向交易所
发新请求（该接口要先用浏览器暖会话，裸请求被 CloudFront 403）。

周期绑定：`v3/user` 不带周期参数，契约路径最后一级是 `byTimeframe`（30 → `tradeCount30d`，90 → `tradeCount90d`，与 bybit
同一机制），按 attempt 的周期取键；解析器按采集包里的 `timeframe` 取同一个键，30D 采集不会读到 90D 的键（manifest 里记的是
解析出的具体路径，PG17 证明逐周期断言）。页 url 原来记成不带查询的 `v3/user`，契约绑不住交易员和周期；现在是本周期的
`user/pnl-rate-chart?period={30|90}&userId=` 请求，请求投影（`period`、`userId`）同时绑定两者；响应哈希覆盖整个采集包
（user、pnlRateChart、pnlChart、symbolMetric、timeframe）。别的周期的页面在本周期没有块（`stats_block_missing`）。
覆盖 `src.meta.endpoints.pnlRateChart` 的部署会让页面落到未声明端点（`undeclared_endpoint`），不认证。

不认证：ROI / PnL / 回撤 / 胜率（榜单已有证据，列进来会让舍入差异作废整次采集）；跟单人数（`copyTradeData.copierCount`
不分周期）；夏普（phemex 不给）。phemex_futures 两个周期都是原生榜，契约不列排序指标，派生榜和可信等级不受影响。登记只写
`arena.profile_capture_contracts`，expected 集合、serving 读侧和发布打分读取函数体都不读它，登记前后各周期公开行数不变。
worker 与迁移先后都可以。回滚
`scripts/maintenance/rollbacks/20261216145654_register_phemex_profile_capture_contract.rollback.sql`（已有 attempt 引用时拒绝）。
PG17 证明：`npm run qa:phemex-futures-profile-capture-contract-pg17`（serving 连续性和 #508 对照组、30D / 90D 各自认证
31 / 119 并断言读的是本周期的键、7D 不能开 attempt、要求更多指标的写入被收窄、跨周期和跨交易员不能挪用 attempt、拒绝登记
的情形、回滚；第二个交易员没有录制样本，用同一份响应在它自己的请求下跑一次，只用来证明跨交易员不能挪用）。

blofin_futures 的回撤同样不认证，原因按 2026-11-21 全榜实测（576 人 × 7/30/90 天）更正如下（此前契约注释写的
"三个周期完全相同、是终身值"不成立）：

- 有活动时随周期变化：575/576 满足 7 天 ≤ 30 天 ≤ 90 天；三个周期都有活动的 94 人里，57 人三个值各不相同。
- 窗口内没有活动时沿用旧值：空窗账户约一半仍返回非零回撤（7 天 255/482、30 天 215/422、90 天 189/347）。
- 榜单行的 `mdd` 就是详情接口同周期的值（两次抓取之间没更新的 528 人里 528/528 相等），榜单不是独立证据。
- 与交易所日累计 ROI 曲线算出的回撤在 1% 内一致的，只有 7 天 1.7%、30 天 6.5%、90 天 16.1%。

已定的处理：周期内成交数为 0 的行，回撤不作为周期指标。该规则由另一处改动实现，不在采集契约里。

bitget_cfd（`bitget_cfd-profile-capture@1`，周期 7/30/90，sha256
`7ddc65e64c24019f5f6c29074f1a5495865f2b66fa884c6123fdf824adebff18`，注册迁移 `20261121000026`）：板行只有
收益率、收益、跟单者收益、资产管理规模、胜率五列，没有回撤。详情页的"表现"区读
`POST /v1/trace/mt5/public/performance {portfolioId, cycleTime}`，一个请求只返回一个周期。认证
`mdd`（`maxDrawDown`，小数，`0.2456` = 页面上的 24.56 %）、`roi`、`pnl`（`profit`）、`win_rate`（`winRate`，小数）、
`total_positions`（`totalTrades`）。ROI / PnL / 胜率也认证，理由同 bybit_copytrade：profile 发布会覆盖板写入的值。
回撤口径（契约文档没有 methodology 字段，以这里和契约文件头注释为准）：

1. 这是 Bitget CFD 的自报分周期数字，换 `cycleTime` 值会变（组合比短周期老时），但**不是嵌套的峰谷回撤**：长周期的值可能小于短周期
   （54 天的组合：30 天 0.5582，90 天 0.2930），也可能超过 100 %。Bitget 没有公布公式。
2. 7 天窗口大量是 `0.0000`（抽样 26 个里 17 个），其中不少账户在窗口内有亏损单，页面显示的也是这个数。值照交易所原样保存，不修正、不推算。

超过 100 % 的回撤被 staging 置空、不认证；Tier-B 会逐条打日志、计入 `nulledMetrics`，并在 `arena.staging_rejects` 写一条
`metric_out_of_range:mdd`（挂在该次采集的 RAW 上），不会悄悄丢掉。没有交易的周期交易所返回胜率 0，解析器保持 NULL。
不抓 `cycleChartData`：它是自建仓以来的累计曲线截到窗口，不是窗口序列。
请求哪个组合：一个交易员可以有两个组合，榜单每个窗口保留名次最好的那个（#586），Tier-B 用该窗口榜单行的 `portfolioId` 抓详情；`traders.meta.portfolio_id` 每人只有一个，只在交互和曲线路径（没有榜单行）上兜底。
PG17 证明：`npm run qa:bitget-cfd-profile-capture-contract-pg17`（非超级用户执行迁移）。

bitget_bots_futures / bitget_bots_spot（`<slug>-profile-capture@1`，周期 7/30，sha256
`4883834bda03e33fb8992514ef1075d263ae4d1699b6b14409345e4b69bc9365` /
`f9fd52a0ca32f86c7fcaf80fe2d450278ab3de9647049892a64e2c456b97552c`，注册迁移 `20261204201842`，#1001）：
机器人详情读 `POST /v1/strategyPlatform/public/tradeStrategyInfo {strategyId}`，一个请求返回所有周期，
`data.performances[]` 每项用数字 `performanceType` 标明周期。认证 `roi`（`profitRate`，已是百分数）和 `pnl`
（`profitAmount`，USDT），路径用 `{ matchTimeframe: 'performanceType' }` 取标记等于周期的那一项（#956），不依赖数组顺序。
**90 不登记**：标 90 的项是创建以来累计值，不是 90 天窗口（2026-12-05 生产取证，354 个机器人：创建超过 100 天的
115/153 在 1% 内等于顶层累计值，不低于本应相等的年轻机器人 106/170；30 天值 1/179，7 天值 5/231）。owner 2026-12-05
决定机器人只进 7D / 30D，90D 不登记、不推算（#719）；解析器也不再把它存成 90D（#972）。
页面 url 带 `strategyId`（请求是 POST，身份在 body 里），响应的 `data.strategyId` 不是请求的机器人时拒绝。
约 5% 的机器人 `performances` 是空数组：没有周期块，attempt 以 `stats_block_missing` 结束，不出凭证。
不认证：投入本金（各周期同值，存 extras）、顶层累计块（timeframe 0，只做主页）、跟单数据、回撤 / 胜率 / 笔数（接口没有分周期值）。
两个来源仍在公开榜隔离中，登记契约不改变隔离。
PG17 证明：`npm run qa:bitget-bots-profile-capture-contracts-pg17`。

bitget_futures（`bitget_futures-profile-capture@1`，`20261216123944` 注册，登记 7D / 30D / 90D，只认证 `total_positions`，sha256
`2f3be0a49c345bd56f6848745cad60fec17eb25f5594876ded9671b65fd41d76`，#1408）：期货榜（UTA traderView）没有交易次数列，发布只输出有证据的
交易次数。榜单行分两种账户，主页端点不同：type 1（经典带单账户，按 traderUid）读 `traderDetailPageV2` + `cycleData`，type 2（UTA 组合，按
portfolioId）读 `uta/{details,performance,cycleChartData}`。一份契约只能声明一组 required 端点，这份只覆盖 type 1：录制样本
`profile-cycle-{7,30,90}.json`（同一交易员 2026-06-11 8 秒内实采）里 `cycleData.data.statisticsDTO.totalTrades` 是 219 / 447 / 1073，
每块都等于本块 `profitTrades + lossTrades` 和 `longOrder + shortOrder`，`winningRate` 等于 `profitTrades / totalTrades`。页 url 是带
`triggerUserId`、`cycleTime` 的 cycleData 请求，请求投影绑定交易员和周期。主页按本窗口榜单行（`type`、`portfolioId`）选账户，没有榜单行时用
`traders.meta`，所以认证的次数属于上榜的那个账户。

不认证：ROI / PnL / 胜率 / 回撤（榜单已有证据，列进来会让舍入差异作废整次采集）；跟单人数（`totalFollowers` 2 / 4 / 18 随周期变化，不是页面显示的
当前人数）。type 2 账户由另一份契约覆盖（见下一段）。登记只写 `arena.profile_capture_contracts`，expected 集合、serving 读侧和发布打分读取函数体都不读它，登记前后各周期公开行数不变。
worker 与迁移先后都可以。回滚
`scripts/maintenance/rollbacks/20261216123944_register_bitget_futures_profile_capture_contract.rollback.sql`（已有 attempt 引用时拒绝）。
PG17 证明：`npm run qa:bitget-futures-profile-capture-contract-pg17`。

bitget*futures type 2（`bitget_futures_uta-profile-capture@1`，`20261217162346` 注册，登记 7D / 30D / 90D，只认证 `total_positions`，sha256
`01e57ac431c66473bf7fd9522f2086e4ac02a1ffc6a750aaa378fc52d266327b`，#1584）：同一来源的第二份契约。契约名可以是
`<来源>*<账户种类>-profile-capture@n`，代码注册表把它放在 `ADDITIONAL_PROFILE_CAPTURE_CONTRACTS`，按名查找；适配器钩子
`profileCaptureContractFor(src, meta, boardRow)`按本窗口榜单行给每个交易员选契约（type 1 →`bitget_futures-profile-capture@1`，
type 2 → 这一份），返回 null 时不开 attempt。按来源取的主契约仍是 type 1 那份，派生榜和 ROI 口径只读主契约。2026-12-17 90D 前 500 名里
441 人是 type 2。证据：2026-12-17 在 bitget 页面内请求（页面外请求只返回空壳），30D traderView 榜前 12 个 type 2 账户，每个
`uta/details` 一次、`POST /v1/trigger/public/uta/performance {portfolioId, cycleTime}` 7 / 30 / 90 各一次
（`uta-performance-windows-20261217.json` 是 12 个组合的周期数值，组合 id 换成序号；`uta-profile-capture-{7,30,90}.json` 是其中样本 5
的原始响应，身份字段替换、指标值原样）。`data.totalTrades`是本周期的笔数：7 → 30 → 90 不减（9 / 56 / 67、0 / 2 / 30、6 / 61 / 98），
36 个响应都等于本块`profitTrades + lossTrades`，30 天以内的组合 30D 与 90D 完全相同；响应不回显周期，但 30D 响应的 `roi`与 30D 榜单行`profit_rate`12/12 相等。页 url 是带`portfolioId`、`cycleTime` 的 performance 请求，请求投影绑定组合和周期；`uta/details`成功响应的`traderAccountId`（12/12 等于榜单行 `traderUid`）不是本交易员时 getProfile 拒绝（与 bitget_cfd 相同）。不认证的指标与 type 1 相同。
同一来源两行契约：注册表主键是 (source_id, capture_contract)，所有读取都按契约名精确查找（start / finish、derive-boards、晋升迁移的预检），
没有按来源只取一行的读取；expected 集合、serving 读侧和发布打分读取函数体都不读它。迁移要求该来源恰好已有已评审的 type 1 一行，否则拒绝。
worker 与迁移先后都可以：迁移先到时旧 worker 不开 type 2 attempt；worker 先到时 type 2 的 start 被拒、照旧不带证据发布，type 1 不受影响。回滚
`scripts/maintenance/rollbacks/20261217162346_register_bitget_futures_uta_profile_capture_contract.rollback.sql`（已有 attempt 引用时拒绝；
要先于 `20261216123944` 的回滚执行）。PG17 证明：`npm run qa:bitget-futures-uta-profile-capture-contract-pg17`。

bitget_spot 没有契约：现货详情页的"表现"区不显示最大回撤，`POST /v1/trace/spot/public/uta/performance`
在 7/30/90 任一周期都没有回撤字段（2026-11-20 实测，样例 `spot-profile-capture-30.json`），板行也没有。
交易所不提供的值不自己推算，所以 bitget_spot 的回撤保持无证据。
