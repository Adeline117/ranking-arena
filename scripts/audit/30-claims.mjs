#!/usr/bin/env node
// 2.3 认领前后对比的前提：先数清楚到底有多少已认领交易员、多少条第一方（账户自有）数据。只读。
import { withReadOnly, saveOut, mdTable } from './_db.mjs'

await withReadOnly(async (q) => {
  const now = (await q(`SELECT now() AS now`))[0].now
  const one = async (label, sql) => ({ 项目: label, 数值: (await q(sql))[0].n })
  const rows = [
    await one('trader_claims 总行数', `SELECT count(*)::int AS n FROM public.trader_claims`),
    await one(
      'trader_claims 状态=verified',
      `SELECT count(*)::int AS n FROM public.trader_claims WHERE status = 'verified'`
    ),
    await one(
      'verified_traders 行数（已认领交易员）',
      `SELECT count(*)::int AS n FROM public.verified_traders`
    ),
    await one(
      'user_linked_traders 行数',
      `SELECT count(*)::int AS n FROM public.user_linked_traders`
    ),
    await one(
      'user_exchange_connections 行数（绑定的交易所 API key）',
      `SELECT count(*)::int AS n FROM public.user_exchange_connections`
    ),
    await one(
      'user_exchange_connections 其中 is_active',
      `SELECT count(*)::int AS n FROM public.user_exchange_connections WHERE is_active`
    ),
    await one(
      'trader_authorizations 行数',
      `SELECT count(*)::int AS n FROM public.trader_authorizations`
    ),
    await one(
      'trader_attestations 行数',
      `SELECT count(*)::int AS n FROM public.trader_attestations`
    ),
    await one('account_bindings 行数', `SELECT count(*)::int AS n FROM public.account_bindings`),
    await one(
      'arena.first_party_snapshots 行数（第一方账户快照）',
      `SELECT count(*)::int AS n FROM arena.first_party_snapshots`
    ),
    await one(
      'arena.first_party_snapshots 涉及交易员数',
      `SELECT count(DISTINCT trader_id)::int AS n FROM arena.first_party_snapshots`
    ),
  ]
  const statuses = await q(
    `SELECT status, verification_method, count(*)::int AS n FROM public.trader_claims GROUP BY 1, 2 ORDER BY 1, 2`
  )
  let md = `## 2.3 认领相关数据量\n\n测量时间：${now.toISOString()}\n\n` + mdTable(rows)
  md += `\ntrader_claims 按状态×验证方式：\n\n` + mdTable(statuses)
  saveOut('30-claims.json', { rows, statuses })
  saveOut('30-claims.md', md)
  console.log(md)
})
