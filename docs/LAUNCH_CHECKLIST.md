# 上线清单

更新于 2026-11-13（迁移分类）；其余部分基于 2026-10-30 的核对。基于当前 main 的仓库内容核对，**没有查询生产**，所以无法确认生产实际状态。

完整步骤见 `V1_PRODUCT_STATUS_AND_PLAN_2026-08-03.md` 阶段 2。本文记录它和现状的差异，以及执行前要解决的问题。下列操作都需要 owner 另行批准，agent 不执行。

## 迁移清单：分类已完成，顺序见下

2026-11-13 起，2026-08-04 之后新增的迁移已全部分类，`scripts/qa/launch-inventory-gap.json` 为空列表。`launch-inventory-gap.test.mjs` 保证以后新增的迁移也必须先分类。分类写在 `scripts/maintenance/apply-launch-migrations.sh` 里：

- **predeploy**（161 个）：部署前，按清单顺序逐文件应用。
- **postdeploy**（93 个）：目标版本上线后才应用。
- **ADR-023 单文件**（`ADR023_SINGLE_FILE_MIGRATIONS`，2 个）：已分类，但执行脚本不会输出它们，`render-predeploy-one` 也会拒绝。每个都必须走 ADR-023 单文件通道，在下文规定的位置、各自的操作窗口里单独应用。
- **superseded**：永不重放。

`20260816151614_public_ranked_leaderboard.sql` 仍然影响最大：main 的榜单、详情和搜索都读 `public_ranked_leaderboard`。**已证实生产没有这个视图**（2026-11-11 UTC 只读取证），部署当前 main 后这些页面会拿不到排名数据。生产缺口与排练结果见 `LAUNCH_REHEARSAL_2026-11-11.md`；当时 17 个未分类迁移里 16 个未应用，全部 112 个缺口也记录在那里。

**钱包认领挑战表（迁移 `20261130182537`，postdeploy，bitmart 133327 之后，#786 #794）**：新建 `public.wallet_claim_challenges`，钱包认领的一次性挑战从 Upstash Redis 改存这张表（生产没有 Upstash 变量，认领一律 503）。只建新表和索引，开启 RLS、不加策略，只授权 `service_role`，`anon`/`authenticated` 无任何权限；不加触发器，不改已有对象，重复应用无变化。**顺序固定：本迁移 → 网站部署。** 网站先于本迁移上线时，挑战接口查不到表，记录错误日志（`missingTable: true`）并返回 503，与现在相同，不会更糟。回滚不需要动表：旧版网站不读它。PG17 证明：`npm run qa:wallet-claim-challenges-pg17`。

### ADR-023 单文件迁移的位置（不进有序清单）

**1. GMX PnL v2 两步：在 predeploy 第一个文件之前**

- `20261111194845_fix_gmx_source_contract_current_population.sql` 是 PREPARE，取代 `20260715231500`，原文件已标为 superseded。
- 应用它之后**紧接着**应用 `20260715232500_quarantine_gmx_mixed_pnl.sql`（CUTOVER），两步之间不插入其他迁移。
- 从 PREPARE 之前到 CUTOVER 记为 COMPLETE，GMX 采集和 compute-leaderboard 必须一直停止（V1 期间本来就是停止的）。
- 两步都完成后，才开始 predeploy 第一个文件 `20260716111600`。这是 2026-11-11 整库排练实际跑通的位置。CUTOVER 会改 `public.leaderboard_ranks`，排练没有覆盖"先跑 predeploy 里的 codec 重建再做 CUTOVER"这个顺序。
- 结果：GMX 退出公开排名，直到按 v2 重新抓取。

**2. 记录/发布链：插在 predeploy 中间**

- 时机：predeploy 应用到 `20261111133300_retire_legacy_token_rankings_cron_api.sql` 且 exact 之后、`20261111135302` 之前。
- 按顺序逐文件应用：`20261111134937_record_provenance_clocks_prod_reader.sql`（取代 `20260803090000`，原文件已标为 superseded）→ `20260803100000_record_surface_publication_substrate.sql` → `20260803101000_verified_position_history_publication_writer.sql`。
- 硬约束：predeploy 里的 `20260804052000_fail_closed_unbound_copier_aggregates.sql`，其 preflight 只认 134937 写入的 copier aggregate 函数体。134937 没有 exact 时，052000 一定失败。
- 依据：`V1_EXECUTION_STATUS_2026-08-03.md` 第 112、114、120 条规定这条链必须单文件执行，不能批量重放，并且要和 bridge 部署交替进行。
- postdeploy 的 `20261111192134` 把 `20260803100000` 安装的 raw-object 守卫列入允许清单。这条链跑或不跑，192134 都能通过。

**040440 的位置（2026-11-14 已定，owner 授权代为决定）**：按 `V1_EXECUTION_STATUS`（先部署 RAW-only bridge SHA 并排空 legacy 调用，再冻结），前向替代 `20261111135144` 已从 predeploy 移到 **postdeploy 第一个**。依据：当前 main 不读写 `trader_position_history`、`tph_*`、`create_next_tph_partition`（只有 `database.types.ts` 声明），部署后冻结不会破坏任何调用方；predeploy 其余文件和其他 postdeploy 文件都不引用这些对象。**上线前必须**在恢复出的生产备份上按新顺序完整重排练一次（11-11 排练的是旧顺序）。另外，`20260804041000`、`20260804042000` 早于清单的分类起点，不在任何阵列里，仍按 V1_EXECUTION_STATUS 的单文件流程处理；五个较晚的 `20260803*` 文件见下面第 3 段。

**3. 身份/凭据五个文件：记录/发布链之后，逐个单文件应用（2026-11-30 登记，#432）**

