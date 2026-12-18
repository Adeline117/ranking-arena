#!/usr/bin/env node
// 阶段 4A 第 4 项：线上 subscriptions 的 2 条记录是什么情况（只读，只查不改）。
// 用户 ID、Stripe ID 只显示前 8 位；不输出邮箱。
import { withReadOnly, saveOut } from './_db.mjs'

const mask = (v) => (v == null ? null : String(v).slice(0, 8) + '…')
await withReadOnly(async (q) => {
  const out = { now: (await q(`SELECT now() AS now`))[0].now }
  const subs = await q(`SELECT * FROM public.subscriptions ORDER BY created_at`)
  out.subscriptions = subs.map((s) => ({
    id: mask(s.id),
    user_id: mask(s.user_id),
    stripe_customer_id: mask(s.stripe_customer_id),
    stripe_subscription_id: mask(s.stripe_subscription_id),
    stripe_id_prefix: s.stripe_subscription_id
      ? String(s.stripe_subscription_id).split('_').slice(0, 1)[0]
      : null,
    tier: s.tier,
    plan: s.plan,
    status: s.status,
    current_period_start: s.current_period_start,
    current_period_end: s.current_period_end,
    cancel_at_period_end: s.cancel_at_period_end,
    canceled_at: s.canceled_at,
    entitlement_payment_id: mask(s.entitlement_payment_id),
    entitlement_trial_id: mask(s.entitlement_trial_id),
    created_at: s.created_at,
    updated_at: s.updated_at,
  }))
  const ids = subs.map((s) => s.user_id)
  out.user_subscription_status = (await q(`SELECT * FROM public.user_subscription_status`)).map(
    (r) => ({ ...r, user_id: mask(r.user_id) })
  )
  out.payment_history = (await q(`SELECT * FROM public.payment_history ORDER BY created_at`)).map(
    (p) => ({
      id: mask(p.id),
      user_id: mask(p.user_id),
      is_one_of_the_two_subscribers: ids.includes(p.user_id),
      stripe_invoice_id: mask(p.stripe_invoice_id),
      stripe_payment_intent_id: mask(p.stripe_payment_intent_id),
      amount: p.amount,
      currency: p.currency,
      status: p.status,
      created_at: p.created_at,
    })
  )
  out.stripe_manual_reviews = (
    await q(
      `SELECT object_type, action, reason_key, reason, state, user_id, created_at, resolved_at FROM public.stripe_manual_reviews ORDER BY created_at`
    )
  ).map((r) => ({
    ...r,
    user_id: mask(r.user_id),
    is_one_of_the_two_subscribers: ids.includes(r.user_id),
  }))
  out.counts = (
    await q(`SELECT (SELECT count(*) FROM public.stripe_entitlement_payments)::int AS stripe_entitlement_payments,
       (SELECT count(*) FROM public.stripe_events)::int AS stripe_events,
       (SELECT count(*) FROM public.stripe_subscription_state_events)::int AS stripe_subscription_state_events,
       (SELECT count(*) FROM public.stripe_trial_entitlements)::int AS stripe_trial_entitlements,
       (SELECT count(*) FROM public.stripe_payment_ownerships)::int AS stripe_payment_ownerships`)
  )[0]
  out.subscribers_profile = (
    await q(
      `SELECT id, created_at, (SELECT count(*) FROM public.user_profiles) AS total_profiles FROM public.user_profiles WHERE id = ANY($1)`,
      [ids]
    )
  ).map((r) => ({ id: mask(r.id), created_at: r.created_at }))
  saveOut('80-subscriptions.json', out)
  console.log(JSON.stringify(out, null, 1))
})
