#!/usr/bin/env node
// 阶段 1 证据（只读）：功能表里"需线上核对"的条目对应的数据库事实。
import { withReadOnly, saveOut, mdTable } from './_db.mjs'

await withReadOnly(async (q) => {
  const now = (await q(`SELECT now() AS now`))[0].now
  let md = `## 阶段 1 数据库证据\n\n测量时间：${now.toISOString()}\n`
  const show = async (title, sql, params) => {
    let rows
    try {
      rows = await q(sql, params)
    } catch (e) {
      rows = [{ error: e.message }]
    }
    md += `\n### ${title}\n\n` + mdTable(rows)
  }
  await show(
    'E1 trader_sources 最近写入（详情页昵称/头像、OG 图、徽章、搜索回退在读）',
    `SELECT count(*)::int AS rows, max(created_at) AS last_created, max(last_seen_at) AS last_seen, max(last_refreshed_at) AS last_refreshed FROM public.trader_sources`
  )
  await show(
    'E2 trader_profiles_v2 最近写入',
    `SELECT count(*)::int AS rows, max(updated_at) AS last_updated, max(created_at) AS last_created FROM public.trader_profiles_v2`
  )
  await show(
    'E3 当前 90D 展示交易员在 trader_sources 里的覆盖',
    `SELECT count(*)::int AS shown, count(ts.id)::int AS in_trader_sources,
            count(*) FILTER (WHERE ts.id IS NOT NULL AND ts.handle IS NOT NULL)::int AS with_handle
       FROM public.public_ranked_leaderboard l
       LEFT JOIN public.trader_sources ts ON ts.source = l.source AND ts.source_trader_id = l.source_trader_id
      WHERE l.season_id = '90D'`
  )
  await show(
    'E4 快讯 flash_news 新鲜度',
    `SELECT count(*)::int AS rows, max(published_at) AS last_published, max(created_at) AS last_created,
            count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int AS last_24h,
            count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS last_7d FROM public.flash_news`
  )
  await show(
    'E5 帖子：总量、最近发帖、机器人帖、近 30 天真人帖',
    `SELECT count(*)::int AS posts, max(created_at) AS last_post,
            count(*) FILTER (WHERE author_id = '00000000-0000-0000-0000-000000000001')::int AS bot_posts,
            count(*) FILTER (WHERE created_at > now() - interval '30 days' AND author_id <> '00000000-0000-0000-0000-000000000001')::int AS human_posts_30d,
            count(DISTINCT author_id)::int AS authors,
            count(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS deleted
       FROM public.posts`
  )
  await show(
    'E6 小组与成员',
    `SELECT (SELECT count(*)::int FROM public.groups) AS groups, (SELECT count(*)::int FROM public.groups WHERE dissolved_at IS NULL) AS active_groups, (SELECT count(*)::int FROM public.group_members) AS members, (SELECT max(created_at) FROM public.groups) AS last_group_created`
  )
  await show(
    'E7 评论、私信、通知',
    `SELECT (SELECT count(*)::int FROM public.comments) AS comments, (SELECT max(created_at) FROM public.comments) AS last_comment, (SELECT count(*)::int FROM public.direct_messages) AS dms, (SELECT count(*)::int FROM public.notifications) AS notifications`
  )
  await show(
    'E8 用户与订阅',
    `SELECT (SELECT count(*)::int FROM public.user_profiles) AS user_profiles, (SELECT count(*)::int FROM public.user_profiles WHERE created_at > now() - interval '30 days') AS new_30d, (SELECT count(*)::int FROM public.subscriptions) AS subscriptions, (SELECT count(*)::int FROM public.trader_follows) AS trader_follows, (SELECT count(*)::int FROM public.trader_alerts) AS trader_alerts`
  )
  await show(
    'E9 机构/工具目录残留表（前端无页面）',
    `SELECT (SELECT count(*)::int FROM public.institutions) AS institutions, (SELECT max(updated_at) FROM public.institutions) AS institutions_last_update, (SELECT count(*)::int FROM public.tools) AS tools, (SELECT max(updated_at) FROM public.tools) AS tools_last_update, (SELECT count(*)::int FROM public.directory_ratings) AS ratings`
  )
  await show(
    'E10 关键迁移是否已在生产 ledger',
    `SELECT v AS version, EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations m WHERE m.version = v) AS applied
       FROM unnest($1::text[]) AS v`,
    [
      [
        '20261214214314',
        '20261216222443',
        '20261215021901',
        '20261130182537',
        '20261216221541',
        '20261214205040',
        '20261215015225',
      ],
    ]
  )
  await show(
    'E11 ledger 最新 5 条迁移',
    `SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version DESC LIMIT 5`
  )
  await show(
    'E12 posts.hot_score 列是否还在',
    `SELECT count(*)::int AS hot_score_column FROM information_schema.columns WHERE table_schema='public' AND table_name='posts' AND column_name='hot_score'`
  )
  await show(
    'E13 搜索身份物化视图',
    `SELECT count(*)::int AS rows FROM public.search_published_identities`
  )
  await show(
    'E14 公开榜单三个窗口展示人数与去重交易员数',
    `SELECT season_id, count(*)::int AS rows, count(DISTINCT (source, source_trader_id))::int AS traders, count(DISTINCT source)::int AS sources FROM public.public_ranked_leaderboard GROUP BY 1 ORDER BY 1`
  )
  await show(
    'E15 hyperliquid 是否在公开榜单',
    `SELECT season_id, count(*)::int AS rows FROM public.public_ranked_leaderboard WHERE source = 'hyperliquid' GROUP BY 1`
  )
  saveOut('60-feature-evidence.md', md)
  console.log(md)
})