- 为什么登记：2026-11-30 对生产做了只读核查，这五个文件都不在 `supabase_migrations.schema_migrations` 里，它们建的对象也都不存在，而已部署的代码在调用它们。结果是账号数据导出返回 500，交易所 API key 绑定/解绑、交易员认领的提交/审核/取消/激活、关联交易员管理、后台产品指标都不可用。它们早于清单的分类起点，原来不在任何阵列里，`apply-single-file` 会拒绝。现在登记在 `SINGLE_FILE_CHANNEL_MIGRATIONS` 末尾（不进有序清单，`status` 也不列出它们）。
- 前置：`20261111134937`、`20260803100000`、`20260803101000` 已在生产。
- 顺序（`V1_EXECUTION_STATUS_2026-08-03.md` 第 112–113 条、`V1_PRODUCT_STATUS_AND_PLAN_2026-08-03.md` 第 117 行）：`20260803211000_b2c_activation_v2.sql` → `20260803211500_trader_authorizations_server_only.sql` → `20260803212000_legacy_portfolios_v1_retirement.sql` → `20260803213000_trader_claim_v2_rpcs.sql`（Claim Phase A）→ Phase A 冒烟（challenge → submit → reviewing → reject/cancel）→ `20260803214000_trader_claim_v2_cutover.sql`（Claim Phase B）。Phase B 的 preflight 在 Phase A 的对象不存在时会拒绝；A 和 B 不能连着批量跑。`apply-single-file` 对通道里每个非链首文件，在事务内、拿到 ledger 锁之后检查它在 `SINGLE_FILE_CHANNEL_MIGRATIONS` 里的前一项已记入 ledger（按版本或名字），否则拒绝；冒烟这一步脚本管不到，要人工确认。
- Portfolio 退休的前提是 `user_portfolios` 没有任何所有者行；2026-11-30 生产 `count(*)` 为 0。
- 会改数据的地方，应用前先只读数一下：authorization 会把不符合 V1 绑定契约的 `user_exchange_connections` 活跃行设为 `is_active = false`（保留密文），并吊销没有唯一对应连接的活跃 `trader_authorizations`；Phase B 会把非 V2 写入的 `pending`/`reviewing` 认领改为 `expired`。
- **Phase B 之后紧接着应用 postdeploy 的 `20261129190425_restore_profile_notification_acl_after_claim_cutover.sql`**：Phase B 早于 predeploy `20260816130000` 写成，它按自己的旧白名单重建 `user_profiles` 的 authenticated UPDATE 列权限，会把 `notify_trader_events`、`email_digest` 两列重新开放给浏览器直写，抵消 130000 的隔离（PG17 已复现）。这个文件只把这两列的浏览器 INSERT/UPDATE/REFERENCES 再收回，不动别的权限和数据；Phase B 未应用时它的 preflight 会拒绝，重复应用无变化。
- 锁：Phase B 对 `trader_claims`、`verified_traders`、`user_linked_traders`、`user_profiles`、`user_exchange_connections`、`trader_authorizations` 和 `arena.traders` 取 ACCESS EXCLUSIVE（lock_timeout 5 s），并在 `arena.traders` 上加一个行级触发器。要在两次榜单发布之间应用；超时不改任何东西，可以重试。

### postdeploy 的数据修复

`20261115142045_clean_derived_formal_win_rate_scoped_probe.sql`（#441）：

- 它不改契约，旧代码在它之后照常运行。问题是旧写入方会把它清理的值重新写脏：60f4cc288 之前的 BTCC 解析器和 bf3fa8a4d 之前的链上补全。
- 所以它放在 postdeploy，并且只能在带这两个修复的 ingest worker 版本替换掉所有旧写入方之后应用。
- 位置在 `20261111192134` 之前（两者互不依赖，192134 保持最后），并且要早于下一次 derive-boards 和榜单发布。BTCC 派生的 7/90 榜单需要在发布前先跑一次 derive-boards。

8 月文档里的 "122 项 predeploy" 只是下界，不能直接使用。

## 与 8 月文档的其他差异

| 项目                 | 8 月文档         | 现状                                |
| -------------------- | ---------------- | ----------------------------------- |
| 文档引用的 15 个迁移 | 存在             | 仍全部存在                          |
| 工作流数量           | 17 个            | 15 个                               |
| 迁移文件             | 未统计           | 611 个，其中 191 个不是纯时间戳命名 |
| Supabase Preview     | 要求从空环境通过 | 仍失败，从零重放迁移会报错          |

## 执行顺序

1. **数据安全**：完成备份并恢复验证；处理 R2 公开桶。_关键数据层（账号、内容、订阅）已于 2026-11-14 完成加密备份并通过恢复演练，见 `BACKUP_CRITICAL_TIER.md`；行情数据的整库备份和 R2 公开桶仍未处理。_
2. **托管恢复**：确认 Supabase 恢复；轮换数据库密码和其他 provider 凭据。
3. **恢复环境**：准备约 100GB 的隔离 PG17，认证旧备份和新备份。
4. **迁移顺序**：分类已完成；解决上一节"仍需 owner 定的冲突"，按上一节的位置安排两段 ADR-023 单文件迁移。
5. **排练**：先在 staging 按顺序应用迁移并部署同一个提交。
   - **部署前的两项只读取证**（owner 授权精确查询后由发布负责人执行）：
     - **连接池证书链**：在每台 worker 主机上，用 `worker/certs/supabase-root-ca.crt` 跑 `openssl s_client -starttls postgres … -verify_return_error`（命令见 #474），必须得到 `Verify return code: 0 (ok)`，否则不部署。
     - **采集总数对账**：对 #477 新增 attempt-bound 采集的 14 个来源，各做一次真实采集，比对上游报告的总数和实际翻页取到的行数。不一致的来源在新 worker 上会直接停发；先修来源配置（page_size、原生窗口），或把它移出采集契约。
6. **生产**：按 ADR-023 单文件应用迁移，部署 staging 验证过的同一提交。
7. **观察**：网页金丝雀、支付金丝雀，写入截止后至少等待 48 小时再开放榜单。
8. **恢复 worker**：单 worker 金丝雀，观察完整调度周期后再扩容。
9. **解除 NO-GO**：核心接口和数据新鲜度连续 24 小时正常，由 owner 决定。
10. **Beta**：分批邀请真实用户。

## 榜单空窗期（2026-11-14 已定，owner 授权代为决定）

