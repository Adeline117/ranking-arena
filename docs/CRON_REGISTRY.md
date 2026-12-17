# 定时任务登记表（cron 路由的唯一清单）

`app/api/cron/` 下每个路由都必须在这里登记一行；`scripts/qa/cron-registry.test.mjs`
会核对两边完全一致。新增或删除路由时同步改这张表。

背景：`vercel.json` 没有 `crons`，V1 期间这些路由都不被调度。走 `withCron` 或
`v1CronExecutionGate` 的路由，带有效服务密钥调用也只返回 `410`。线上真正定时跑的
任务都在 worker 里：`worker/src/ingest/maintenance-standby.ts` 的
`MAINTENANCE_SCHEDULES`，打分与搜索同步在 `worker/src/scheduler.ts`。归类过程见
`docs/data-ledger/README.md` 第四轮（台账 D-12）。

类别：

- **仍需要**：功能还要，但 worker 里没有等价任务；将来搬进 `MAINTENANCE_SCHEDULES`
  （worker 在 V1 冻结中）。
- **待定**：取决于产品方向，定下来后再搬进 worker 或删除。
- **不是定时任务**：给外部调用的公开地址，保留。

| 路由                           | 类别                       | 做什么                                                                            | 去向 / 备注                                                                                          |
| ------------------------------ | -------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `cleanup-data`                 | 仍需要                     | 清理 public 下的临时数据（热帖、快讯、已读通知、日志、Stripe 事件等，各有保留期） | 搬进 worker 前要逐表核实还有没有写入方                                                               |
| `cleanup-report-evidence`      | 仍需要                     | 清理过期的举报证据上传                                                            | 举报上传仍在用，没有其他清理方                                                                       |
| `reconcile-subscriptions`      | 仍需要                     | 本地订阅与 Stripe 对账                                                            | webhook 只处理事件，对账没有替代                                                                     |
| `subscription-expiry`          | 仍需要                     | 到期提醒、经 Stripe 核实后降级、到期通知、移出 Pro 群                             | 本地赠送 Pro 到期已由 worker `maint:grant-expiry` 覆盖，其余部分没有                                 |
| `recount-follow-counts`        | 仍需要（低优先）           | 按 `user_follows` 重算关注计数                                                    | 关注与取关已走原子 RPC；剩下的漂移来源是注销账号时级联删除的关注边                                   |
| `daily-digest`                 | 仍需要（部分）             | 发送 web 侧告警缓冲的每日汇总                                                     | 与 worker 的 `maint:daily-digest` 同名但不是同一件事；pipeline_logs 成功率那部分随 cron 清理已无意义 |
| `stripe-readiness`             | 仍需要（或改为一次性检查） | 检查 webhook 事件订阅、价格就绪                                                   | 是否定时跑待 owner 决定                                                                              |
| `weekly-metrics`               | 仍需要（有重复实现）       | 每周用户增长等指标                                                                | 与关闭中的 `scripts/openclaw/weekly-metrics.mjs` 重复，只留一份                                      |
| `check-trader-alerts`          | 待定                       | 交易员提醒评估                                                                    | 提醒产品整体暂停（`TRADER_ALERTS_PUBLISHED=false`）；重开就在 worker 里新写，不重开就删              |
| `broadcast-trader-events`      | 待定                       | 交易员事件广播                                                                    | 同上                                                                                                 |
| `weekly-digest`                | 待定                       | 个性化周报邮件                                                                    | 同上                                                                                                 |
| `aggregate-daily-snapshots`    | 待定                       | 墓碑，没有可搬的代码                                                              | 有出处可查的每日快照生产方尚未确定（涨跌榜因此被隔离）                                               |
| `compute-leaderboard-watchdog` | 待定                       | 从数据库按赛季检查封存是否超过 3 小时                                             | worker 已有心跳与发布告警；这个路由的价值在于独立于 worker 主机                                      |
| `worker-heartbeat-check`       | 待定                       | worker 版本漂移、SG 节点磁盘、心跳表不可读告警                                    | 部分已由 worker 覆盖；同样是为了独立于 worker 主机                                                   |
| `health-check-all`             | 待定                       | 站外综合巡检（页面、接口、数据质量）                                              | 要不要保留站外巡检、放 GitHub Actions 还是删除                                                       |
| `data-reconciliation`          | 待定（倾向删除）           | 统计 `trader_sources` 里没有新封存的交易员                                        | 该表人群已冻结；按来源判断陈旧已由 worker 新鲜度哨兵负责                                             |
| `generate-profiles`            | 待定（倾向删除）           | 给冻结表 `trader_profiles_v2` 生成简介                                            | 要保留就得在 `arena.*` 上重写                                                                        |
| `warm-cache`                   | 待定（倾向删除）           | 预热首页榜单缓存                                                                  | 首页读取未命中时会自己回源                                                                           |
| `meta-monitor`                 | 待定（随 cron 清理删除）   | 只看 Vercel cron 写进 `pipeline_logs` 的记录                                      | 策略文件写明 worker 不在监控范围；cron 清完后一起删                                                  |
| `health-check`                 | 不是定时任务               | 给外部监控的公开地址，转调 `/api/health`                                          | 保留，可考虑挪出 cron 目录                                                                           |
