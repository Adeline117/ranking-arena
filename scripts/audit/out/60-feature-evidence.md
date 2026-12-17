## 阶段 1 数据库证据

测量时间：2026-12-17T08:18:23.119Z

### E1 trader_sources 最近写入（详情页昵称/头像、OG 图、徽章、搜索回退在读）

| rows   | last_created             | last_seen                | last_refreshed           |
| ------ | ------------------------ | ------------------------ | ------------------------ |
| 246228 | 2026-11-17T01:49:07.745Z | 2026-11-17T01:49:12.312Z | 2026-06-29T22:23:27.096Z |

### E2 trader_profiles_v2 最近写入

| rows  | last_updated             | last_created             |
| ----- | ------------------------ | ------------------------ |
| 20187 | 2026-06-02T13:30:44.184Z | 2026-06-02T13:30:19.898Z |

### E3 当前 90D 展示交易员在 trader_sources 里的覆盖

| shown | in_trader_sources | with_handle |
| ----- | ----------------- | ----------- |
| 16293 | 8469              | 7284        |

### E4 快讯 flash_news 新鲜度

| rows  | last_published       | last_created             | last_24h | last_7d |
| ----- | -------------------- | ------------------------ | -------- | ------- |
| 46176 | 2026-12-17T07:19:10Z | 2026-12-17T07:55:28.337Z | 101      | 257     |

### E5 帖子：总量、最近发帖、机器人帖、近 30 天真人帖

| posts | last_post                | bot_posts | human_posts_30d | authors | deleted |
| ----- | ------------------------ | --------- | --------------- | ------- | ------- |
| 866   | 2026-03-17T00:48:15.662Z | 0         | 0               | 30      | 0       |

### E6 小组与成员

| groups | active_groups | members | last_group_created       |
| ------ | ------------- | ------- | ------------------------ |
| 23     | 21            | 211     | 2026-07-07T07:20:15.711Z |

### E7 评论、私信、通知

| comments | last_comment             | dms | notifications |
| -------- | ------------------------ | --- | ------------- |
| 355      | 2026-03-17T00:45:37.378Z | 11  | 232           |

### E8 用户与订阅

| user_profiles | new_30d | subscriptions | trader_follows | trader_alerts |
| ------------- | ------- | ------------- | -------------- | ------------- |
| 206           | 28      | 2             | 7              | 0             |

### E9 机构/工具目录残留表（前端无页面）

| institutions | institutions_last_update | tools | tools_last_update        | ratings |
| ------------ | ------------------------ | ----- | ------------------------ | ------- |
| 606          | 2026-02-17T22:02:13.028Z | 196   | 2026-02-17T22:02:13.487Z | 0       |

### E10 关键迁移是否已在生产 ledger

| version        | applied |
| -------------- | ------- |
| 20261214214314 | true    |
| 20261216222443 | true    |
| 20261215021901 | true    |
| 20261130182537 | true    |
| 20261216221541 | true    |
| 20261214205040 | true    |
| 20261215015225 | true    |

### E11 ledger 最新 5 条迁移

| version        | name                                             |
| -------------- | ------------------------------------------------ |
| 20261216222443 | feed_rpcs_live_engagement_drop_posts_hot_score   |
| 20261216221541 | drop_dead_market_tables_and_functions            |
| 20261216145654 | register_phemex_profile_capture_contract         |
| 20261216131438 | register_xt_futures_profile_capture_contract     |
| 20261216123944 | register_bitget_futures_profile_capture_contract |

### E12 posts.hot_score 列是否还在

| hot_score_column |
| ---------------- |
| 0                |

### E13 搜索身份物化视图

| rows  |
| ----- |
| 22867 |

### E14 公开榜单三个窗口展示人数与去重交易员数

| season_id | rows  | traders | sources |
| --------- | ----- | ------- | ------- |
| 30D       | 15381 | 15381   | 27      |
| 7D        | 15829 | 15829   | 25      |
| 90D       | 16293 | 16293   | 25      |

### E15 hyperliquid 是否在公开榜单

（无数据）