迁移应用后，公开榜单只显示通过新鲜度校验的已封存数据。数据自 8 月起没有更新，所以从部署到 worker 恢复、首个周期发布之间，榜单为空。

- **不展示过期数据**：空窗期不回退到 8 月的旧排名，也不放宽新鲜度闸门。显示现有的如实空状态（`rankingsRefreshingTitle` / `rankingsRefreshingDesc`："Rankings are being refreshed… We only publish rankings after the latest exchange data passes verification"）。
- **不对外宣传，直到有数据**：执行顺序第 7–9 步完成之前（worker 单实例金丝雀跑完整调度周期，首个周期通过校验并发布，核心接口和新鲜度连续 24 小时正常），不做公开宣传，也不解除 NO-GO。
- **缩短空窗**：生产迁移和部署完成后，立即按第 8 步恢复 worker；它是空窗长短的唯一决定因素。

## 发布强制信任证据（#482，已合入）

发布现在必须有采集证据：上游报告总数且翻页对上（总数模式），或翻页到上游的结束信号、页码连续、无重复、榜单版本不变（穷尽模式）。没有证据的来源走单源隔离；一季里被隔离的来源超过一半就整季拒发。

- **覆盖**：约 30 个期望来源中登记了 23 个；其中 17 个经公开接口只读探测确认能出证据，6 个有风险（btcc 中段重排、okx_web3_solana 近实时更新、bybit_mt5 爬取约 1.7 小时、coinex 与 htx 两个因地域未验证）。
- **余量**：按 23 个算，7D/30D/90D 余量 5/6/6；只按 17 个算，余量 2/2/1。这两组数字已把 okx_futures、okx_spot、toobit_futures、xt_futures 算进期望集和出证据的来源，迁移 `20261116204359` 应用后才成立。未激活时，toobit/xt 不在 7D/30D 期望集，四个都不在 90D 期望集，余量会变成 4/5/4 和 1/1/-1，即 90D 严格口径整季拒发。okx 只有原生 90D，只进 90D 期望集；okx_futures 也是核心来源之一，90D 多了一个能避免"核心来源全缺"拒发的来源。
- **永久不进公开榜**：bitget_futures（尾页不稳定，凑不满总数）、hyperliquid 与 gmx（上游全量文件，截断由我们做）、gtrade、xt_spot、bitmart_futures；mexc、phemex 因 CDN 403 未能探测。
- **上线金丝雀的放行条件**：worker 首个完整周期后，7D/30D/90D 每个窗口实际出证据的来源都必须超过期望集的一半，且 binance_futures 与 bybit_copytrade 至少一个出证据；否则不开放榜单，先处理失败来源。
- **来源激活（2026-11-15 owner 已定）**：okx_futures、okx_spot、toobit_futures、xt_futures 改为 active/serving，采集区域改为 `local`。依据：2026-11-15 从本机只读探测 okx `public-lead-traders`、toobit `leaders-new`、xt `leader-list-v3` 均成功，无地域封锁，不再需要 VPS 出口。由 postdeploy 迁移 `20261116204359` 执行，排在 `20261115160917` 之后、`20261111192134` 之前，并且只能在带这些采集实现的 worker 上线之后应用：来源一激活就会排进 Tier-A，没有采集实现或没注册采集契约时 Tier-A 直接失败。四行都必须等于种子值加 160917 校正后的状态（okx/toobit 为 blocked_pending_vps/legacy/vps_sg，xt 为 inactive/legacy/local），否则整份迁移拒绝。`20261115160917` 仍按种子值校正 kucoin/okx 原生窗口、binance_web3_bsc 币种和 toobit/xt 的 page_size，生产值不一致时整份迁移拒绝。
- **币安榜单页大小（迁移 `20261118113319`，postdeploy）**：binance_futures 20→30、binance_spot 20→100，只改 `arena.sources.page_size`。依据：20 条/页时合约一个窗口 660 次请求约 35 分钟，期间榜单变动导致每次采集都有重复行、报告总数页间不一致，被采集可信门拒绝。30 / 100 是接口实际返回的上限（2026-11-18 本机真实浏览器只读实测：请求 100/200/500 时合约只返回 30 行、现货只返回 100 行，页间无重叠），配置超过上限会让每页都像短页、采集在第一页后结束。合约仍需约 440 次请求，单靠页大小不够。
- **能力表刷新改写（迁移 `20261117204557`，postdeploy）**：原每 30 分钟的 pg_cron 刷新每次跑满 600 秒超时，并在整点、半点后的十分钟内持锁，会挡住采集 worker 启动时的建分区（2026-11-18 一次部署因此超过 300 秒交接时限而回滚）。应用本迁移前，采集部署的切换步骤要避开每小时 :00–:10 和 :30–:40；应用本迁移本身也要避开这两个窗口（等视图锁 5 秒，拿不到即整体回滚）。应用后刷新改为每小时 :17，生产只读实测新定义约 43 秒。
- **行级资格只要求 ROI 和 PnL（迁移 `20261122201611`，postdeploy；owner 2026-11-22 已定“全上榜”）**：只替换 `arena.leaderboard_rank_row_is_public_eligible` 的函数体。胜率、回撤可以为空（有值仍校验范围，回撤上界不含 100）；`score_completeness` 必须如实标明两项里有哪几项（两项都有为 `full`，有一项为 `partial`，都没有为 `minimal`）；只有 NULL 算缺失，0 是真实值。身份、非估算、非离群、`0 < arena_score <= 100`、ROI/PnL 范围、48 小时新鲜度都不变。新规则是旧规则的超集，现有榜单和旧版算分 worker 不受影响。迁移只接受现行函数体（sha256 `aa87e834…f0df`）或自身（重放），否则整份拒绝；替换后核对属主、SECURITY、易变性、配置、ACL、注释与替换前一致。**部署顺序固定：本迁移 → 网站 → 算分 worker 设置环境变量 `PUBLIC_RANKING_ROW_ELIGIBILITY=roi_pnl` 并重新部署。** 代码默认是旧规则（`four_metrics`），合入和普通部署都不改变发布结果；新规则只在这一步显式打开。 算分 worker 先于本迁移上线时，封存会以“non-rank-eligible row”拒绝整季，上一次封存继续服务到 48 小时过期。算分 worker 先于网站上线时，旧读取端会把缺项行从每页去掉并截断翻页。回滚不回滚本迁移：去掉算分 worker 的环境变量 `PUBLIC_RANKING_ROW_ELIGIBILITY`（或设成 `four_metrics`）并重新部署，下一轮发布整季替换回四项齐全的名单。位置在 `20261111192134` 之前（192134 保持最后）。
- **公开视图追加两个标记列（迁移 `20261123021904`，postdeploy，紧随 `20261122201611`）**：`public.public_ranked_leaderboard` 末尾追加 `idle_window boolean`、`mdd_contradiction boolean`，取自 `leaderboard_ranks.score_factors`，只有键值是 JSON 布尔 `true` 才为 true，其余（包括 `score_factors` 为空或值不是布尔）一律 false，不会让视图报错。原有 35 列的顺序和类型、行集、`security_barrier=true`、`security_invoker=false`、属主、ACL、注释都不变。迁移只接受生产现行定义（`pg_get_viewdef` 摘要 `e7a040df…d0a7`）或自身（重放），否则整份拒绝；不 DROP。旧规则期间这两列恒为 false，网站表现不变。
- **首页人数与百分位只算有盈亏的行（迁移 `20261124225312`，postdeploy，排在 `20261122204058` 之后、`20261111192134` 之前；依赖 `20261123021904` 加的列）**：只动 `public.get_hero_stats()`：函数体多一个条件 `AND NOT ranked.idle_window`（90D 公开榜里只统计 `idle_window = false` 的行，只剩无交易行的来源不再计为一个榜），函数上的语句超时由 2 秒改为 5 秒。超时的依据：2026-11-25 生产只读实测，这条查询在 5,419 行上要 1,368 毫秒（全缓存命中），视图对每一行都要跑一次行级资格判定；放开后约 8,400 行，2 秒不够。5 秒是过渡，后续改为读取发布时记下的每来源非 idle 行数，不再逐行判定（另行处理）。返回列、SECURITY DEFINER、`search_path`、属主、ACL 都不变，函数上没有自定义参数。交易员主页的“超过 X% 交易员”用同一个人数做分母；无交易行排在所有有分数的行之后，所以有盈亏的人的排名就是在有盈亏的人里的排名，无交易行的排名大于分母，不显示百分位。迁移只接受现行状态（`20261114103025` 的函数体，sha256 `9462c36f…f944`，配置为 `search_path` 加 `statement_timeout=2s`；2026-11-25 已在生产只读核对一致）或自身（新函数体加 `statement_timeout=5s`，重放），两者混搭也拒绝，且要求视图已有 `idle_window` 列，否则整份拒绝；不 DROP。替换后配置必须恰好是 `search_path` 加 `statement_timeout=5s`。网站读这个函数的客户端超时同步调到 5.5 秒（`lib/data/hero-stats.ts`）。旧规则期间没有无交易行，返回值与替换前相同。**顺序：网站代码不依赖它（返回形状不变，先后都可以）；必须在算分 worker 切到 `roi_pnl` 之前应用**，否则首页人数和百分位会把无交易行算进去，直到本迁移应用且一小时缓存过期。算分 worker 切换后在生产上用 PR 说明里的只读语句再量一次耗时（函数超时 5 秒）。
- **期望来源集只含已注册采集契约的来源（迁移 `20261118113759`，postdeploy）**：没有有效 `arena.leaderboard_capture_contracts` 注册的来源（Tier-A 在任何会话前就拒绝它们，永远不会新鲜）不再计入赛季期望集，改列为 unsupported：每次发布写入 `arena.leaderboard_publication_unsupported_sources`，前台经 `public.public_leaderboard_unsupported_sources()` 读取并标"暂不支持"。>50% 新鲜规则作用于缩减后的期望集；"核心来源全挂"规则不变（未注册的核心来源仍算不新鲜）；缩减后少于 8 个来源时以 `expected_set_below_floor` 拒绝发布。必须在带下限与 unsupported 记录的编排器上线之后应用；应用后当前 serving head 的期望集与实时集不再相等，要等下一次发布才重新上榜。
- **Tier-A 窗口回执接受穷尽完整性（迁移 `20261118161307`，postdeploy）**：`arena.record_tier_a_execution_window_receipt` 原来只接受 `terminal_state = 'complete'`，穷尽模式来源（okx_futures、okx_spot、binance_web3_bsc，以及以后的穷尽/报告总数漂移来源）每次发布成功后记回执都报“evidence is incomplete or mismatched”，worker 把已提交快照和证据的任务记为失败。本迁移只加一条分支：与 `20261115141050` 相同的穷尽结果形状且 `arena.leaderboard_outcome_exhaustion_bound` 成立。worker 启动门同时接受旧、新两个函数体摘要，所以必须先上线带该启动门的 worker 版本，之后任何时候应用本迁移都安全；旧 worker 遇到新函数体会在启动门失败。
- **币安改由本机采集（2026-11-17 owner 已定）**：binance_futures、binance_spot 的采集区域由 `vps_sg` 改为 `local`（迁移 `20261117204948`，postdeploy），其余字段不变。依据：SG 节点未运行导致两源过期；2026-11-18 从本机用真实浏览器按适配器的预热方式只读探测，合约榜（7/30/90 天，total 13127）、现货榜（total 2469）、合约详情/曲线、现货详情均返回 `000000`。bitmart_futures 仍留在 `vps_sg`（本机被 Turnstile 拦，curl 403）。
- **blofin_spot 详情采集契约（迁移 `20261120235710`，postdeploy）**：登记 `blofin_spot-profile-capture@1`，认证现货详情接口 `/sapi/v1/spot_copy/trader/stat/indicators` 的分周期胜率（`win_ratio_all`）和交易次数（`trades`）；回撤不登记（空仓账户在 7/30/90 天返回同一个非零值，不是所选窗口的值）；榜单行的回撤就是同一个数，不是独立证据，周期内零成交的行不把回撤当周期指标（另一处改动实现）。必须在带现货详情路由和同一契约文档的 worker 上线之后应用；旧 worker 不抓现货详情，也不开采集记录。每轮深抓覆盖全榜（约 150 人 × 3 个周期）。2026-11-20 公开只读实测：所选周期内有成交、因而有胜率的交易员只有 3 / 8 / 17 人（7D / 30D / 90D），其余人周期内零成交，交易所返回的胜率是 "0"，解析器按"无胜率"留空。
- **bitget_spot 实时榜单穷尽契约（迁移 `20261124114433`，postdeploy）**：在 `arena.leaderboard_exhaustion_contracts` 登记 bitget_spot，采集读到短页或空页结束，用报告总数漂移（`reported_total_drift`）证明完整：各页报告总数的极差、不重复行数与最后一次总数之差、跨页重复行数都不超过最后一次总数的 0.35%（`max_drift_bps` 35，5,415 人时 18 行），且不超过 20 行（`max_duplicate_rows`）。依据：现货榜约 5,400 人、181 页，一个周期约 8 分钟，翻页期间名次变动，总数模式每轮都因 2–4 条跨页重复被拒，见证过期导致整季下线。2026-11-24 公开只读实测 8 遍（7/30/90 天，按采集节奏 2.5 秒一页）：每遍都在第 181 页出现真正的短页（15 行），第 182 页为空页；报告总数极差 0–1；重复 1–6 条，漏掉的行数相同。允许量取实测最大值的 3 倍，它同时是“判为完整的采集最多可能漏掉的行数”。必须排在 `20261118114230` 之后；带该声明的 worker 上线与本迁移应用都完成之前，bitget_spot 的采集照旧被拒。bitget_cfd、bitget_futures 不登记，行为不变。登记表强制 RLS 且只有只读策略，应用迁移的角色需要 BYPASSRLS。PG17 证明：`npm run qa:bitget-spot-live-board-pg17`。
- **okx_web3_solana 实时榜单穷尽契约（迁移 `20261130111007`，postdeploy，排在 `20261118114230` 之后，#713、#882）**：在 `arena.leaderboard_exhaustion_contracts` 登记 okx_web3_solana（与适配器 `OKX_WEB3_LEADERBOARD_EXHAUSTION` 逐字相同）：读到短页或空页结束，`data.totalCount` 只作漂移证据，页总数极差、|最后总数 − 去重钱包数|、跨页重复都不超过 min(⌊最后总数 × 1%⌋, 40)（`max_drift_bps` 100、`max_duplicate_rows` 40；12-03 的 7D 3,815 人时为 38 行）。带该声明的 worker 已上线（#723），本迁移是它缺的另一半：未登记时 worker 认为证明成立、数据库不认，`arena.record_leaderboard_exhaustion_evidence` 报 23514，7D 每轮定稿失败，自 08-16 起没有新快照。#882 之后 worker 定稿前先核对登记，未登记时 attempt 结为 processing_failed 并写明原因，不再停在 started；但要恢复采集仍须应用本迁移。来源是 `serving_mode = 'shadow'`，不在任何期望集里，不改任何 serving 行，无需服务连续性步骤。前几个周期可能被计数门 GATED（上次快照 08-16 与现在人数差距大），按 #723 说明处理。登记表强制 RLS 且只有只读策略，应用迁移的角色需要 BYPASSRLS。PG17 证明：`npm run qa:okx-web3-solana-live-board-pg17`。
- **bitget_cfd 每人一行（迁移 `20261127101312`，postdeploy）**：穷尽证明新增可选的 `identity_merge`（按身份合并，取名次最好的一行），并用它登记 bitget_cfd。CFD 榜每行是一个组合，一个交易员可以带两个组合（type 1 跟单组合和 type 2 UTA 组合），同一个 traderUid 出现两行；采集按 traderUid 去重，总数模式因此从 2026-11-24 起每轮都报 population=partial。证明按 portfolioId 计：每个组合恰好读到一次（零重复）、组合数等于最后一次报告总数（`max_duplicate_rows` 0，组合重复零容忍）；翻页期间报告总数允许变动最后总数的 0.6%（`max_drift_bps` 60：7D 191、30D 220、90D 224 都是 1 行，三个窗口都只容忍变 1；取 60 而不是 50，是为了让 7D 的 191 也能容忍 1，50 时 ⌊191×0.5%⌋=0。依据：实测 12 次窗口读取里有 1 次（90D）总数在 224 和 225 之间变动）；被接受的人数等于不同 traderUid 数，manifest 的去重行数必须等于合并掉的组合数。每个 traderUid 只保留名次最好的组合，该行在 trader_stats extras 里记 `ranked_portfolio_id`、`ranked_portfolio_type`、`merged_portfolio_count`。这是在多个真实组合里选了最好的一个，不是此人的整体表现。2026-11-27 公开只读实测 4 遍（每页 2.5 秒）：7D 191 个组合 / 188 人，30D 220 / 218，90D 224 / 222，各遍一致，都以短页加空页结束。本迁移替换 `20261118114230` 写入的两个函数体（预检核对其摘要，其他函数体一律拒绝），未声明 identity_merge 的契约走原路径、结果逐位不变（PG17 证明里对 7,681 个用例比对迁移前后）。必须排在 `20261118114230`、`20261124114433` 之后；带该声明的 worker 上线与本迁移应用都完成之前，bitget_cfd 的采集照旧被拒。登记表强制 RLS 且只有只读策略，应用迁移的角色需要 BYPASSRLS。迁移序号第 47 位（排在 46 = #578 之后）。PG17 证明：`npm run qa:bitget-cfd-one-row-per-trader-pg17`。
- **signed_boundary 穷尽证明（迁移 `20261130132622`，postdeploy）**：为 bitget_futures（#715）新增证明类型，只证明“收益率不为 0”的人群：榜单按收益率降序读到第一行收益率 ≤0 的页、再按升序读到第一行 ≥0 的页；两段边界之前的页必须满页且全部在范围内，边界页上边界之后不得再出现范围内的行，任何逆序都判不完整；范围外的行单独计数（`scope.excluded_rows`），不算拒收；每段首页和边界页重读后范围内的行和边界位置必须一致；不允许重复（`max_duplicate_rows` 0），可选按 traderUid 一人一行。2026-11-30 公开只读实测（每窗口两方向各 3 遍，共 470 次请求）：7D 491+459、30D 405+701、90D 588+1,044 行，三遍集合、顺序、数值完全一致，18 次读取逆序 0 次。本迁移以 `20261130120413`（#739）写入的两个函数体为底稿（保留 gtrade 的 list_path [] 和 bitfinex 的 ranked_snapshot 分支，预检核对摘要），只加 signed_boundary 分支；已登记来源的判定逐个不变（PG17：通用用例网格，加 gtrade、bitfinex、bitget_cfd 各自的用例，迁移前后逐个比对）。证明要求的终止原因沿用已有的 `cursor_exhausted`（不改被 worker 启动门钉住的 `arena.leaderboard_acquisition_outcomes` 的 CHECK，见 #569）；终止原因只是标签，范围是否完整由 signed_boundary 声明和页事实证明。本迁移不登记任何来源，登记 bitget_futures 和双向采集另走后续迁移和 worker 发布，在那之前没有结果能按本证明判完整。紧排在 `20261130120413` 之后。PG17 证明：`npm run qa:signed-boundary-exhaustion-pg17`。
- **V4 穷尽结果接受 signed_boundary（迁移 `20261130140429`，postdeploy）**：bitget_futures（#715）按降序、升序两段读取，两段就是 V4（分区）manifest 的两个分区，完整性块记在 manifest 的 `acquisition_attempt.completeness` 里。原来 `arena.leaderboard_outcome_exhaustion_holds` 只接受 V3 尝试，本迁移让它同时接受 V4：尝试的采集契约是 V3 或 V4、manifest RAW 的契约与尝试一致；V4 只接受 signed_boundary 声明，V3 只接受其他声明（单序列读取永远不是两段）。函数其余条件、表、CHECK、触发器、登记、属主和授权都不变；`arena.leaderboard_acquisition_outcomes`（worker 启动门钉住）不动。调用方 `rank_publication_trust_evidence`（最新版 `20261128214042`）和 Tier-A 窗口回执已接受 V4，不用改；指标信任授权只接受 @2/@3，V4 采集不进指标信任，也不用改。预检要求 `20261130132622` 已应用，且只接受 `20261115141050` 的函数体（摘要 `28b91cbf…`，PG17 实测）。紧排在 `20261130132622` 之后。没有来源登记 V4 signed_boundary 契约之前，任何结果都不变。PG17 证明：`npm run qa:outcome-exhaustion-v4-pg17`。
- **bitget_futures 登记 V4 采集契约（迁移 `20261201005542`，postdeploy，紧排 `20261130140429` 之后，#805）**：在 `arena.leaderboard_exhaustion_contracts` 登记 `BITGET_FUTURES_LEADERBOARD_EXHAUSTION`（signed_boundary + segment_reread，行键 portfolioId/traderUid，零重复，按 traderUid 一人一行），在 `arena.leaderboard_capture_contracts` 登记 manifest@4（bitget_futures 只有这一条采集登记）。**顺序固定：带 #764 采集代码和 #805 启动门的 worker 在所有节点上线 → 本迁移。** 启动门读所有 manifest@4 登记，旧版只认两个机器人，本迁移之后旧 worker 一重启就失败关闭。服务连续性：bitget_futures 是 active+serving，登记后立刻进入 expected 集合；同一事务里把它在每个已封存 serving head 未列出的周期插入 publication isolation（awaiting_first_capture，cohort 取 head 的）并写 isolated 事件，三周期照常服务，首轮成功发布后由发布流程照常解除。计数基线：V4 发布不带人口证明，旧快照（停在 8 月）按整榜口径计数，下移水平没有确认就会一直被挡；本迁移写 `meta.count_shift_ack` 7/30/90 = 945/1,099/1,626（11-30 取证范围内行数减合并人数）。确认只在连续 3 次一致抓取、且与该值相差 10% 以内时生效，所以首轮发布在第 3 个周期；若届时榜单已变动超过 10%，快照 meta 会记 `count_shift_pending.proposed_baseline`，按它改确认值。已有确认则整份拒绝，不覆盖。预检钉住 140429 的函数体（摘要 `018672fd…`，PG17 实测），并核对来源形状（bitget 适配器、futures、human、USDT、原生 7/30/90、页大小 30、numeric、无 boards）与启动门一致；重放或已有登记整份拒绝。只插行、改一个 meta 键，不动 192134 守护的表。试跑核对：应用前后 `arena.public_ranked_leaderboard_serving_seasons` 和各周期可见行数不变；worker 启动门查询返回 3 行且通过。PG17 证明：`npm run qa:bitget-futures-v4-registration-pg17`。
- **V4 榜单的可信判定（迁移 `20261202182549`，postdeploy，紧排 `20261201005542` 之后，#856）**：只替换 `arena.rank_publication_native_trust_evidence` 一个函数体（前置检查钉住 `20261128214042` 的函数体 sha256 `a2ab3a86…3ed5`，新函数体 `97cc43a8…796a`）。V4（manifest@4）发布不写 `arena.metric_trust_runs`，原规则因此把每个通过人数门的 bitget_futures 榜判为 untrusted 并隔离（12-02 的 90D 两轮都是这样）。新规则对 manifest@4 的榜改为核对发布事务写进快照 `meta` 的三项绑定（`source_run_id`、`manifest_raw_object_id`、`acquisition_contract`）与该次采集结局一致，manifest 原始对象仍在且仍是这次采集自己的清单（未隔离、角色与内容哈希相符），并且同一次采集没有绑定第二个通过人数门的榜；完成 / 穷尽证明、原始载荷一致、不在证据保留清理中这三项条件不变。V3 榜的判定逐字不变，不改表、权限和调用方。应用前先在生产单事务试跑并核对三个赛季的 serving 人数不变；应用后下一轮排名发布里 bitget_futures 不应再以 untrusted 出现。回滚：`scripts/maintenance/rollbacks/20261202182549_rank_publication_trust_accepts_v4_attempt_bound.rollback.sql`（恢复后 bitget_futures 在下一轮发布重新被隔离，其他来源不受影响）。PG17 证明：`supabase/migrations/__tests__/rank-publication-trust-accepts-v4-attempt-bound.pg17.sh`。
- **bybit_mt5 抓取限速第 1 步（迁移 `20261202191203`，postdeploy，排在 `20261130224628` 之后，#860）**：只把 `arena.sources` 中 bybit_mt5 的 `rate_budget_ms` 从精确的 2500 改为 1000（其他值拒绝）。一轮 2052 页原需 1h50，翻页期间名次移动留下 96 行缺口，超过穷尽允许量，信任门拒收；缩短抓取而非放宽信任门。只改一行数据，不改目录、不动公开榜单，无需部署。回滚：`scripts/maintenance/rollbacks/20261202191203_bybit_mt5_rate_budget_step1.rollback.sql`。
- **bingx_futures 抓取限速第 1 步（迁移 `20261202212025`，postdeploy，排在 `20261202191203` 之后，#867）**：只把 `arena.sources` 中 bingx_futures 的 `rate_budget_ms` 从精确的 2500 改为 1000（其他值或缺行时拒绝）。全量榜约 92 页，榜单会不定期重算，翻页中途撞上的那一遍会被完整性校验拒绝；缩短单遍时长（约 5 分钟→约 2.5 分钟）而非放宽校验。只改一行数据，不改目录、不动公开榜单，无需部署；在 #711 的采集上线前这个值不会被用到。回滚：`scripts/maintenance/rollbacks/20261202212025_bingx_futures_rate_budget_step1.rollback.sql`。
- **bingx_futures 采集契约登记（迁移 `20261202212443`，postdeploy，排在 `20261202191203` 之后，#711）**：登记 bingx_futures 的指标契约（7/30/90 各自的 roi、pnl 字段，USDT）、穷尽契约（`reported_total_pages`，行主键 `traderAccountGradeVO.uidAndApi`，首页重读，重复上限 0）和 V3 采集契约；`expected_count` 2511→1012（12-03 实测可见账户数）。不替换任何函数。7D/90D 的成员和名次取自 30 天榜，不是独立排行。bingx_futures 是 shadow，不进任何 expected 集合，不动公开榜单；不是 shadow、或来源行与 12-03 只读记录不符时整体拒绝。必须和带 bingx 采集实现的抓取程序版本一起上线。本机 PG17 验证：`npm run qa:bingx-capture-contract-pg17`。
- **bitfinex 分页类型改为 numeric（迁移 `20261203110711`，postdeploy，排在 `20261202212443` 之后，必须晚于 `20261130120413`，#881）**：`20261130120413` 登记了 bitfinex 的三类契约并把 page_size 改为 2500，但没改 `pagination_kind`；生产该列为空（12-03 只读），适配器在发请求前就拒绝，7D/30D 自 08-16 起每轮失败。本迁移只把 bitfinex 这一行的 `pagination_kind` 从空改为 `numeric`（单次请求按第 1 页绑定，清单页位置 `page_index` 只与 numeric 兼容，hyperliquid 同例）。来源行与 12-03 只读记录不符（adapter、active、shadow、USD、page_size 2500、expected_count 211、{7,30}、rate_budget 2500、12h、meta 关键键）、三类契约未登记、或已不是空值（含重放）时整体拒绝。不改目录、不动公开榜单（bitfinex 是 shadow），worker 下次读来源即生效、无需部署；不放宽任何信任门。回滚：`scripts/maintenance/rollbacks/20261203110711_bitfinex_numeric_pagination_kind.rollback.sql`。本机 PG17 验证：`npm run qa:bitfinex-pagination-kind-pg17`。
- **mexc_futures 详情采集契约（迁移 `20261201102006`，postdeploy，排在 `20261201005542` 之后，#809）**：在 `arena.profile_capture_contracts` 登记 `mexc_futures-profile-capture@1`（sha256 `e4fe57da…09bcb7`），**只登记 30D**：认证 `GET copyFutures/api/v1/trader?intervalType=THIRTY_DAYS` 返回的 ROI（`data.roi`×100）和 PnL（`data.pnl`）。mexc 只有 7D 原生榜，30D/90D 由 Tier-B 详情派生；没有登记时 derive-boards 一直走旧模式（unproven-legacy），发布判 untrusted，不会公开。登记后 30D 改走证据模式（覆盖率只数已证明的行，比旧模式严），90D 仍是旧模式、不公开：没有录到 NINETY_DAYS 响应，生产唯一样本 7/30/90 值逐位相同，不能排除接口忽略 intervalType，要等录到真实 90D 响应并证明随窗口变化后再扩。胜率、回撤、交易次数不登记。只插一行，不动表、函数、授权；expected 集合和 serving 读侧都不读这张表，登记前后各周期公开行数不变（PG17 证明，含 #508 形态的对照组）。worker 与迁移先后都可以：迁移先到时旧 worker 不开 attempt；worker 先到时每次 start 被拒、照旧不带证据发布。回滚 `scripts/maintenance/rollbacks/20261201102006_register_mexc_profile_capture_contract.rollback.sql`（已有 attempt 引用时拒绝）。PG17 证明：`npm run qa:mexc-profile-capture-contract-pg17`。
- **机器人头部卡接受「中性」方向（迁移 `20261130110208`，postdeploy，排在 `20261121000026` 之后、`20261122204058` 之前）**：Bitget 合约网格机器人新增第三种方向，上游 `direction=3`（中性网格，`secondStrategyType=11`，#691）。worker 把它映射为 `neutral`，发布契约只在合约网格板接受它；`public.arena_bot_header` 原来只认 `long`/`short`，中性机器人的头部卡整张返回空。迁移只把这一处枚举改为 `('long','short','neutral')`，其他判定、签名、返回键、属主、ACL 都不变，未知值仍返回空。只接受 `20260728123000` 的函数体（md5 `1b69906b…`，2026-11-30 生产只读核对一致）或自身（重放），否则整份拒绝。网站与 worker 都不依赖它的先后；两边都上线前，中性机器人只是没有头部卡。回滚 `scripts/maintenance/rollbacks/20261130110208_bot_header_accept_neutral_direction.rollback.sql`；PG17 证明 `npm run qa:bot-header-neutral-direction-pg17`。
- **评分输入包分段读取（迁移 `20261130113729`，postdeploy，排在 `20261130120413` 之后、`20261122204058` 之前，#727）**：评分 worker 一次读完整季评分输入包，生产约 20 秒（每季 1.0–1.2 万行），超时 30 秒，约 1.7 万行就会超时，放开每来源上限前必须先解决。迁移新增分段函数（按来源、大来源再按名次区间）、分段列式函数和分段计划函数；原三个三参数函数改为以“全部过滤为空”调用分段函数，输出逐字节不变（PG17 证明）。部分读取只允许在 REPEATABLE READ 事务里（否则 SQLSTATE 25001），所以同一季所有分段读的是同一个快照；worker 在发布事务之前开一个 REPEATABLE READ READ ONLY 事务读完所有分段（每段约 3,000 行、单次超时仍 30 秒），并读一次“排除全部已计划来源”的余量必须为空。只接受 @6（`20261129122803`）、`20261122154211`、`20261127103322` 的函数体或自身（重放），之后不得重放这三个迁移。worker 会探测计划函数，没有就照旧一次读，所以迁移和 worker 先后都可以。回滚 `scripts/maintenance/rollbacks/20261130113729_score_bundle_platform_segments.rollback.sql`；PG17 证明 `npm run qa:score-bundle-segments-pg17`。
- **发布计数：按来源记录空窗名次数（迁移 `20261130122719`，postdeploy，排在 `20261130113729` 之后，#727）**：站点地图总数和交易所页"N 名已排名"原来按 `idle_window = false` 逐行数公开视图，耗时随上榜行数线性增长；封存的 `published_rank_count` 含空窗行，不能直接替换。迁移新增仅属主可读写的记录表、记录函数 `arena.record_publication_source_idle_counts`（按 cohort 的新鲜度证明逐来源数空窗已排名行，用公开视图同一表达式，每季只留最新 cohort）和公开读取函数 `public.arena_published_source_rank_counts`（当前服务来源的 published / idle / active，服务门同 `arena_visible_sources`，未记录时 idle/active 为 NULL）。纯新增，不改已有对象、不加触发器。worker 封存后在保存点里记录（失败只撤销这一步）；网站有记录就读封存计数，否则照旧数视图；两边先后都可以。回滚 `scripts/maintenance/rollbacks/20261130122719_publication_source_idle_counts.rollback.sql`；PG17 证明 `npm run qa:publication-idle-counts-pg17`。
- **USDx 分榜（迁移 `20261130114329` 第 1 步、`20261130114330` 第 2 步，postdeploy，排在 `20261130110208` 之后）**：#728，owner 决定 D4。第 1 步给 `public.leaderboard_ranks` 加可空列 `rank_board`（只改目录），公开视图末尾追加为第 39 列，替换 rerank / seal / proofs 三个函数体：名次按 (季, 分榜) 编号，分榜由 rerank 按 `arena.sources.currency` 盖章（USDx→`usdx`，USDT/USDC/USD→`usd`），seal 核对；分榜开关函数为 false，名次与现在逐行相同。只接受三个函数的既定函数体（生产 md5 2026-11-30 只读核对一致）和 `20261129122802` 的视图，或自身（重放）。第 1 步必须在读 `rank_board` 的网站上线之前应用。第 2 步只把开关改成 true，必须在网站、评分 worker 和设计文档 2.5 节的读取端都上线之后应用；不写任何行、不动 head，每季在下一次发布时原子切换。两步都不改 expected set、隔离、serving head。设计与上线顺序见 `docs/USDX_RANK_BOARD_DESIGN_2026-11-30.md`；回滚 `scripts/maintenance/rollbacks/20261130114329_usdx_rank_board_columns.rollback.sql`、`…/20261130114330_usdx_rank_board_split_on.rollback.sql`；PG17 证明 `npm run qa:usdx-rank-board-pg17`。
- **分榜 hero 人数（迁移 `20261130142226`，postdeploy，排在 `20261130114329` 之后、`20261130114330` 之前）**：#728。新增 `public.get_hero_stats_by_rank_board()`，按公开行的 `rank_board` 分组统计 90D 有表现的人数，作为个人页“超过 X% 交易员”徽章在分榜名次下的分母；各组之和等于 `get_hero_stats().trader_count`。只加一个函数，不动表、视图、head、隔离和 expected set；需要 `20261130114329` 的 `rank_board` 列，同名函数体不同则拒绝。网站可以在它之前或之后上线（之前时分榜名次的徽章保持隐藏）。回滚 `scripts/maintenance/rollbacks/20261130142226_rank_board_hero_counts.rollback.sql`；PG17 证明 `supabase/migrations/__tests__/rank-board-hero-counts.pg17.sh`。

## 上线前要确认的产品问题

- ~~`lib/config/product-facts.ts` 写死回退值 9,600 名交易员和 28 个榜单~~ **已解决（2026-11-14）**：回退值已删除。公开数字只在来自实时数据且大于 0 时显示，否则首页、登录页、价格页、关于页、API 文档页改用不带数字的文案；榜单为空时不再显示虚构数字。
- `Pro` 限时免费开关（`PRO_FREE_PROMO`）和 Stripe 正式环境何时切换。
- `hold` 档页面 `portfolio`、`tip`、`wrapped` 的去留。
