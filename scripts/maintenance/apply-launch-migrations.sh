#!/usr/bin/env bash

# Launch migration diagnostics and dormant ordered-channel candidate.
#
# Usage:
#   DATABASE_URL=... scripts/maintenance/apply-launch-migrations.sh status
#   scripts/maintenance/apply-launch-migrations.sh \
#     render-predeploy-one 20260721120000_metric_trust_shadow_gate.sql
#   dry-run-predeploy-one is a compatibility alias for the same render-only
#   command. dry-run-all and dry-run-recovery are disabled.
#   Inside an owner-opened launch window only (ADR-023 amendment 2026-11-14):
#   ARENA_LAUNCH_WINDOW_CONFIRM=... DATABASE_URL=... \
#     scripts/maintenance/apply-launch-migrations.sh \
#       apply-predeploy-one <first-missing-manifest-migration.sql>
#   ARENA_LAUNCH_WINDOW_CONFIRM=... DATABASE_URL=... \
#     scripts/maintenance/apply-launch-migrations.sh \
#       apply-single-file <single-file-or-postdeploy-migration.sql>
#   The bulk psql commands (apply-predeploy, apply-postdeploy, recovery) stay
#   disabled.
#
# ADR-023 names Supabase MCP apply_migration as the production channel for a
# single reviewed file. The launch backlog is 91 predeploy files (2.9 MB): it
# cannot be re-typed through that tool byte-exactly. Its 2026-11-14 amendment
# therefore opens the psql-backed ordered emitter for one operator, one file
# per invocation, under an explicit window attestation. Every invocation takes
# the same session advisory lock and locks the ledger, so two operators cannot
# interleave. The targeted preview performs no database access and only prints
# SQL; it never sends the migration body to production. Preview bytes come from
# one snapshot of the verified origin/main Git object, never the mutable
# worktree. Manually executing rendered ROLLBACK SQL can still advance sequences
# or trigger other non-transactional side effects and is not an approved path.

set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MIGRATIONS_DIR="$ROOT/supabase/migrations"
PRODUCTION_PROJECT_REF='iknktzifjdyujdccyhsv'
ORDERED_PREDEPLOY_RELEASE_SHA=''
ORDERED_PREDEPLOY_SNAPSHOT_DIR=''

# Order follows the 2026-11-11 whole-database rehearsal: 20261111* forward
# replacements take the slot of the original they supersede, and three inserts
# run where the rehearsal ran them (191927/191928 bracket 20260722053000;
# 140053 precedes 20260725016500). The record-provenance chain (20260803*) and
# the GMX source-contract pair (20260715231500/232500) stay outside this
# manifest on purpose; their replacements are classified explicitly in
# ADR023_SINGLE_FILE_MIGRATIONS below.
# 20261117130152 re-creates public.arena_metric_trust_release_readiness with
# one changed clause: the score-input encoder pin. 20261113014105 and
# 20261114101514 (earlier in this list) re-created the encoder with the
# PnL-domain guard spelled with jsonb_typeof, so the 20260722055000 pin on
# 'jsonb_path_query_array' reports metric_trust_object_contract missing and
# the ingest worker startup gate fails closed. The worker cannot start until
# it is applied, so it is predeploy; it reads no other launch object.
PREDEPLOY_MIGRATIONS=(
  20260716111600_atomic_group_application_review.sql
  20260716111700_group_application_read_write_boundary.sql
  20260716111800_group_creation_membership_write_boundary.sql
  20260716112100_channel_membership_server_boundary.sql
  20260716112300_atomic_content_report_submission.sql
  20260716113800_private_report_evidence_storage.sql
  20260716113900_atomic_group_membership.sql
  20260716114000_atomic_direct_message_send.sql
  20260716114100_atomic_group_member_moderation.sql
  20260716114200_atomic_direct_message_delete.sql
  20260716114500_atomic_comment_block_authorization.sql
  20260716114600_group_membership_identity_guard.sql
  20260716114700_atomic_group_join_requests.sql
  20260716114800_atomic_group_invites.sql
  20260716114900_atomic_deleted_account_group_purge.sql
  20260716152647_atomic_existing_channel_member_add.sql
  20260716154731_atomic_report_moderation_queue.sql
  20260716160000_report_moderation_operation_id.sql
  20260716161000_atomic_group_channel_create.sql
  20260716163000_atomic_single_report_resolution.sql
  20260716164000_group_application_operation_replay.sql
  20260716165000_atomic_group_mute.sql
  20260716170000_group_edit_application_operation_replay.sql
  20260716171000_group_member_read_privacy.sql
  20260716172000_group_subscriptions_server_authority.sql
  20260716173000_group_audit_log_read_boundary.sql
  20260716174000_group_subscription_expiry_owner_compat.sql
  20260716175000_atomic_group_dissolution.sql
  20260716176000_atomic_group_pass.sql
  20260716176100_group_premium_entitlement.sql
  20260716177000_atomic_pro_official_groups.sql
  20260716178000_user_profile_write_authority.sql
  20260716178100_atomic_post_child_interactions.sql
  20260716179000_user_profile_handle_contract.sql
  20260716179100_user_profile_read_audience.sql
  20260716179200_user_profile_wallet_authority.sql
  20260716190000_atomic_user_follow.sql
  20260716191000_atomic_user_block.sql
  20260717130000_hero_stats_count_live_source_boards.sql
  20260717220000_notification_read_authority.sql
  20260717222500_notification_type_contract.sql
  20260718120000_leaderboard_source_freshness.sql
  20260718123000_shadow_sources_without_roi_basis.sql
  20260718130000_count_trader_account_followers.sql
  20260718131000_source_scope_trader_follow_activity.sql
  20260718132000_active_source_platform_freshness.sql
  20260718133000_history_partition_range_guard.sql
  20260718134000_freshness_expected_sources.sql
  20260718135000_partition_child_rls_convergence.sql
  20260718140000_add_metric_completeness_daily.sql
  20260718182917_arena_resolver_fetch_region.sql
  20260718183000_atomic_stripe_entitlement_identity.sql
  20260718183500_harden_stripe_entitlement_null_validation.sql
  20260718183600_fix_stripe_lifetime_duplicate_and_early_expiry.sql
  20260718184000_arena_score_inputs_board_as_of.sql
  20260718184500_classify_non_entitlement_stripe_payments.sql
  20260718184550_durable_tip_completion_notification.sql
  20260721120000_metric_trust_shadow_gate.sql
  20260721130000_raw_object_gc_outbox.sql
  20260721140000_idempotent_equivalent_refund_events.sql
  20260721150000_metric_trust_raw_artifact_identity.sql
  20260721180903_metric_rankable_score_inputs_shadow.sql
  20260721175746_arena_score_inputs_publish_bundle.sql
  20260721210000_tip_checkout_lifecycle_atomic.sql
  20260721211000_tip_checkout_completion_identity.sql
  20260722030000_durable_leaderboard_acquisition_attempt_ledger.sql
  20260722040000_leaderboard_acquisition_manifest_v3_compat.sql
  20260722041000_pure_arena_score_v4_scorer.sql
  20260722042000_leaderboard_terminal_publication_fence.sql
  20260722050000_metric_trust_attempt_outcome_authority.sql
  20260722051000_leaderboard_score_input_manifest_contract.sql
  20260722052000_leaderboard_score_input_manifest_rank_eligible_pnl.sql
  20261111191927_binance_spot_contract_registration_serving_hold.sql
  20260722053000_binance_spot_metric_source_contract.sql
  20261111191928_binance_spot_contract_registration_serving_restore.sql
  20260722055000_metric_trust_source_page_lineage_forward_repair.sql
  20260724010000_shadow_unverified_okx_web3_ranks.sql
  20260724232500_allow_pipeline_logs_partial_success.sql
  20260724234000_optimize_arena_score_inputs_json_hot_path.sql
  20260724235000_leaderboard_publication_mutation_fence.sql
  20260725011000_durable_ingest_worker_fence_substrate.sql
  20260725012000_strengthen_arena_score_publish_evidence.sql
  20260725013000_cleanup_leaderboard_rank_publication.sql
  20260725014000_strengthen_leaderboard_publication_proof_authority.sql
  20260725014500_close_rank_cleanup_public_execute.sql
  20260725015000_leaderboard_rank_generation_claim.sql
  20260725015500_bound_leaderboard_rank_generation_batches.sql
  20260725016000_leaderboard_rank_generation_receipt_substrate.sql
  20261111140053_leaderboard_ranks_codec_layout_rebuild.sql
  20260725016500_leaderboard_rank_persisted_codec.sql
  20260725017000_leaderboard_rank_typed_batch_contract.sql
  20261111185914_normalize_leaderboard_rank_max_drawdown_prod_constraint.sql
  20260725017500_leaderboard_rank_generation_atomic_batch_writer.sql
  20261111134210_bitget_bots_canonical_timeframe_partial_seed.sql
  20260728123000_arena_bot_header_canonical_snapshot.sql
  20261115013558_quarantine_bitget_bot_cumulative_rank_authority_join_order.sql
  20260729010000_api_keys_server_authority.sql
  20260729011000_leaderboard_rank_manifest_attestation_substrate.sql
  20260729012000_partitioned_bot_acquisition_manifest_v4.sql
  20260729013000_bitget_bot_attempt_health_contract.sql
  20260729014000_bitget_bot_copier_aggregate_authority.sql
  20260729014500_leaderboard_rank_generation_canonical_batches.sql
  20260729015000_leaderboard_rank_generation_attested_batch_writer.sql
  20260729015500_tier_a_execution_claim_fence.sql
  20260729054400_leaderboard_rank_generation_private_staging.sql
  20260729060000_stale_leaderboard_attempt_report.sql
  20260729061533_leaderboard_rank_generation_staging_only_writer.sql
  20260729063000_leaderboard_rank_staging_full_xid_guard.sql
  20260729064500_leaderboard_rank_generation_publication_plan.sql
  20260729065000_normalize_arena_score_input_platform_aliases.sql
  20260729070000_pure_arena_score_v5_zero_metric_scorer.sql
  20260729070500_leaderboard_score_input_manifest_v2.sql
  20260729071000_leaderboard_metric_trust_projection_v2.sql
  20260729071500_tier_a_one_phase_commit_guard.sql
  20260729220908_season_scoped_leaderboard_count_cache.sql
  20260729223000_rerank_public_eligible_rows_only.sql
  20260729224000_rank_eligible_leaderboard_count_cache.sql
  20260729225000_token_trader_rank_authority.sql
  20261111133259_token_ranking_generation_barrier_cron_api.sql
  20261111133300_retire_legacy_token_rankings_cron_api.sql
  20260730033000_token_trade_fact_authority_shadow.sql
  20261111135302_quarantine_bingx_rank_authority_blocked_spot.sql
  20260804050000_harden_serving_trader_resolver.sql
  20260804051000_harden_serving_source_capabilities.sql
  20260804052000_fail_closed_unbound_copier_aggregates.sql
  20260804053000_copier_snapshot_publication_substrate.sql
  20260804054000_publish_copier_snapshot_atomically.sql
  20260808010000_copier_snapshot_trust_raw_role.sql
  20260808020000_copier_snapshot_trust_publication_substrate.sql
  20260808021000_publish_copier_snapshot_trust_v2.sql
  20260808090000_quarantine_legacy_trader_daily_snapshots.sql
  20260816130000_quarantine_v1_trader_alert_browser_mutations.sql
  20260816151614_public_ranked_leaderboard.sql
  20260816184500_public_ranked_leaderboard_source_freshness_gate.sql
  20260817000000_finalize_trader_alert_delivery_epoch_fence.sql
  20261111132444_rank_history_service_only_acl_hosted_role_graph.sql
  20261111132445_trader_activities_publication_fence_hosted_role_graph.sql
  20261111132446_notification_ranking_change_reader_fence_hosted_role_graph.sql
  20261111132447_arena_bot_legacy_publication_isolation_hosted_role_graph.sql
  20261111132448_trader_series_publication_isolation_hosted_role_graph.sql
  20261111132450_legacy_raw_metric_publication_isolation_hosted_role_graph.sql
  20260817134214_quarantine_legacy_platform_stats_rpc.sql
  20261013094743_retire_v2_partition_cron_extend_arena_partitions.sql
  20261113014105_arena_score_unknown_trades_confidence.sql
  20261114101514_arena_score_true_zero_trades_confidence.sql
  20261114104438_sealed_publication_data_gap_summary.sql
  20261113010326_release_leaderboard_rank_generation_lease_after_seal.sql
  20261113011058_leaderboard_publication_source_isolation.sql
  20261113012028_public_snapshot_readers_sealed_freshness.sql
  20261113105605_retention_preserves_metric_trust_evidence.sql
  20261113110021_leaderboard_snapshot_retention.sql
  20261113110430_rank_publication_source_evidence_binding.sql
  20261114101605_first_screen_core_modules_sealed_only.sql
  20261114103025_hero_stats_sealed_public_cohort.sql
  20261114193017_rank_publication_requires_attempt_bound_evidence.sql
  20261114211033_public_source_board_metric_contracts.sql
  20261115141050_leaderboard_exhaustion_completeness_evidence.sql
  20261116203816_metric_source_contract_retirement.sql
  20261116205144_trader_stats_score_input_evidence_pointer.sql
  20261116215328_profile_acquisition_evidence_ledger.sql
  20261117130152_metric_trust_readiness_encoder_pnl_domain_pin.sql
)
readonly -a PREDEPLOY_MIGRATIONS
# The final six (season publication follow-ups, PR #419) must stay LAST: they
# need the public serving authority (20260816184500), and 20261113011058
# rewrites the freshness authority after the Bitget-bot quarantine
# (20261115013558, which replaces 20260728124000 in its slot). They follow
# #415's reordered manifest (2026-11-11 whole-database rehearsal order).
# 20261114101605 (profile readers: sealed boards only, no stale stats) follows
# them: it replaces the two readers 20261113012028 rewrote and needs its
# arena.public_sealed_rank_sources().
# 20261114103025 (hero stats from the sealed cohort) keeps the RPC's return
# shape, so either app version reads it; it needs the public serving view.
# 20261114193017 (publication requires attempt-bound evidence, audit-2 P1-4)
# replaces 20261113110430's evidence RPC and adds a deferred seal fence, so it
# must follow 110430. It is predeploy: the new orchestrator refuses every
# season without it, and the old orchestrator already calls the replaced RPC
# (an untrusted source then refuses that season instead of being isolated
# until the new worker ships, which publishes nothing unbound either way).
# 20261114211033 (board metric contracts for the newly captured public sources)
# is inert for the deployed worker, which reads metric contracts only for
# sources it already captures; its postdeploy partner 20261114211034 registers
# their attempt-bound capture after the worker that implements it ships.
# 20261115141050 (exhausted completeness mode) must follow 193017, whose
# publication predicate it replaces, and 20260722050000, whose metric-trust
# outcome authority it replaces (both pinned by prior-body sha256). It changes
# no ledger table and is inert until a source registers an exhaustion contract
# (its registry starts empty), so it is predeploy: the worker that records
# exhaustion proofs calls arena.record_leaderboard_exhaustion_evidence.
# 20261116203816 (append-only metric source contract retirement) is inert
# until a version is retired: the current contract set equals the active set
# and the deployed worker never reads the new table. It is predeploy because
# the worker that resolves contracts through the retirement table needs that
# table before it ships; its preflight refuses a source that already holds two
# active versions. It needs only 20260721120000.
# 20261116205144 (score-input evidence binding, step 2a) adds the per-value
# evidence pointer to arena.trader_stats and its guard trigger. It is inert for
# the deployed worker, which never sets the pointer (every row stays NULL), and
# the worker release that stamps attempt-bound board writes needs the columns,
# so it is predeploy. It reads no other launch object.
# 20261116215328 (attempt-bound Tier-B profile evidence) adds the empty
# profile capture contract registry, the append-only profile acquisition
# ledger and its two RPCs, and the per-value profile pointer on
# arena.trader_stats with its guard trigger. It is inert for the deployed
# worker (no contract is registered, nothing calls the RPCs, every pointer
# stays NULL); the worker release that records profile attempts needs it, so
# it is predeploy. It needs 20261116205144 (shared metric value helper).
#
# 20261113014105 (unknown-trade-count sample confidence, issue #435) and its
# follow-up 20261114101514 (true-zero trade counts, audit P1-2), in that order,
# are predeploy and must follow every migration whose pre/postflight pins the old
# v4/v5 scorer or manifest-encoder prosrc digests (latest: 20260729071000),
# otherwise those preflights abort. Public publication (protocol plan A,
# docs/RANK_PUBLICATION_PROTOCOL.md) scores in TypeScript and never calls the
# PG17 scorer, so neither deploy order breaks it; predeploy guarantees the
# manifest substrate created earlier in this same run never seals a manifest
# under the old definition digest, and a failure stops the release before the
# new scorer ships instead of leaving TS and PG17 diverged after it.
# 20260721180903, 20260729220908 and 20260730033000 were in no array and not in
# the production ledger until the 2026-11-14 whole-database rehearsal: 180903
# creates arena.metric_rankable_score_inputs_shadow, a hard preflight
# prerequisite of 20260729064500; 220908 creates the season-scoped count-cache
# refresh that 20260729224000 and the app call; 033000 is an additive token
# shadow substrate with no reader. Each sits in its chronological slot.
# 20261114104438 (data gap summary judged on sealed publication, audit P2-2)
# only replaces the body of a cron/admin-only reader; it needs the public
# serving view (20260816151614/184500) and sits before the final six, which do
# not depend on it.

# 054 is retained as immutable history but is never an ordered candidate. 055
# accepts it only when its exact reviewed ledger and complete object contract
# are already present; a missing 054 is intentionally skipped.
QUARANTINED_PREDEPLOY_MIGRATIONS=(
  20260722054000_metric_trust_source_page_lineage.sql
)
readonly -a QUARANTINED_PREDEPLOY_MIGRATIONS

TIP_CHECKOUT_CUTOVER_VERSIONS=(
  20260721210000
  20260721211000
)
readonly -a TIP_CHECKOUT_CUTOVER_VERSIONS
TIP_CHECKOUT_CUTOVER_ATTESTATION='TIP_CHECKOUT_FROZEN_PENDING_ZERO'

# These contracts revoke compatibility writes or change identity uniqueness
# used by old routes. They must run only after the target application is serving
# production.
# 20261113150757 (formal win-rate cleanup, #441) is a data repair, not a
# contract: old code still runs correctly after it, but the pre-60f4cc288 BTCC
# parser and the pre-bf3fa8a4d on-chain enrichment rewrite the very values it
# cleans. It therefore runs only after the ingest-worker release carrying both
# fixes has replaced every old writer, and before the next derive-boards run
# and publication. It touches no table 192134 guards, so 192134 stays last.
# 20261114211034 registers attempt-bound capture for the public sources whose
# adapters gained captureLeaderboard; registered before that worker serves,
# every Tier-A run of those sources would fail. It inserts capture-registry
# rows only (no table 192134 guards) and requires predeploy 20261114211033.
# 20261115160917 registers the next public sources the same way (V3 capture
# for total-mode and exhausted-mode boards, their metric and exhaustion
# contracts, and the source windows/currency/page_size those captures need).
# Registered before the worker that ships the captures, every Tier-A run of
# those sources would fail, so it is postdeploy, after 211034. It requires
# predeploy 20261115141050 (exhaustion registry) and 20261114211033 (kucoin's
# contract) and touches no table 192134 guards, so 192134 stays last.
# 20261116204359 replaces 20261115170535, whose preflight accepts only the
# seed pre-state; production already holds the four as active/serving, so it
# refuses there. The replacement accepts either pre-state per row.
# 20261115170535 activates okx_futures, okx_spot, toobit_futures and
# xt_futures (owner decision 2026-11-15) as active/serving sources on the
# `local` region. An active source is scheduled for Tier-A at once and Tier-A
# fails closed without a deployed capture and its registration, so it follows
# the worker release and 160917 (its preflight requires 160917's capture and
# exhaustion rows and post-160917 windows/page_size). It updates arena.sources
# only (no table 192134 guards), so 192134 stays last.
# 20261116203817 registers binance_web3_bsc metric contract v2 and retires v1
# (predeploy 20261116203816). The worker before this release reads v1, so it
# follows the worker whose registry holds v2; until then that worker fails its
# contract parity check for binance_web3_bsc only. It needs binance_web3_bsc in
# USD (160917); it follows 20261116204359 (the forward replacement of the
# superseded 170535 activation) and touches no table 192134 guards, so 192134
# stays last.
# 20261116204006 (score-input evidence binding, step 1) moves the score-input
# bundle's scoreRows to arena.publication_score_rows_json: board headline
# metrics only, plus a per-row unevidenced_metrics list. The deployed
# orchestrator's strict bundle schema rejects that key (it would refuse every
# season), so it follows the worker release that accepts it; it pins the
# bundle body 20261115013558 installed and touches no table 192134 guards.
# 20261116210122 (step 2b) makes that reader accept a trader_stats value only
# when an attempt-bound write of the selected board's RAW attested it. Before
# the worker that stamps board writes serves, no row is attested and every
# trader_stats metric would publish as NULL, so it is postdeploy, after
# 204006 (whose reader it replaces) and predeploy 20261116205144 (the pointer).
# 20261116210657 (step 3) adds score_input_sha256 to the rank-publication
# evidence rows and makes the evidence RPC (@3) and the deferred seal fence
# require it. The deployed orchestrator sends no digest, so @3 would refuse
# every season; the release that sends one accepts @2 and @3. Postdeploy,
# after 210122; it replaces predeploy 20261114193017's RPC and fence bodies.
# 20261116215329 makes arena.publication_score_rows_json (@3) also accept a
# trader_stats value attested by a complete, fresh profile capture of the same
# source, trader and timeframe (predeploy 20261116215328). It replaces the @2
# body of 210122, so it follows it; with no profile attestation it returns
# exactly the @2 rows. It touches no table 192134 guards.
# 20261117015119 registers every profile capture contract of the worker's code
# registry (PROFILE_CAPTURE_CONTRACTS: binance_futures, binance_spot,
# bybit_copytrade, blofin_futures, toobit_futures) in the registry of predeploy
# 20261116215328. A registered contract is only meaningful to the worker release
# that carries the same contract document, so it follows that release; it
# follows 215329 (the reader that consumes profile attestations) and touches
# no table 192134 guards, so 192134 stays last. It refuses a replay, an earlier
# registration for a listed source, and a missing or re-adaptered source.
# 20261117204948 moves binance_futures and binance_spot from fetch_region
# vps_sg to local (owner decision 2026-11-17; a local read-only browser probe
# reached both boards). It changes fetch_region only, needs a running local
# worker release with both profile capture contracts registered, so it follows
# 015119; it touches no table 192134 guards.
# 20261118112703 adds the exhaustion-completeness branch (20261115141050) to
# the observation lineage trigger, the rankable view and the readiness RPC:
# without it okx_futures, okx_spot and binance_web3_bsc fail every real
# publication. It re-creates the 20261117130152 readiness body, so it follows
# it; no worker code depends on it and it touches no table 192134 guards.
# 20261118114230 lets the exhausted completeness proof accept a third board
# version kind, reported_total_drift (bounded relative drift, at most 1%), for
# live boards that change while they are paged. It only replaces two function
# bodies and is inert until a source registers such a declaration; it follows
# 112703 (which makes exhausted outcomes publishable) and touches no table
# 192134 guards.
# 20261118135918 (trust evidence retention) adds a count-first purge function
# with an owner-only delete switch (off), its audit ledger, two lookup indexes
# (non-concurrent: metric_trust_observations(source_run_id) and the Tier-A
# receipt snapshot index) and lets reject_direct_metric_trust_mutation accept
# a run DELETE the same transaction authorized. The worker release that calls
# it treats a missing function as not_installed, so it follows that release;
# it touches no table 192134 guards.
# 20261118144144 makes public.rank_publication_trust_evidence require the
# board's own metric-trust run and no in_progress / runs_only retention purge.
# It reads the 20261118135918 audit table, so it follows it. A source whose
# boards carry outcomes but no metric-trust run becomes untrusted (isolated)
# at the next publication; it touches no table 192134 guards.
# 20261118134316 (RAW retention backlog census) adds a switch table (off),
# an orphan GC queue and count-only census/scan functions; the worker release
# that calls them treats a missing function as not_installed, so it follows
# that release. It reads storage.objects, deletes nothing, and touches no
# table 192134 guards.
# 040440 forward replacement. V1_EXECUTION_STATUS requires the RAW-only
# bridge SHA to be deployed and legacy callers drained before the legacy
# position-history relations are frozen. Current main never reads or writes
# them (only database.types.ts declares them), so freezing after the deploy
# breaks no caller, while freezing before it could break the old release
# still serving during predeploy. No predeploy or later postdeploy file
# references these relations or create_next_tph_partition.
# 20261117204557 rebuilds arena.mv_source_capabilities with per-trader index
# probes (the */30 pg_cron refresh ran into the statement timeout on every run
# and its locks blocked the ingest worker's startup ensurePartitions) and moves
# the refresh to hourly at :17. It depends on no worker release and touches no
# table 192134 guards; apply it outside a running refresh (it waits 5s for the
# view lock, then rolls back).
# 20261118113319 raises the leaderboard page size of binance_futures (20 -> 30)
# and binance_spot (20 -> 100), the largest pages those endpoints serve, so a
# live board has less time to move while it is paged. It requires the
# page_size 20 pre-state that 204948 also requires, so it follows 204948; it
# changes page_size only and touches no table 192134 guards.
# 20261118113759 makes the season expected-source set (the publication
# denominator in public.arena_freshness_expected_sources) require a valid
# attempt-bound capture contract registration and lists the rest as
# unsupported. The orchestrator release that records unsupported sources and
# refuses below the expected-set floor must serve first: the previous one would
# publish the reduced set without either. It pins the body 20261113011058
# leaves (prosrc sha256) and touches no table 192134 guards, so 192134 stays
# last.
# 20261118141652 raises the leaderboard page size of toobit_futures (1000 -> 5000)
# so the whole board is one request: the server orders tied traders differently
# between requests, which repeated rows across its three pages. It changes
# page_size only, depends on no worker release and touches no table 192134
# guards.
# 20261118150737 raises the leaderboard page size of xt_futures (1000 -> 5000,
# one request), bitget_cfd and bitget_spot (30 -> 50) and bybit_copytrade
# (16 -> 50), the largest pages those endpoints serve, so a board has less time
# to move and fewer page boundaries while it is paged. It changes page_size
# only, depends on no worker release and touches no table 192134 guards.
# 20261118161307 lets arena.record_tier_a_execution_window_receipt receipt an
# exhausted outcome whose exhaustion proof holds (the 20261115141050 branch):
# without it every exhaustion publication (okx_futures, okx_spot,
# binance_web3_bsc) fails its job after the snapshot committed. The worker
# pins the receipt body, so the release that accepts both the previous and
# the new digest must serve first. It requires predeploy 20261115141050,
# replaces no function 192134 pins and touches no table 192134 guards, so
# 192134 stays last.
# 20261118134500 registers binance_futures as a live board
# (reported_total_drift, 1% of the board) in the append-only exhaustion
# registry. It needs the declaration 114230 makes valid, so it follows it; the
# worker release that captures binance in this mode is deployed after it. It
# touches no table 192134 guards.
# 20261120233328 replaces arena.publication_score_rows_json (@3 of 215329)
# with @4: a trader_stats value the selected board attested is as fresh as that
# board, instead of being dropped when the row's as_of is frozen by an old
# column the board never re-sends. It follows 215329, depends on no worker
# release and touches no table 192134 guards.
# 20261120190124 registers bybit_mt5 as a live board (reported_total_drift,
# 0.1% of the board, at most 100 rows) in the append-only exhaustion registry.
# It needs the declaration 114230 makes valid, so it follows it; it takes
# effect with the worker release that captures bybit_mt5 in this mode. It
# touches no table 192134 guards.
# 20261121185937 replaces public.arena_metric_trust_release_readiness() (the
# 112703 body): its lineage count is evaluated once per run and only over
# observations that can still be ranked, instead of re-parsing every run's
# page ordinals for every observation ever written (15-17s in production
# against the worker's 10s startup timeout). It follows 112703, depends on no
# worker release and touches no table 192134 guards.
# 20261121201553 makes public.arena_visible_sources() count the ranks the
# public view serves instead of reading leaderboard_count_cache, which the
# sealed publication path never refreshes (zero visible sources in production
# while 3,546 ranks were served). Independent of every other entry.
# 20261122152622 validates an observation batch's source-page lineage once per
# acquisition run (AFTER INSERT ... FOR EACH STATEMENT) instead of once per
# row; the per-row trigger re-verified the run's exhaustion proof for every
# observation (63.5 ms x 12,900 rows for binance_futures against a 300 s
# query timeout). It replaces the 112703 trigger function, so it follows it.
# 20261122154211 re-creates the score bundle (204006 body) so its per-snapshot
# entry counts come from index-only scans instead of fetching every entry row
# from the 53 GB heap (5.5 s of a 9.9 s warm run; first 7D attempt timing out
# at 30 s when cold). Output is unchanged. Independent of the other entries.
# 20261127103322 adds public.arena_score_inputs_publish_bundle_columnar_json, a
# wrapper that returns the same bundle with the score rows as column arrays
# (key names once, about half the bytes). Additive; it must be applied before
# the scoring worker release that reads it, and changes nothing for an older
# worker. Follows 154211 only for readability; independent of the other entries.
# 20261120235710 registers the blofin_spot profile capture contract
# (win_rate, total_positions from the spot detail endpoints) in the registry of
# predeploy 20261116215328. It is only meaningful to the worker release that
# carries the same contract document and crawls the spot detail route, so it
# follows that release; an older worker opens no blofin_spot profile attempt.
# It is independent of 015119 (which leaves blofin_spot unregistered), refuses
# a replay or an earlier blofin_spot registration, and touches no table 192134
# guards.
# 20261128180606 registers the btcc_futures, okx_futures and okx_spot profile
# capture contracts (pnl, roi at 7/30/90: the exchange's own window values the
# derived btcc 7D/90D and okx 7D/30D boards rank on) in the registry of
# predeploy 20261116215328. Inert before the worker release that carries the
# same contract documents (that worker opens no attempt for these sources
# without them); a worker carrying them before it is applied has every start
# refused and publishes unattested as today. Independent of 015119 and 235710,
# refuses a replay, an earlier registration for any of the three sources, an
# adapter or product-type mismatch, and touches no table 192134 guards.
# lock_timeout 3 s.
# 20261128211446 adds the append-only, RPC-owned derived leaderboard evidence
# (arena.derived_leaderboard_evidence / _entry_evidence) and its recording RPC
# arena.record_derived_leaderboard_evidence (#616 step 2). It needs the three
# contracts of 180606 (its preflight refuses without them) and the
# 20261118144144 trust body it calls, so it follows 180606. Inert: no deployed
# worker calls the RPC and no reader consults the tables until #616 steps 3/4.
# New tables only, with foreign keys to arena.traders and
# arena.profile_acquisition_outcomes; no trigger, column, constraint or edge on
# arena.leaderboard_snapshots or any other table the worker startup gate or
# 192134 guards. lock_timeout 3 s.
# 20261128214042 makes rank publication accept a derived board that has
# recorded evidence (#616 step 3): public.rank_publication_trust_evidence keeps
# every native row (the native rule moves verbatim into
# arena.rank_publication_native_trust_evidence) and grades a derived board on
# its 211446 evidence; record_leaderboard_rank_publication_evidence @3 -> @4
# stores the derived identity (new column derived_evidence_snapshot_ids);
# publication_score_rows_json @4 -> @5 uses a derived headline only when its
# entry evidence proves it. It reads 211446's tables, so it follows it. Each
# replaced body is sha-pinned. The publisher release that accepts @4
# (publish-season.ts) must serve BEFORE this applies: the deployed one accepts
# only @2/@3 and would refuse every season. Touches no table the worker
# startup gate or 192134 guards. lock_timeout 3 s.
# 20261123020207 checks a RAW object's integrity metadata once per statement
# instead of once per metric_trust_artifacts row; the per-row trigger
# decompressed the capture's whole meta document (434 kB for a 2,042-page
# bybit_mt5 window) for each of ~130,600 rows. Independent of other entries.
# 20261122201611 replaces only the body of
# arena.leaderboard_rank_row_is_public_eligible: a ranked row needs ROI and
# PnL; win rate and max drawdown may be NULL (range-checked when present). It
# is a superset of the previous policy, so it depends on no worker or website
# version and the cohorts being served stay valid. It refuses unless the
# installed body is the 20261111140053 one (or its own, on replay), so it runs
# after predeploy. Order that matters is on the other side: the scoring worker
# that publishes rows without a win rate or drawdown must be deployed AFTER
# this migration (seal rejects such rows under the previous body). It touches
# no table 192134 guards.
# 20261123021904 appends two boolean columns, idle_window and
# mdd_contradiction, to public.public_ranked_leaderboard, read from
# leaderboard_ranks.score_factors (false unless the JSON boolean true is
# there). It refuses unless the view is the 20260816184500 definition (or its
# own, on replay) and changes no existing column, option, owner or grant. No
# release depends on it and both columns are false until the scoring worker
# publishes with roi_pnl; it follows 201611 only to keep the two together.
# 20261124114140 makes a serving source whose sealed watermark leaves the
# 48-hour window hide only its own rows instead of the whole season, and
# applies the publisher's isolation bound at read time. It replaces the
# 20261127104836 makes the public leaderboard view evaluate the row policy
# inline: a new inlinable copy of the 20261122201611 policy expression, which
# arena.leaderboard_rank_row_is_public_eligible now returns, called directly by
# the view (the per-row SECURITY DEFINER wrapper cost anon 400 ms per 90D page
# in a PostgreSQL 17 replica, 20 ms inline). Same rows. Refuses unless the
# policy body is the 20261122201611 one and the view is the 114140 view, so it
# follows both.
# 20261121201553 body of arena_visible_sources, so it follows it.
# 20261124114433 registers bitget_spot as a live board (reported_total_drift,
# 0.35% of the board, at most 20 rows) in the append-only exhaustion registry.
# It needs the declaration 114230 makes valid, so it follows it; it takes
# effect with the worker release that captures bitget_spot in this mode. It
# refuses a replay or an earlier bitget_spot registration and touches no table
# 192134 guards.
# 20261125035803 re-creates the readiness RPC (20261122152622 body) so a run's
# page metadata is derived once per run instead of once per parser ordinal
# (one bybit_mt5 run re-read its 434 kB RAW meta 2,042 times; the RPC took
# about 20 s against the worker startup gate), and so its last query reads
# observations only for runs whose lineage fails. It refuses unless the
# 152622 statement trigger is installed and enabled, so it follows it.
# Independent of the other entries.
# 20261125183157 archives every max drawdown stored for gate_cfd traders in
# arena.trader_stats (arena.trader_stats_cleared_mdd) and sets it to NULL: the
# copy_tradfi max_drawdown is not an established metric. Apply only after the
# collection worker carrying #571 is deployed and no older worker runs — an
# older worker writes the value again. Independent of the other entries.
# 20261127094031 takes xt_spot out of collection and serving (status
# inactive, serving_mode shadow): its spot board is almost all placeholder
# rows, so no attempt-bound capture can prove completeness and every Tier-A
# run failed before a session. Refuses unless xt_spot is active/serving (or
# already inactive/shadow, on replay). Independent of the other entries.
# 20261127200517 makes arena.trader_stats_score_input_value inlinable (SQL-
# standard body, no SET): the trader_stats evidence triggers stop paying one
# function call per metric per row, which shortens the Tier-A board upsert
# that ran into the publication write deadline (bybit_mt5 7D, 2026-11-27).
# Results are unchanged. Refuses unless the function is the 20261116205144
# definition (predeploy) or its own. Independent of the other entries.
# 20261127201511 drops idx_arena_metric_trust_observations_lookup (393 MB, never
# scanned): one index fewer to maintain for every observation a Tier-A
# publication writes (bybit_mt5 7D ran into the write deadline, 2026-11-27).
# Refuses unless the index is exactly the 20260721120000 definition; leaves
# the five other indexes (incl. run, which bounds readiness). lock_timeout 3 s:
# apply between publication windows; a timeout changes nothing and can be
# retried. Independent of the other entries.
# 20261127202748 adds arena.record_tier_a_execution_window_republish_receipt and
# its append-only arena.tier_a_execution_window_republishes: the window receipt
# for a capture that an earlier queue attempt of the same job recorded but
# failed to publish (bybit_mt5 7D, 2026-11-27: two durable captures lost to the
# publication write deadline, each retry rescanned for 107 minutes). Purely
# additive: the existing receipt RPC, its table and everything the worker
# startup gate pins are untouched, so it may be applied before the worker
# release that calls it. After 20261118161307. Independent of the others.
# 20261128181305 creates arena.trader_history_continuation and copies every
# traders.meta.history_truncated[kind] into it (one INSERT ... SELECT; the meta
# key is kept). A Tier-B marker UPDATE of a traders row waited 26.5 s on a
# binance_futures 7D publication's row lock (#621); in its own table it no
# longer touches that row. Purely additive and nothing the worker startup gate
# pins: apply it before the worker release that reads the table (that worker
# falls back to traders.meta, logged, while it is absent). Refuses a
# history_truncated that is not an object or has a kind other than
# orders/transfers. The foreign key is added last; lock_timeout 3 s: apply
# between publication windows. Independent of the other entries.
# 20261128001007 drops idx_arena_trader_stats_as_of (218 MB, never scanned):
# every board upsert moves as_of, so while it is indexed no trader_stats
# update can be HOT (bybit_mt5 30D took 110.8 s on 2026-11-28). Refuses unless
# the index is exactly the 20260610223901 definition; keeps the primary key
# and tf_roi. lock_timeout 3 s: apply between publication windows; a timeout
# changes nothing and can be retried. Independent of the other entries.
# 20261128001008 drops idx_arena_traders_last_seen (168 MB, never scanned):
# every board upsert sets last_seen_at = now(), so no traders update can be
# HOT (0 % in production). Refuses unless the index is exactly the
# 20260610223752 definition; keeps the seven other indexes. lock_timeout 3 s,
# as above. Independent of the other entries, incl. 20261128001007.
# 20261128022325 sets fillfactor = 90 on arena.trader_stats: after
# 20261128001007 most of its remaining non-HOT board updates moved rows to a
# new page for lack of room (26 % of updates). Storage parameter only, no
# rewrite; SHARE UPDATE EXCLUSIVE does not block publications. Refuses
# unless reloptions are empty (or already fillfactor=90) and the table is
# plain, not partitioned. lock_timeout 3 s. Independent of the other entries.
# 20261128022326 does the same for arena.traders (20 % moved to a new page
# after 20261128001008). Independent of the other entries, incl. 20261128022325.
# 20261128165939 rewrites public.arena_exchange_rankings(integer) to read
# copier_pnl by one trader_stats primary-key lookup per board entry instead of
# a LEFT JOIN that, under the generic plan, scanned the whole timeframe
# through idx_arena_trader_stats_tf_roi once per source (4.8 s quiet, 26.9 s
# mean under publication load, 2026-11-29). Results are unchanged. Refuses
# unless the body is exactly the 20261113012028 one (or its own, replay);
# function body only, no table, index or grant changes. After 20261113012028
# (predeploy). Independent of the other entries; the index is not dropped.
# 20261128172341 drops idx_arena_trader_stats_tf_roi (101 MB). Its one reader
# was public.arena_exchange_rankings (generic plan: a whole-timeframe bitmap
# scan of it once per source), rewritten by 20261128165939; the preflight
# refuses until that body is live. Each roi change of a board upsert inserted
# into it at random and blocked HOT. trader_stats_pkey stays the only index.
# Refuses unless the index is exactly the 20260610223901 definition. After
# 20261128165939 (required) and 20261128001007, which must not be re-applied
# after it. lock_timeout 3 s.
# 20261128173314 makes (snapshot_id, trader_id, contract_id) the unique key of
# arena.metric_trust_observations instead of (contract_id, trader_id,
# snapshot_id): same uniqueness, but every publication insert lands at the
# right edge of the index instead of a random page (the largest source of
# index reads of a publication). Needs its prebuild first:
# scripts/maintenance/prebuilds/20261128173314_*.prebuild.sql builds the
# index CONCURRENTLY by hand in an owner window; this migration refuses
# without it, then swaps the constraints in one short transaction.
# 20261127201511 must not be re-applied after it. lock_timeout 3 s.
# Independent of the other entries.
# 20261129190425 re-revokes browser INSERT/UPDATE/REFERENCES on
# user_profiles.notify_trader_events/email_digest, which Claim Phase B
# (20260803214000, single-file channel) re-grants from its older safe list,
# undoing predeploy 20260816130000. Apply it right after Phase B; its
# preflight refuses until Phase B's profile identity guard exists. ACL only;
# a replay changes nothing. Independent of the other postdeploy entries.
# 20261129122802 adds public.leaderboard_ranks.win_rate_basis (text, NULL, no
# default; catalog-only on PG17) and appends it to public.public_ranked_leaderboard
# as column 38 (#630). Refuses unless the view is exactly the 20261127104836
# view (or its own, on replay), so it follows 104836. It must be applied
# BEFORE the scoring worker and website release that write and select the
# column by name. No trigger, constraint or index; touches no table the worker
# startup gate or 192134 guards. lock_timeout 3 s (brief ACCESS EXCLUSIVE on
# leaderboard_ranks and its partitions; retry outside a season publication).
# 20261129122803 makes publication_score_rows_json @5 -> @6 carry
# win_rate_basis (trader_stats.extras) next to a published win rate. The
# publisher release that accepts the optional key must serve BEFORE it applies
# (the deployed strict parse refuses an unknown key and would refuse every
# season), and that release needs 122802: 122802 -> release -> 122803. The
# replaced body is sha-pinned (9ea37785, 20261128214042). lock_timeout 3 s.
# 20261129221307 replaces the body of public.arena_core_modules (#657): a
# trader on the served sealed board whose trader_stats.as_of is older than 48
# hours (as_of is the row's oldest value; 38 % of the 90D board) is no longer
# NULL, but reduced to the metrics its board evidence lists, when that
# evidence is a passed board of the last 48 hours. Fresh rows are unchanged;
# signature and JSON keys are unchanged. Refuses unless the body is exactly
# the 20261114101605 one (or its own, replay); 20261114101605 and
# 20261115013558 must not be re-applied after it. Reads the view of
# 20261127104836 and the evidence columns of 20261116205144 (both earlier).
# 20261130113530 adds public.purge_stale_leaderboard_rank_sources (#726,
# lifecycle T3): inside a season publication, after cleanup and before seal,
# it deletes at most 5,000 leaderboard_ranks rows of sources outside the
# season authority whose computed_at is older than 7 days (never an authority
# row or a row of the cohort, so the served season is unchanged). The
# publisher calls it only when to_regprocedure finds it, under a savepoint,
# so no release order is required. Function only: no table, trigger or
# constraint; nothing the worker startup gate pins. lock_timeout 3 s.
# 20261130110208 replaces the body of public.arena_bot_header (#691): the
# strict meta.bot.direction check also accepts 'neutral' (Bitget futures
# neutral grid, upstream direction 3), so those bots get a header instead of
# NULL. One predicate changes; signature, JSON keys, owner and grants are
# unchanged. Refuses unless the body is exactly the 20260728123000 one (md5
# 1b69906b, verified in production 2026-11-30) or its own (replay). No release
# depends on it; the worker release that maps 3 -> 'neutral' may serve before
# or after it (until both are live, neutral bots simply have no header).
# 20261130113729 lets the score-input publish bundle be read in segments (by
# platform, a large platform by rank window) inside one REPEATABLE READ
# snapshot (#727): new segment, segment-columnar and plan functions; the three
# 3-argument bundle functions keep their output (PG17 proof) and now call the
# segment functions with every filter NULL. A partial read is refused outside
# REPEATABLE READ. Refuses unless the replaced bodies are exactly @6
# (20261129122803), 20261122154211 and 20261127103322 (or its own, replay), so
# those must not be re-applied after it. The worker release that reads
# segments probes for the plan function, so either may ship first.
# 20261203111529 keeps a board judged on its last PASSED snapshot while a
# crawl that read the whole board (snapshot meta count_population_proof) only
# waits for the count gate to adopt the board's new size (#883): until this
# file such a crawl is the board's failed latest attempt and the source leaves
# the public ranking for the 10-15 hours the gate takes. It replaces only
# public.arena_score_inputs_publish_bundle_segment_json (its preflight pins
# the 20261130113729 body) and adds one WHERE clause to one CTE; the output
# keys are unchanged, so no worker release is coupled to it. Listed right
# after 20261130113729, which must not be re-applied after it: 113729 would
# put its own body back. It touches no table 192134 guards, so 192134 stays
# last.
# 20261130122719 records, per sealed cohort and source, the published ranks
# whose score_factors.idle_window is true (new owner-only table + recorder
# arena.record_publication_source_idle_counts) and adds the public reader
# public.arena_published_source_rank_counts (published / idle / active of the
# sources the season serves, the arena_visible_sources gate). Additive; no
# trigger, no change to an existing object. The worker records after the seal
# when the recorder exists (inside a savepoint); the website reads the counts
# only when the reader exists and the serving cohort has a record, otherwise it
# counts the view. Either may ship first. Follows 20261130113729 (#727).
# 20261130114329 (USDx rank board step 1, #728) adds the nullable
# public.leaderboard_ranks.rank_board (catalog-only on PG17), appends it to
# public.public_ranked_leaderboard as column 39, and replaces the rerank, seal
# and publication-proof bodies so rank is numbered per (season, rank board)
# with the board stamped by the rerank from arena.sources.currency. The split
# function it installs returns false, so ranks stay season-global and nothing
# a current serving head depends on changes. Refuses unless the three bodies
# are the sha-pinned 20260724235000 / 20260725014000 ones (or its own) and the
# view is the 20261129122802 one (or its own), so it follows 122802. It must
# serve BEFORE the website release that filters on rank_board. lock_timeout
# 3 s (brief ACCESS EXCLUSIVE on leaderboard_ranks; not during a publication).
# 20261130142226 (#728) adds public.get_hero_stats_by_rank_board(), the per
# rank board denominator of the profile badge; one new function only (no
# table, view, head, fence or expected-set change). It needs the rank_board
# column of 20261130114329 and refuses another body under the same name. The
# website may serve before or after it (the badge stays hidden for board
# ranks until it exists).
# 20261130114330 (step 2) turns the split on; it is applied only after the
# website and scoring worker releases of docs/USDX_RANK_BOARD_DESIGN_2026-11-30.md
# section 4 serve. It writes no row and moves no head; each season switches at
# its next publication.
# 20261130114537 adds lifecycle labels T1-T7 for arena.traders (#736): two
# new tables arena.trader_lifecycle / arena.trader_lifecycle_refresh_state
# (no FK, no trigger), arena.refresh_trader_lifecycle_batch (bounded
# primary-key batches, writes only changed labels) and the service_role
# lookup public.arena_trader_lifecycle_lookup. No column, trigger or
# constraint on any existing table; nothing the worker startup gate pins.
# The worker maintenance step and the opt-in filters skip until the
# functions exist, so no release order is required. lock_timeout 3 s.
# 20261130131613 drops eight zero-reference legacy public relations
# (trader_position_history with tph_2026_05/06, its two materialized views,
# rank_history, public.leaderboard_snapshots, leaderboard_history,
# refresh_jobs, score_backtest_snapshots) and five routines that only used
# them (#735, owner decision D5). Apply it only after
# scripts/maintenance/archive-legacy-tables.mjs export/verify/upload/
# verify-remote proved every archive's sha256 in arena-backups-private, and
# after the website release that retires the snapshot-ranks and
# score-backtest crons. It follows 135144 (which froze the position history)
# and refuses on any unreviewed dependent; no later entry references what it
# drops, and it touches no table 192134 guards.
# 20261122204058 makes public.arena_resolve_trader() also return the source's
# public name (meta.legacy_platform when set, else the slug) and adds the
# index and trigger that keep that name unambiguous among active serving
# sources. The website already reads the optional publicSource field, so no
# release depends on it; it refuses if a duplicate name exists. Independent of
# the other entries.
# 20261124225312 replaces the body of public.get_hero_stats() and raises its
# statement_timeout from 2s to 5s: it counts the served 90D rows with
# idle_window = false (and the sources that have such rows) instead of every
# served row; the timeout is a stopgap for the per-row policy cost on a board
# twice the size. It reads the column 021904 adds (114140 restates the view
# with it), so it follows both, and
# refuses unless the function is the 20261114103025 one with the 2s timeout
# (or its own with 5s, on replay). The return shape is unchanged, so no website
# release depends on it; it must be applied before the scoring worker
# publishes with roi_pnl, or the hero count and the profile percentile badge
# include idle rows. It touches no table 192134 guards.
# 20261127101312 lets an exhaustion declaration rank one row per identity
# (identity_merge: rows proven complete by portfolio, each read once and equal
# to the reported total, then the best-ranked row kept per trader) and
# registers bitget_cfd with it. It replaces the 114230 bodies of the two
# exhaustion functions (refusing any other body), so it follows 114230 and
# 114433 (it is listed right after 114433); it takes effect with the worker
# release that captures bitget_cfd in this mode. It refuses a replay or an
# earlier bitget_cfd registration and touches no table 192134 guards.
# 20261118114301 registers hyperliquid's V3 capture in exhaustion mode (its
# metric and exhaustion contracts, page_size 250000 and numeric pagination).
# Registered before the worker that ships the hyperliquid capture and
# ParseCtx.timeframe, every hyperliquid Tier-A run would fail, so it follows
# that release. It requires predeploy 20261115141050 (exhaustion registry) and
# touches no table 192134 guards, so 192134 stays last.
# 20261118114212 registers attempt-bound V3 capture for gmx (exhausted mode,
# one verbatim response) with its metric and exhaustion contracts, and sets
# gmx page_size to the adapter limit. Registered before the worker that ships
# the gmx capture, every gmx Tier-A run would fail, so it follows that worker
# release and 160917; it touches no table 192134 guards, so 192134 stays last.
# 20261118115310 registers attempt-bound V3 capture for phemex_futures
# (reported-total mode) with one roi/pnl metric contract pair per native
# window, and sets its page_size to the server cap 50. Registered before the
# worker that ships the phemex capture, every phemex Tier-A run would fail, so
# it follows that worker release and 160917; it touches no table 192134
# guards, so 192134 stays last.
# 20261118114254 registers mexc_futures' attempt-bound V3 capture as a live
# board (7D; exhausted to the empty page, reported_total_drift within 0.5%,
# at most 40 rows), its 7D metric contract and page_size 100. Registered before
# the worker that ships the mexc capture, every Tier-A run of mexc_futures
# would fail, so it is postdeploy; it requires 114230 (the drift proof), so it
# follows it, and touches no table 192134 guards, so 192134 stays last.
# 20261121000026 registers the bitget_cfd profile capture contract (mdd, pnl,
# roi, total_positions, win_rate from the CFD performance response) in the
# registry of predeploy 20261116215328. Like 015119 it is only meaningful to
# the worker release that carries the same contract document, so it follows
# that release; it is independent of 015119's rows, refuses a replay, an
# earlier registration for bitget_cfd and a missing or re-adaptered source,
# and touches no table 192134 guards, so 192134 stays last.
# 20261130111007 registers okx_web3_solana as a live board (reported_total_drift,
# 1% of the board, at most 40 rows) in the append-only exhaustion registry
# (#713). It needs the declaration 114230 makes valid, so it follows it; it
# takes effect with the worker release that captures okx_web3_solana in this
# mode. The source is shadow, in no expected set, so it changes no serving
# row. It refuses a replay or an earlier okx_web3_solana registration and
# touches no table 192134 guards.
# 20261130113155 registers attempt-bound V3 capture for the shadow source
# gtrade (#724): its pnl metric contract, its exhaustion contract (the payload
# is the row array, list_path []) and page_size 1000, and replaces
# arena.leaderboard_exhaustion_declaration_valid so it admits list_path [].
# It refuses unless the validator is the exact 20261127101312 body, so it
# follows 101312; registered before the worker that ships the gtrade capture,
# every gtrade Tier-A run fails as it does now, so it follows that worker
# release. gtrade is shadow (in no expected set), so it changes no serving row,
# and it touches no table 192134 guards, so 192134 stays last.
# 20261130120413 adds the ranked-snapshot exhausted-completeness proof
# (declaration_valid and completeness_holds accept ranked_snapshot: one
# snapshot ranked 1..N, anonymous placeholder rows counted apart) and
# registers attempt-bound V3 capture for the shadow source bitfinex (#731):
# its pnl metric contract, its exhaustion contract and page_size 2500. It
# refuses unless declaration_valid is the exact 20261130113155 body and
# completeness_holds the exact 20261127101312 body, so it follows both;
# registered before the worker that ships the bitfinex capture, every
# bitfinex Tier-A run fails as it does now, so it follows that worker
# release. bitfinex is shadow (in no expected set), so it changes no serving
# row, and it touches no table 192134 guards, so 192134 stays last.
# 20261130132622 adds the signed_boundary exhaustion proof (#715: the non-zero
# population of a board read value-descending then value-ascending, each to
# its first row of zero or the other sign). It replaces the 120413 bodies of
# the two exhaustion functions (keeping the gtrade root-array and bitfinex
# ranked_snapshot branches; refusing any other body), so it is listed after
# 120413 (and after 113729 and 122719, which touch neither function). It registers no source, so nothing changes until
# bitget_futures registers in a later migration. It touches no table 192134
# guards, so 192134 stays last.
# 20261130133327 adds the reported_total_pages exhausted-completeness end
# signal (a page count derived from a reported total that counts rows hidden
# after paging) and registers attempt-bound V3 capture for bitmart_futures
# (#712): native 7D/30D/90D boards (90D no longer derived), expected_count
# 85 -> 21 visible rows, its roi/pnl metric contracts and its exhaustion
# contract. It refuses unless both exhaustion functions are the exact
# 20261130132622 bodies (which keep the 120413 branches), so it follows
# that file; registered before the
# vps_sg worker that ships the bitmart capture, every bitmart_futures Tier-A
# run fails as it does now, so it follows that worker release. bitmart_futures
# is active and serving: in the same transaction it isolates the source,
# awaiting its first capture, from every season whose serving head does not
# list it, so every season keeps serving. It touches no table 192134 guards,
# so 192134 stays last.
# 20261130140429 lets arena.leaderboard_outcome_exhaustion_holds accept a V4
# (partitioned) attempt whose completeness block is signed_boundary (#715:
# bitget_futures' two segments are the two partitions). It relies on the
# 132622 proof (its preflight refuses without it) and replaces only the
# 20261115141050 body of that one function, so it is listed after 132622
# (and after 133327, which does not touch that function). No source holds a V4 signed_boundary registration, so no result
# changes until bitget_futures registers. It touches no table 192134 guards,
# so 192134 stays last.
# 20261201005542 registers bitget_futures (#805): its signed_boundary
# exhaustion contract (BITGET_FUTURES_LEADERBOARD_EXHAUSTION) and its V4
# (manifest@4) capture contract, and sets meta.count_shift_ack 7/30/90 to the
# probed levels (V4 publication carries no population proof, so a downward
# count shift needs an acknowledgement). It requires the 132622 proof, the
# validator 133327 leaves and the exact 140429 outcome check (its preflight
# pins that body), so it is listed right after 140429. It must follow the
# worker release that captures bitget_futures in V4 and whose start gate
# accepts a third manifest@4 row (#805); with an older worker a restart fails
# closed. bitget_futures is active and serving: in the same transaction it
# isolates the source, awaiting its first capture, from every season whose
# serving head does not list it, so every season keeps serving. It inserts
# rows and sets one meta key; it touches no table 192134 guards, so 192134
# stays last.
# 20261202191203 lowers bybit_mt5 arena.sources.rate_budget_ms 2500 -> 1000
# (#860): a 2,052-page board took 1h50 and ranks moving meanwhile left a
# 96-row gap over the exhaustion allowance. One data row, refused unless the
# current value is exactly 2500; no catalog change, no serving row, nothing
# 192134 guards, so it can follow any entry above and 192134 stays last.
# 20261202212025 lowers bingx_futures arena.sources.rate_budget_ms 2500 -> 1000
# (#867): a pass of about 92 pages that straddles a board recompute is refused
# by the exhaustion proof, and a shorter pass straddles fewer. One data row,
# refused unless the current value is exactly 2500; no catalog change, no
# serving row (bingx_futures is shadow), nothing 192134 guards, so it can
# follow any entry above and 192134 stays last.
# 20261202212443 registers attempt-bound V3 capture for the shadow source
# bingx_futures (#711): six per-window metric contract rows, its exhaustion
# contract (reported_total_pages, the account id as row key) and
# expected_count 2511 -> 1012. It replaces no function and refuses unless the
# validator admits reported_total_pages, so it follows 20261130133327;
# registered before the worker that ships the bingx capture, every
# bingx_futures Tier-A run fails as it does now, so it follows that worker
# release. bingx_futures is shadow (in no expected set), so it changes no
# serving row, and it touches no table 192134 guards, so 192134 stays last.
# 20261203110711 sets bitfinex arena.sources.pagination_kind NULL -> 'numeric'
# (#881): 20261130120413 registered the bitfinex contracts but left the kind
# NULL, so every Tier-A run fails before any request. One data value on one
# row, refused unless the row and its three contracts are exactly as
# production held them on 2026-12-03 (shadow included), so it follows
# 20261130120413; no catalog change, no serving row (bitfinex is shadow),
# nothing 192134 guards, so 192134 stays last.
# 20261204135757 adds the read-only monitoring function
# public.arena_count_gate_pending_windows() (#925): the registry boards whose
# newest crawl read the whole board and only waits for the count gate, so the
# freshness report can list them as held instead of calling the source stale
# (the gate takes 10-15 hours, the stale threshold is 8). One new function,
# service_role only; no table, index or existing function changes. The reader
# treats a missing function as "nothing is held", so it is coupled to no
# release; nothing 192134 guards, so 192134 stays last.
# 20261204140446 promotes bingx_futures (public alias bingx) from shadow to
# serving (#926, owner approval): it replaces the four 20260804045000 BingX
# guards with narrower ones (bingx_spot and the bingx_futures alias still
# refused), flips serving_mode, and in the same REPEATABLE READ transaction
# refuses unless the publisher's own score bundle (narrowed to bingx) grades
# every window passed and trust_bound with matching score rows; every season
# whose head does not list bingx gets an awaiting_first_publication isolation
# row, and the postflight refuses if any season would stop serving. It needs
# 20261202212443 (the capture registration) and 20261203111529 (the bundle),
# so it follows them, and the website/worker release that drops bingx from
# PUBLIC_RANKING_SOURCE_QUARANTINES must serve first. Constraints only on
# arena.sources and the three public rank tables, no trigger, nothing 192134
# guards, so 192134 stays last. lock_timeout 3 s (re-run outside a season
# publication).
# 20261204181455 redefines arena.scan_raw_storage_orphans with COLLATE "C" on
# the storage.objects page comparison, ORDER BY and cursor max() (#947). The
# storage.objects name indexes are COLLATE "C" and the database default is
# en_US.UTF-8, so the old body seq-scanned and sorted the whole raw-snapshots
# bucket for every page and hit the 15 s statement_timeout on page one of every
# run. Body otherwise unchanged; owner, grants and SECURITY DEFINER settings
# re-asserted. Touches no table, no serving reader, no 192134 guard; independent
# of every other file. lock_timeout of the function stays 5 s.
# 20261204192852 promotes okx_web3_solana from shadow to serving (#957, owner
# decision on #708: lift the quarantine once population, native windows and
# USD are proved; evidence in #957): it drops the two 20260724010000 OKX
# guards (arena.sources and the partitioned public.leaderboard_ranks parent),
# flips serving_mode, and in the same REPEATABLE READ transaction refuses
# unless the publisher's own score bundle (narrowed to okx_web3_solana) grades
# every window passed and trust_bound with matching score rows; every season
# whose head does not list okx_web3_solana gets an awaiting_first_publication
# isolation row, and the postflight refuses if any season would stop serving.
# It needs 20261130111007 (the exhaustion registration) and 20261203111529
# (the bundle), so it follows them, and the website/worker release that drops
# okx_web3_solana from PUBLIC_RANKING_SOURCE_QUARANTINES must serve first.
# Drops constraints only, no trigger, nothing 192134 guards, so 192134 stays
# last. lock_timeout 3 s (re-run outside a season publication).
# 20261212193717 bounds the derived-board LATERAL of
# public.rank_publication_trust_evidence to the requested snapshots (#1048):
# the planner decorrelated it and re-proved every PASSED derived snapshot on
# each call, so the seal-time evidence RPC crossed the 50 s step timeout and
# every season publication was refused from 2026-12-10. One redundant
# predicate; identical output (production dry run 2026-12-13: 26/26 rows,
# diff 0). Its preflight pins the 20261128214042 body; touches no table
# 192134 guards, so 192134 stays last.
# 20261212203429 lets a public row without an attested copier count of its
# own take the one the latest PASSED native board of another timeframe of the
# same source attested for the same trader (#1057: mexc_futures and
# btcc_futures have one native board window, so their other windows never
# published a copier count). One function,
# arena.publication_score_rows_segment_json; its preflight pins the
# 20261130113729 body. Rows that published a copier count keep it. No table,
# trigger or caller changes, nothing 192134 guards, so 192134 stays last. The
# sibling board is bound exactly like the row's own (RAW, run, source,
# timeframe; no terminal_state filter): a 'complete'-only draft matched no
# mexc row in a production dry run (2026-12-13). Dry-run one platform segment
# in a rolled-back transaction first and confirm mexc 30D/90D carry values.
# 20261202182549 lets the native rank-publication trust rule grade a V4
# (manifest@4) board on the attempt evidence its publication bound into the
# snapshot (#856): a V4 publication writes no metric-trust run, so until this
# file every PASSED bitget_futures board is isolated as "untrusted". It
# replaces only arena.rank_publication_native_trust_evidence (its preflight
# pins the 20261128214042 body) and changes no V3 grade, so it is listed
# right after the 005542 registration it completes; no table 192134 guards
# is touched, so 192134 stays last.
# 20261201102006 registers the mexc_futures profile capture contract (#809;
# pnl, roi at 30D only: the exchange's own 30D values the derived mexc 30D
# board ranks on; 90D has no recorded NINETY_DAYS response and stays legacy)
# in the registry of predeploy 20261116215328. Inert
# before the worker release that carries the same contract document (that
# worker opens no mexc_futures attempt without it); a worker carrying it before
# it is applied has every start refused and publishes unattested as today.
# Independent of 015119, 235710, 000026 and 180606; refuses a replay, an
# earlier mexc_futures registration, an adapter or product-type mismatch. The
# expected set and the serving readers do not read this registry, so every
# season keeps serving (PG17 proof). It inserts one row and touches no table
# 192134 guards, so 192134 stays last. lock_timeout 3 s.
# 20261204140109 registers mexc_futures-profile-capture@2 (#924; pnl, roi at
# 30D and 90D, the recorded NINETY_DAYS evidence) as a second row next to the
# @1 row of 20261201102006, which stays (append-only registry keyed by source
# and contract name; attempts and 30D stats cite @1). Its preflight requires
# exactly that @1 row, so it follows 20261201102006 directly. ORDER WITH THE
# WORKER: apply it BEFORE the worker release that carries @2. Applied first it
# is inert (the running @1 worker keeps resolving the @1 row). A @2 worker
# before it has every mexc_futures attempt start refused, publishes its
# profiles unattested, and the mexc 30D board that @1 serves leaves the public
# leaderboard until this file is applied. Refuses a replay, a missing or
# drifted @1 row, an adapter or product-type mismatch. The expected set and
# the serving readers do not read this registry, so every season keeps serving
# (PG17 proof). It inserts one row and touches no table 192134 guards, so
# 192134 stays last. lock_timeout 3 s.
# 20261204194819 registers mexc_futures-profile-capture@3 (#953; mdd, pnl, roi,
# sharpe, total_positions, win_rate at 30D and 90D, the four added metrics
# shown to move with the window by the two recorded captures) as a third row
# next to the @1 and @2 rows, which stay. Its preflight requires exactly those
# two rows, so it follows 20261204140109 directly. ORDER WITH THE WORKER: apply
# it BEFORE the worker release that carries @3. Applied first it is inert (the
# running @2 worker keeps resolving the @2 row). A @3 worker before it has
# every mexc_futures attempt start refused, publishes its profiles unattested,
# and the mexc 30D / 90D boards that @2 serves leave the public leaderboard
# until this file is applied. Refuses a replay, a missing or drifted @1 or @2
# row, an adapter or product-type mismatch. The expected set and the serving
# readers do not read this registry, so every season keeps serving (PG17
# proof). It inserts one row and touches no table 192134 guards, so 192134
# stays last. lock_timeout 3 s.
# 20261204200352 registers gate_futures-profile-capture@1 (#953;
# total_positions at 7D / 30D / 90D, the per-window trade_num of the
# trader/detail response) as the first profile contract of gate_futures. It
# depends on no other registration and is listed after 20261204194819 only to
# keep the profile registrations together. Either order with the worker is
# safe: applied first it is inert (the running worker has no contract for
# gate_futures and opens no attempt); a worker carrying the contract before it
# has every gate_futures attempt start refused and publishes the profile
# unattested, exactly as today. gate_futures has no derived window and the
# contract lists no sort metric, so board derivation is untouched. Refuses a
# replay, an earlier registration, an adapter or product-type mismatch. The
# expected set and the serving readers do not read this registry, so every
# season keeps serving (PG17 proof). It inserts one row and touches no table
# 192134 guards, so 192134 stays last. lock_timeout 3 s.
# 20261130182537 creates public.wallet_claim_challenges (#786, #794): wallet
# claim challenges move from Upstash Redis to this service-role-only table. It
# is a new, independent table (no trigger, no change to an existing object), so
# it depends on nothing above; it is postdeploy so it can go through the
# single-file channel, applied before the website release that reads it.
# 20261130224628 adds public.leaderboard_ranks.pnl_currency (text, NULL, no
# default; catalog-only on PG17) and appends it to public.public_ranked_leaderboard
# as its last column (#802). It accepts the 20261129122802 view or #728's
# 20261130114329 view (rank_board), so it follows 122802 and, when present,
# 114329. It must be applied BEFORE the scoring worker and website release that
# write and select the column by name. No trigger, constraint or index; no row
# written; touches no table the worker startup gate or 192134 guards.
# lock_timeout 3 s (retry outside a season publication).
# 20261204221302 adds public.leaderboard_ranks.roi_basis (text, NULL, no
# default; catalog-only on PG17) and appends it to public.public_ranked_leaderboard
# as column 41 (#1033): the label of an ROI that Arena computed (gtrade). It
# accepts only the 40-column 20261130224628 view, so it follows 114329 and
# 224628. It must be applied BEFORE the scoring worker and website release that
# write and select the column by name. No trigger, constraint or index; no row
# written; touches no table the worker startup gate or 192134 guards.
# lock_timeout 3 s (retry outside a season publication).
# 20261204174015 registers gate_futures and gate_cfd as live boards
# (reported_total_drift, 1% of the board, at most 30 rows) in the append-only
# exhaustion registry (#944). It needs the declaration 114230 makes valid, so
# it follows it. Apply it BEFORE the worker release that captures gate in this
# mode: that release cannot finalize a gate capture without the rows, while an
# older release does not read them. It writes only the two registry rows: no
# capture contract, expected set or serving row changes. It refuses a replay
# or an earlier gate registration and touches no table 192134 guards.
# 20261204201842 registers bitget_bots_futures-profile-capture@1 and
# bitget_bots_spot-profile-capture@1 (#1001; pnl, roi at 7D and 30D; the
# exchange's "90" figure is cumulative and is not registered). It follows the
# other profile capture registrations. Apply it BEFORE the worker release
# that carries the two code contracts: applied first it is inert, while a
# worker carrying them without the rows has every bots profile attempt start
# refused and publishes unattested as today. Both sources stay under the
# public ranking quarantine; no source or serving row changes. It refuses a
# replay or an earlier registration on either source and touches no table the
# worker startup gate or 192134 guards.
# 20261204195344 deletes the arena.trader_stats rows of bitget_bots_futures and
# bitget_bots_spot at timeframe 90 (#972): the parser stored Bitget's
# cumulative-since-creation figure there as a 90-day one. Apply it only AFTER
# the worker release whose parser no longer writes those rows (#977); it
# refuses while the newest 90D row is as new as the newest 7D row. Scoped to
# the two sources and timeframe 90, bounded at 2,500 rows, replay-safe. Touches
# no table the worker startup gate or 192134 guards.
# 20261204215228 registers gtrade-profile-capture@1 (#1000; roi at 7D, 30D and
# 90D). The value is derived by Arena from the captured trades pages (window
# realized net PnL / peak open collateral), declared as the versioned
# derivation gtrade-peak-open-collateral-roi@1, never an exchange value. Apply
# it BEFORE the worker release that carries the code contract: applied first
# it is inert, while a worker carrying the contract without the row has every
# gtrade profile attempt start refused and publishes unattested as today.
# gtrade stays shadow; no source or serving row changes. It refuses a replay
# or an earlier registration on the source and touches no table the worker
# startup gate or 192134 guards.
# 20261216123944 registers bitget_futures-profile-capture@1 (#1408, #953;
# total_positions at 7D / 30D / 90D, the per-window totalTrades of the type 1
# cycleData response) as the first profile contract of bitget_futures. It
# depends on no other registration and is listed after 20261204215228 only to
# keep the profile registrations together. Either order with the worker is
# safe: applied first it is inert (the running worker has no contract for
# bitget_futures and opens no attempt); a worker carrying the contract before
# it has every bitget_futures attempt start refused and publishes the profile
# unattested, exactly as today. bitget_futures has no derived window and the
# contract lists no sort metric, so board derivation is untouched. Refuses a
# replay, an earlier registration, an adapter or product-type mismatch. The
# expected set and the serving readers do not read this registry, so every
# season keeps serving (PG17 proof). It inserts one row and touches no table
# 192134 guards, so 192134 stays last. lock_timeout 3 s.
# 20261216131438 registers xt_futures-profile-capture@1 (#1421, #953;
# total_positions at 7D / 30D / 90D, the per-window totalTransactions of the
# public leader-stats?accountId&recentDays response) as the first profile
# contract of xt_futures. It depends on no other registration and is listed
# after 20261204215228 only to keep the profile registrations together. Either
# order with the worker is safe: applied first it is inert (the running worker
# has no contract for xt_futures and opens no attempt); a worker carrying the
# contract before it has every xt_futures attempt start refused and publishes
# the profile unattested, exactly as today. xt_futures has no derived window
# and the contract lists no sort metric, so board derivation is untouched.
# Refuses a replay, an earlier registration, an adapter or product-type
# mismatch. The expected set and the serving readers do not read this
# registry, so every season keeps serving (PG17 proof). It inserts one row and
# touches no table 192134 guards, so 192134 stays last. lock_timeout 3 s.
# 20261216145654 registers phemex_futures-profile-capture@1 (#1448, #953;
# total_positions at 30D / 90D, the per-window tradeData.tradeCount{30|90}d of
# the public v3/user?userId response, bound by the per-window
# pnl-rate-chart?period&userId request) as the first profile contract of
# phemex_futures. It depends on no other registration and is listed after
# 20261216131438 only to keep the profile registrations together. Either
# order with the worker is safe: applied first it is inert (the running worker
# has no contract for phemex_futures and opens no attempt); a worker carrying
# the contract before it has every phemex_futures attempt start refused and
# publishes the profile unattested, exactly as today. phemex_futures has no
# derived window and the contract lists no sort metric, so board derivation is
# untouched. Refuses a replay, an earlier registration, an adapter or
# product-type mismatch. The expected set and the serving readers do not read
# this registry, so every season keeps serving (PG17 proof). It inserts one
# row and touches no table 192134 guards, so 192134 stays last. lock_timeout 3 s.
# 20261217162346 registers bitget_futures_uta-profile-capture@1 (#1584, #953;
# total_positions at 7D / 30D / 90D, the per-window totalTrades of the type 2
# uta/performance {portfolioId, cycleTime} response) next to the type 1 row of
# 20261216123944, which it requires (it refuses unless that row is the
# source's only one), so it follows it. Either order with the worker is safe:
# applied first it is inert (the running worker opens no type 2 attempt); a
# worker carrying the contract before it has every type 2 start refused and
# publishes those profiles unattested, exactly as today, while its type 1
# attempts are unaffected. bitget_futures has no derived window and neither
# contract lists a sort metric, so board derivation is untouched. Refuses a
# replay, a missing or drifted type 1 row, an adapter or product-type
# mismatch. No reader assumes one contract per source, and the expected set
# and the serving readers do not read this registry, so every season keeps
# serving (PG17 proof). It inserts one row and touches no table 192134 guards,
# so 192134 stays last. lock_timeout 3 s.
# 20261217222839 hides the stored current positions of a trader whose source
# answered "not public" (#843): one guard at the top of the positions branch
# of public.arena_records_page returns no rows and availability not_public
# while arena.traders.meta.positions_declined_at is set. Its preflight pins the
# body production runs (md5 092394a5..., installed by 20260803090000 /
# 20261111134937; read-only check 2026-12-17) and takes the slot of
# 20261217211808, which pinned the 20260804042000 body production does not have
# and is now SUPERSEDED. The deploy owner compares md5(prosrc) first. Either
# order with the worker is safe: without the worker no trader has the marker
# and the output is unchanged; the marker alone is a meta key nothing else
# reads. Same OID, signature, owner and ACL; no table 192134 guards, so 192134
# stays last. lock_timeout 3 s.
# 20261217235440 creates arena.rank_publication_exclusions (#1638): which
# scored traders a rank publication left out, the reason code and the values
# the rule read. One new table and four indexes; RLS on, no policy, SELECT for
# service_role only. No trigger, no foreign key, no change to any existing
# object, so nothing the ingest worker startup gate pins and no table 192134
# guards; 192134 stays last. Either order with the worker is safe: the
# publisher probes the table after its transaction ended and skips (one log
# line) while it is missing, and no reader depends on it. lock_timeout 3 s.
# 20261218215505 puts bitget_spot, bitget_cfd and bitget_futures Tier-D in one
# shared rate-limit group (#1660): two keys in arena.sources.meta on three
# rows, every other key kept; refuses a missing row or a different group. A
# data change only, so nothing the worker startup gate pins changes and
# 192134 stays last. Postdeploy because only the worker with #1665 reads the
# keys (an older worker ignores them). lock_timeout 3 s.
# 20261227222106 deletes the stored positions, position history and copier
# records of bitget_spot, bitget_cfd and blofin_spot (#1676): the rows were
# captured from the futures endpoints and describe another account (#1637).
# It takes the slot of 20261219204830 and 20261227202100 (same deletes, only
# for the traders that have rows; see SUPERSEDED_MIGRATIONS, #1691, #1704).
# Data only; refuses on a verified position-history row or on more than
# 25,000 rows. Postdeploy because the ingest worker must already carry #1644,
# otherwise the rows are written again. No SQL rollback: export the rows first
# (scripts/maintenance/export-wrong-account-detail-rows.mjs). 192134 stays
# last. lock_timeout 3 s.
# 20261219210636 appends style_categories (jsonb) to
# public.public_ranked_leaderboard as column 43 (#1621 PR-C): the unified
# trading-style categories the publisher (PR-B) stores in the existing
# leaderboard_ranks.score_factors, passed through as score_factors ->
# 'style_categories' (NULL until PR-B writes the key; -> never raises). No
# table column, no row written. It accepts only the 42-column 20261215015225
# view (or its own, or the one its rollback leaves), so it follows 015225.
# CREATE OR REPLACE VIEW only: public.search_published_identities (214314)
# depends on the view and is kept. Apply BEFORE the website release that
# selects or filters on the column (PR-D). lock_timeout 3 s.
# 20261219211736 adds 'style_categories' to every publication score row
# (#1621 PR-B2): the trader's unified style categories from
# arena.traders.meta, only while fresh (72 h), NULL otherwise. One body
# restated over the reviewed 20261214205040 one (prosrc sha256 pinned), so it
# follows that file; output otherwise identical, no table, grant or anything
# the worker startup gate pins, and 192134 stays last. Postdeploy, and only
# after the scoring-worker release that contains the PR-B2 publisher change:
# an older publisher's strict score-row parse rejects the new key and every
# publication would fail. lock_timeout 3 s.
# 20261212203206 registers bitunix_futures as a live board
# (reported_total_drift, 0.25% of the board, at most 20 rows) in the
# append-only exhaustion registry (#1060). It needs the declaration 114230
# makes valid, so it follows it. Apply it BEFORE the worker release that
# captures bitunix_futures in this mode: that release cannot finalize a
# capture without the row, while an older release does not read it. It writes
# only the one registry row: no capture contract, expected set or serving row
# changes. It refuses a replay or an earlier registration and touches no table
# 192134 guards.
# 20261212213409 lets the two bitget_bots sources declare a derived 7D window
# (#1067, #719 step 4a-2): it replaces the arena.sources contract CHECK
# (timeframes_derived {} or {7}), widens arena.guard_bitget_bot_leaderboard_entry
# to accept derived 7D entries next to the native 30D identity-only ones, and
# sets timeframes_derived = {7}. Apply it only AFTER the worker release that
# contains #1068 is running: an older worker's startup gate requires {} for
# these sources and refuses to start. The public ranking quarantine is not
# touched. It adds no trigger and changes no column on arena.sources (the
# worker startup gate pins those) and touches no table 192134 guards.
# 20261213001647 skips the sibling copier-count lookup of 20261212203429 for
# rows whose own copier count is attested (#1082: that per-row LATERAL took
# the scoring read from 21-24 s to 32-36 s per window). One predicate in
# arena.publication_score_rows_segment_json; byte-identical output (PG17
# proof); its preflight pins the 20261212203429 body (d10475eb). After it,
# neither 20261130113729 nor 20261212203429 may be replayed. No table, index,
# trigger or caller changes, nothing 192134 guards. Dry-run the 90D segments
# in a rolled-back transaction first: same md5 per segment, total time back
# near the pre-#1065 level.
# 20261214024656 makes the derived headline proof lookup of
# arena.publication_score_rows_segment_json read the entry evidence first, by
# primary key, only for a derived board (#1120: on native boards the lookup
# still fetched every profile attempt/outcome of the trader, about 45% of the
# cold reads of the scoring read). Byte-identical output (PG17 proof); its
# preflight pins the 20261213001647 body (66aaeab1). After it, none of
# 20261130113729, 20261212203429, 20261213001647 may be replayed. No table,
# index, trigger or caller changes, nothing 192134 guards. Dry-run the 90D
# segments in a rolled-back transaction first: same md5 per segment.
# 20261214033129 finishes 20261214024656: the capture of the derived headline
# proof is read through LATERAL subqueries on the evidence row, so the planner
# can no longer drive it from the trader's profile attempts (after 024656 the
# cold 90D read was still ~70 s, 11.2k of 18k reads in that outcome scan).
# Byte-identical output (PG17 proof, plan asserted with ANALYZE); its
# preflight pins the 20261214024656 body (3194ff9b). None of the earlier
# bodies may be replayed after it. No table, index, trigger or caller changes.
# 20261214210352 moves the refresh-mv-source-capabilities pg_cron job from
# hourly at :17 to every six hours at :37 of 01/07/13/19 UTC (#1122: ~605 MiB
# of physical reads per run for a 32 kB view whose reader tolerates staleness).
# Same job name and command; it refuses unless the job is exactly as
# 20261117204557 left it. No view, function, table or grant changes.
# 20261214213117 makes arena_weekly_leaders pool the published 7D leaderboard
# (public_ranked_leaderboard) instead of every raw snapshot row (#955 R-04:
# the raw pool led with clamped ROI 10000 rows Arena does not rank). Same
# signature and JSON keys; preflight pins the current body (72d31755).
# No table, index, trigger or caller changes.
# 20261214205040 releases bitget_bots_futures and bitget_bots_spot into the
# public ranking for 7D and 30D only (#1137, #719 step 4c). It restates six
# functions (score rows, score bundle segment, expected set, count-gate
# pending reader, first-screen / exchange readers; the weekly reader is left
# to #955) without their
# source-level bot exclusion; its preflight pins the sha256 of each body it
# replaces, so it must be regenerated if any of the six is redefined
# first. It
# replaces the leaderboard_ranks guard by one that still refuses the two
# sources in every season except 7D and 30D. It writes no arena.sources row.
# Apply it only AFTER the website and scoring-worker release that contains
# #1129 (else the publisher drops every bot row) and after 20261212213409 and
# 20261214033129. Like every promotion it isolates the newly expected sources
# from each sealed head (awaiting_first_publication) and refuses unless every
# season that served before still serves; its evidence preflight refuses
# unless both sources have a publishable 7D and 30D board at apply time.
# 20261214003134 (listed after 20261214205040) promotes gtrade from shadow to serving (#1098, owner decision
# on #708: Arena computes the capital basis and ranks on the resulting ROI).
# It flips serving_mode and, in the same REPEATABLE READ transaction, refuses
# unless the publisher's own score bundle (narrowed to gtrade) grades every
# window passed and trust_bound with matching score rows of which at least
# half carry an attested roi_pct; every season whose head does not list gtrade
# gets an awaiting_first_publication isolation row, and the postflight refuses
# if any season would stop serving. It needs 20261204215228 (the profile
# capture contract), 20261204221302 (roi_basis) and 20261203111529 (the
# bundle), a full profile cycle of the worker release that carries the gtrade
# contract, and the scoring/website release of #1073 (the basis label).
# Drops no constraint, takes no lock on public.leaderboard_ranks, adds no
# trigger, touches nothing 192134 guards and leaves bitfinex in shadow.
# 20261215162651 moves gtrade's board PnL to its real unit (#1341): the
# arena.sources currency USDC -> USD (guarded by the old value) and metric
# contract v2 (USD) replacing v1 through the retirement mechanism
# (20261116203816). Apply it after 20261214003134 and after the worker
# release whose lib/metric-trust.ts registers gtrade v2; between the two the
# worker's contract parity check fails for gtrade only. Boards already
# PASSED stay trust-bound: the publication trust rule
# (rank_publication_native_trust_evidence) does not compare currencies; the
# attempt source_currency = source currency check runs only when a capture's
# observations are written, so only a capture in flight at apply time is
# refused. Applied 2026-12-16 01:37Z: the 02:00Z publication kept gtrade in
# all three windows with pnl_currency USD. No rollback file (retirements are
# append-only); roll back forward with a v3.
#
# 20261215191650 does the same for gmx (#1369): its board values are GMX v2
# 1e30 fixed-point USD (docs.gmx.io), not USDC. arena.sources gmx USDC -> USD
# and contract v2 (roi + pnl, USD) replacing v1 (20261118114212). Apply it
# after the worker release whose lib/metric-trust.ts registers gmx v2, outside
# a gmx capture and the even-hour publication; PASSED USDC boards stay
# trust-bound, as measured with gtrade. No rollback file; roll back forward.
# 20261214214314 fixes both search RPCs (#1160): they failed in production on
# every call (similarity() is in the extensions schema, off their search_path)
# and read the frozen trader_sources. They now read the new materialized view
# public.search_published_identities (published identities, trigram indexed,
# refreshed every two hours at :25 by pg_cron). Signatures unchanged;
# preflight pins both current bodies.
# 20261215012620 precomputes arena_exchange_rankings (#955 R-04): the live
# computation took ~34 s per call (85k trader_stats lookups). The unchanged body
# becomes arena_exchange_rankings_compute; the public function reads the
# materialized view exchange_rankings_precomputed (7/30/90), refreshed at :45
# of odd hours by pg_cron. Preflight pins the current body.
# 20261215021901 makes SIWE nonces server-side single use (#1255): new table
# public.siwe_nonces (RLS on, no policies, service_role only) and the
# issue_siwe_nonce / consume_siwe_nonce functions (DELETE ... RETURNING,
# five-minute expiry, bounded sweep of expired rows). Apply BEFORE the API
# release that calls them; the old cookie-only routes ignore the table.
# 20261215021253 backfills app_metadata.siwe_wallet onto wallet-only accounts
# already bound to their own address (#1255 pre-registration hijack; the
# verify route now requires that marker for any account found by its
# <address>@wallet.arena email). Data only: no trigger, function or grant.
# No release-order constraint: the backfilled accounts are bound and sign in
# through the wallet_address lookup, so it may run before or after the route.
# 20261215021059 closes the browser read of the base table (#1258): it
# revokes SELECT/MAINTAIN on public.leaderboard_ranks (partitions stay owner-only)
# and EXECUTE on the dead invoker readers get_distinct_sources(text) and
# get_leaderboard_latest_by_source() from PUBLIC, anon and authenticated.
# public_ranked_leaderboard keeps serving anon (security_invoker = false,
# owned by postgres; the preflight refuses otherwise). RLS and the read
# policy are untouched; no lock beyond the ACL update.
# 20261215020055 moves the board capture of ten small sources (kucoin_futures,
# okx_futures, okx_spot, lbank_futures, phemex_futures, bitget_cfd,
# blofin_futures, blofin_spot, htx_futures, gate_cfd; 100-530 rows a board)
# from every 5 hours to every 2 (#1230): on these volatile boards the lag was
# most of the disagreement with the exchange. Only cadence_tier_a, only a row
# still at 5 hours; any other value refuses. The hourly scheduler reconcile
# picks it up. Watch worker restarts and entry partition growth for 24 hours.
# 20261215015225 appends data_as_of (timestamptz) to
# public.public_ranked_leaderboard as column 42 (#1199): each row's own data
# time, read from the existing leaderboard_ranks.score_factors ->> 'data_as_of'
# through a guard that yields NULL for anything that is not a strict ISO-8601
# UTC instant, so no stored content can fail the view. No table column, no row
# written. It accepts only the 41-column 20261204221302 view (or its own, or
# the one its rollback leaves), so it follows 221302. CREATE OR REPLACE VIEW
# only: public.search_published_identities (214314) depends on the view and is
# kept. It must be applied BEFORE any website release that selects the column;
# independent of the scoring worker that writes the key (#1221).
# lock_timeout 3 s.
# 20261214210313 moves the stored XT `pnl` chart series (a cumulative return
# the old parser stored as pnl, #1053) into arena.trader_series_quarantine and
# deletes them from arena.trader_series / trader_series_weekly. Apply only
# after the ingest release containing #1126 runs on every node: the old parser
# writes the rows back, and the preflight requires stored XT roi series rows.
# Guards pin the reviewed row ranges (251,584 daily / 1,531 weekly on
# 2026-12-15) and refuse any row that is not a USDT-labelled decimal return.
# Reversible from the quarantine (rollback file); a replay is a no-op.
# 20261215125251 adds publicSource to each source of public.arena_source_capabilities()
# (#1291): the public name ranking rows carry, so the website can match a row to
# its source's derived periods. One key appended; preflight pins the
# 20260804051000 body. No table or grant change; apply before the website reads it.
# 20261215193535 lets public.arena_bot_header accept the derived 7D window the
# Bitget bot sources carry since 20261212213409 (#1381): its canonical_source
# required timeframes_derived = '{}' and returned NULL for every bot. One
# predicate; preflight pins the 20261130110208 body (md5 93097211...). Reads
# still only the non-derived 30D snapshot. No table or grant change.
# 20261216221541 drops four market tables with no writer or reader since #1490
# (funding_rates, open_interest, market_benchmarks, market_conditions) and three
# functions with no caller (get_latest_funding_rates, get_latest_open_interest,
# get_data_gap_summary) (#1544). Back up the tables first; preflight refuses if a
# row count grew, a body md5 changed or anything else depends on them. RESTRICT.
# 20261216222443 rewrites get_following_posts_page (hot_score output becomes
# live engagement) and get_personalized_feed (hot component becomes the
# hot-rank.ts key) so neither reads posts.hot_score, then drops that column,
# its three indexes and four dead functions (#1546). Bodies pinned by md5;
# every DROP RESTRICT. Either order with the website is safe.
POSTDEPLOY_MIGRATIONS=(
  20261111135144_freeze_legacy_position_history_relations_prod_creator.sql
  20260716192000_social_edge_write_contract.sql
  20260717120000_trader_follows_composite_identity.sql
  20261115142045_clean_derived_formal_win_rate_scoped_probe.sql
  20261114211034_public_source_attempt_bound_capture_contracts.sql
  20261115160917_public_source_exhaustion_and_total_capture_contracts.sql
  20261116204359_move_public_sources_to_local_region_prod_state.sql
  20261116203817_binance_web3_bsc_metric_contract_v2.sql
  20261116204006_publication_score_rows_board_headline_only.sql
  20261116210122_publication_score_rows_require_stats_evidence.sql
  20261116210657_rank_publication_evidence_score_input_digest.sql
  20261116215329_publication_score_rows_profile_attested.sql
  20261117015119_register_profile_capture_contracts.sql
  20261117204948_move_binance_sources_to_local_region.sql
  20261117204557_source_capabilities_refresh_index_probe.sql
  20261118114301_hyperliquid_board_capture_contract.sql
  20261118112703_metric_trust_exhaustion_observation_authority.sql
  20261118113319_binance_leaderboard_page_size_served_caps.sql
  20261118114230_leaderboard_exhaustion_reported_total_drift.sql
  20261118113759_expected_sources_require_capture_contract.sql
  20261118141652_toobit_leaderboard_single_page.sql
  20261118150737_public_boards_larger_served_pages.sql
  20261118161307_tier_a_window_receipt_exhaustion_branch.sql
  20261118134500_register_binance_live_board_exhaustion_contracts.sql
  20261120233328_publication_score_rows_board_attested_freshness.sql
  20261120190124_register_bybit_mt5_live_board_exhaustion_contract.sql
  20261121185937_metric_trust_readiness_bounded_lineage_count.sql
  20261118135918_trust_evidence_retention.sql
  20261118144144_rank_publication_trust_requires_run.sql
  20261121201553_visible_sources_from_served_ranks.sql
  20261122152622_metric_trust_observation_lineage_per_statement.sql
  20261122154211_score_bundle_index_only_entry_counts.sql
  20261127103322_score_bundle_columnar_rows.sql
  20261118134316_raw_retention_backlog_census.sql
  20261120235710_register_blofin_spot_profile_capture_contract.sql
  20261128180606_register_btcc_okx_profile_capture_contracts.sql
  20261128211446_derived_leaderboard_evidence_ledger.sql
  20261128214042_derived_board_publication_read_side.sql
  20261123020207_metric_trust_artifact_raw_integrity_per_statement.sql
  20261122201611_row_eligibility_roi_pnl_only.sql
  20261123021904_public_ranked_leaderboard_window_flags.sql
  20261124114140_stale_source_hides_only_its_own_rows.sql
  20261127104836_public_ranked_leaderboard_inline_row_policy.sql
  20261124114433_register_bitget_spot_live_board_exhaustion_contract.sql
  20261127101312_bitget_cfd_one_row_per_trader_exhaustion_contract.sql
  20261125035803_readiness_reads_run_metadata_once.sql
  20261125183157_clear_gate_cfd_unverified_mdd.sql
  20261127094031_xt_spot_out_of_serving.sql
  20261127200517_trader_stats_score_input_value_inline.sql
  20261127201511_metric_trust_observations_drop_lookup_index.sql
  20261127202748_tier_a_window_republish_receipt.sql
  20261128181305_trader_history_continuation_table.sql
  20261128001007_trader_stats_drop_as_of_index.sql
  20261128001008_traders_drop_last_seen_index.sql
  20261128022325_trader_stats_fillfactor_90.sql
  20261128022326_traders_fillfactor_90.sql
  20261128165939_exchange_rankings_stats_pk_lookup.sql
  20261128172341_trader_stats_drop_tf_roi_index.sql
  20261128173314_metric_trust_observations_snapshot_unique_key.sql
  20261129190425_restore_profile_notification_acl_after_claim_cutover.sql
  20261129122802_leaderboard_ranks_win_rate_basis.sql
  20261129122803_publication_score_rows_win_rate_basis.sql
  20261118114212_gmx_attempt_bound_capture_contract.sql
  20261129221307_core_modules_board_backed_freshness.sql
  20261130113530_purge_stale_leaderboard_rank_sources.sql
  20261130114537_trader_lifecycle_labels.sql
  20261118115310_phemex_attempt_bound_capture_contract.sql
  20261118114254_mexc_futures_total_capture_contract.sql
  20261121000026_register_bitget_cfd_profile_capture_contract.sql
  20261130110208_bot_header_accept_neutral_direction.sql
  20261130111007_register_okx_web3_solana_live_board_exhaustion_contract.sql
  20261130113155_gtrade_attempt_bound_capture_contract.sql
  20261130120413_bitfinex_ranked_snapshot_capture_contract.sql
  20261130113729_score_bundle_platform_segments.sql
  20261203111529_rank_publication_proven_count_gate_keeps_last_passed.sql
  20261130122719_publication_source_idle_counts.sql
  20261130132622_leaderboard_exhaustion_signed_boundary_proof.sql
  20261130133327_bitmart_attempt_bound_capture_contract.sql
  20261130140429_leaderboard_outcome_exhaustion_holds_accepts_v4.sql
  20261201005542_register_bitget_futures_signed_boundary_v4_capture_contract.sql
  20261202182549_rank_publication_trust_accepts_v4_attempt_bound.sql
  20261201102006_register_mexc_profile_capture_contract.sql
  20261204140109_register_mexc_profile_capture_contract_v2.sql
  20261204194819_register_mexc_profile_capture_contract_v3.sql
  20261204200352_register_gate_futures_profile_capture_contract.sql
  20261204201842_register_bitget_bots_profile_capture_contracts.sql
  20261204215228_register_gtrade_profile_capture_contract.sql
  20261216123944_register_bitget_futures_profile_capture_contract.sql
  20261216131438_register_xt_futures_profile_capture_contract.sql
  20261216145654_register_phemex_profile_capture_contract.sql
  20261217162346_register_bitget_futures_uta_profile_capture_contract.sql
  20261217222839_hide_declined_positions_on_prod_records_page.sql
  20261130182537_wallet_claim_challenges_table.sql
  20261130114329_usdx_rank_board_columns.sql
  20261130142226_rank_board_hero_counts.sql
  20261130114330_usdx_rank_board_split_on.sql
  20261130224628_leaderboard_ranks_pnl_currency.sql
  20261204221302_leaderboard_ranks_roi_basis.sql
  20261202191203_bybit_mt5_rate_budget_step1.sql
  20261202212025_bingx_futures_rate_budget_step1.sql
  20261202212443_bingx_futures_attempt_bound_capture_contract.sql
  20261203110711_bitfinex_numeric_pagination_kind.sql
  20261204135757_count_gate_pending_windows_for_freshness.sql
  20261204140446_promote_bingx_futures_rank_serving.sql
  20261204174015_register_gate_live_board_exhaustion_contracts.sql
  20261204181455_raw_orphan_scan_c_collation.sql
  20261204192852_promote_okx_web3_solana_rank_serving.sql
  20261204195344_drop_bitget_bots_cumulative_90d_stats.sql
  20261212193717_trust_evidence_derived_lateral_bounded.sql
  20261212203206_register_bitunix_live_board_exhaustion_contract.sql
  20261212203429_publication_score_rows_copier_count_window_carry.sql
  20261212213409_bitget_bots_derived_7d_window.sql
  20261213001647_publication_score_rows_copier_carry_guarded.sql
  20261214024656_publication_score_rows_derived_proof_native_gate.sql
  20261214033129_publication_score_rows_derived_proof_lateral_order.sql
  20261214210352_source_capabilities_refresh_six_hourly.sql
  20261214213117_weekly_leaders_from_published_ranks.sql
  20261214205040_promote_bitget_bots_window_rank_serving.sql
  20261214003134_promote_gtrade_rank_serving.sql
  20261214214314_search_reads_published_identities.sql
  20261215012620_exchange_rankings_precomputed.sql
  20261215021901_siwe_nonces_server_single_use.sql
  20261215021253_siwe_wallet_marker_backfill.sql
  20261215021059_revoke_anon_leaderboard_ranks_base_read.sql
  20261215020055_small_board_tier_a_cadence_two_hours.sql
  20261215015225_public_ranked_leaderboard_data_as_of.sql
  20261214210313_quarantine_xt_board_chart_pnl_series.sql
  20261215125251_source_capabilities_public_source.sql
  20261215162651_gtrade_pnl_currency_usd_contract_v2.sql
  20261215191650_gmx_pnl_currency_usd_contract_v2.sql
  20261215193535_bot_header_accept_derived_7d_window.sql
  20261216221541_drop_dead_market_tables_and_functions.sql
  20261216222443_feed_rpcs_live_engagement_drop_posts_hot_score.sql
  20261217235440_publication_exclusion_details.sql
  20261218215505_bitget_tier_d_shared_rate_group.sql
  20261227222106_cleanup_wrong_account_detail_rows_with_rows.sql
  20261219210636_public_ranked_leaderboard_style_categories.sql
  20261219211736_publication_score_rows_style_categories.sql
  20261130131613_drop_zero_reference_legacy_tables.sql
  20261122204058_resolve_trader_public_source.sql
  20261124225312_hero_stats_exclude_idle_window.sql
  20261111192134_tier_a_execution_claim_enforcement_later_raw_guards.sql
)
readonly -a POSTDEPLOY_MIGRATIONS

# Classified but NEVER emitted by this runner: each is applied by itself through
# the ADR-023 single-file channel inside its own operational window, at the
# position docs/LAUNCH_CHECKLIST.md ("ADR-023 单文件迁移") fixes. They are not a
# phase of the ordered manifest; render-predeploy-one rejects them.
# - 20261111134937 replaces 20260803090000, the first file of the
#   record/publication chain (0900 -> 20260803100000 -> 20260803101000) that
#   docs/V1_EXECUTION_STATUS_2026-08-03.md interleaves with the RAW-only bridge
#   deploy and legacy-call drain. Predeploy 20260804052000 requires the copier
#   aggregate body it installs, so it must be exact before 052000 runs.
# - 20261111194845 replaces 20260715231500 (GMX PnL v2 PREPARE). It and the
#   CUTOVER 20260715232500 run back to back with GMX ingest and
#   compute-leaderboard stopped throughout, before the first predeploy file
#   (the slot the 2026-11-11 whole-database rehearsal proved).
ADR023_SINGLE_FILE_MIGRATIONS=(
  20261111194845_fix_gmx_source_contract_current_population.sql
  20261111134937_record_provenance_clocks_prod_reader.sql
)
readonly -a ADR023_SINGLE_FILE_MIGRATIONS

# Files that run through apply-single-file, in addition to POSTDEPLOY: the two
# ADR-023 single-file replacements and the followers that the checklist pins to
# the same slots (GMX CUTOVER right after its PREPARE; the record/publication
# chain right after 20261111134937). The 2026-11-14 rehearsal applied them in
# exactly this order at exactly these positions.
# The last five are the identity/credential files that predate the manifest's
# classification start (2026-08-04). A read-only production audit on
# 2026-11-30 (#432) found all five missing from the ledger, their objects
# absent, and the deployed code calling them. They run after the record chain
# in the order V1_EXECUTION_STATUS_2026-08-03.md fixes: activation ->
# authorization -> Portfolio retirement -> Claim Phase A -> (Phase A smoke)
# -> Claim Phase B. Phase B's preflight refuses without Phase A; never apply
# A and B back to back without the smoke in between.
SINGLE_FILE_CHANNEL_MIGRATIONS=(
  20261111194845_fix_gmx_source_contract_current_population.sql
  20260715232500_quarantine_gmx_mixed_pnl.sql
  20261111134937_record_provenance_clocks_prod_reader.sql
  20260803100000_record_surface_publication_substrate.sql
  20260803101000_verified_position_history_publication_writer.sql
  20260803211000_b2c_activation_v2.sql
  20260803211500_trader_authorizations_server_only.sql
  20260803212000_legacy_portfolios_v1_retirement.sql
  20260803213000_trader_claim_v2_rpcs.sql
  20260803214000_trader_claim_v2_cutover.sql
)

# ADR-023 amendment 2026-11-14. The value is deliberately not a secret: it is
# an attestation the operator must type, recorded in docs/DECISIONS.md, that
# the owner opened this window for a single serialized operator. Closing the
# window means changing this constant.
LAUNCH_WINDOW_ATTESTATION='adr-023-amendment-2026-11-14:single-operator-ordered-psql'

require_launch_window() {
  if [[ "${ARENA_LAUNCH_WINDOW_CONFIRM:-}" != "$LAUNCH_WINDOW_ATTESTATION" ]]; then
    echo "$1 requires an owner-opened launch window: set ARENA_LAUNCH_WINDOW_CONFIRM to the ADR-023 amendment attestation" >&2
    exit 2
  fi
}

# Recovery repairs the immutable application snapshot whose original cutover
# was exactly these 41 migrations. Keep this prerequisite frozen: later launch
# additions must not delay an independently resumable recovery.
RECOVERY_PREREQUISITE_MIGRATIONS=(
  20260716111600_atomic_group_application_review.sql
  20260716111700_group_application_read_write_boundary.sql
  20260716111800_group_creation_membership_write_boundary.sql
  20260716112100_channel_membership_server_boundary.sql
  20260716112300_atomic_content_report_submission.sql
  20260716113800_private_report_evidence_storage.sql
  20260716113900_atomic_group_membership.sql
  20260716114000_atomic_direct_message_send.sql
  20260716114100_atomic_group_member_moderation.sql
  20260716114200_atomic_direct_message_delete.sql
  20260716114500_atomic_comment_block_authorization.sql
  20260716114600_group_membership_identity_guard.sql
  20260716114700_atomic_group_join_requests.sql
  20260716114800_atomic_group_invites.sql
  20260716114900_atomic_deleted_account_group_purge.sql
  20260716152647_atomic_existing_channel_member_add.sql
  20260716154731_atomic_report_moderation_queue.sql
  20260716160000_report_moderation_operation_id.sql
  20260716161000_atomic_group_channel_create.sql
  20260716163000_atomic_single_report_resolution.sql
  20260716164000_group_application_operation_replay.sql
  20260716165000_atomic_group_mute.sql
  20260716170000_group_edit_application_operation_replay.sql
  20260716171000_group_member_read_privacy.sql
  20260716172000_group_subscriptions_server_authority.sql
  20260716173000_group_audit_log_read_boundary.sql
  20260716174000_group_subscription_expiry_owner_compat.sql
  20260716175000_atomic_group_dissolution.sql
  20260716176000_atomic_group_pass.sql
  20260716176100_group_premium_entitlement.sql
  20260716177000_atomic_pro_official_groups.sql
  20260716178000_user_profile_write_authority.sql
  20260716178100_atomic_post_child_interactions.sql
  20260716179000_user_profile_handle_contract.sql
  20260716179100_user_profile_read_audience.sql
  20260716179200_user_profile_wallet_authority.sql
  20260716190000_atomic_user_follow.sql
  20260716191000_atomic_user_block.sql
  20260717220000_notification_read_authority.sql
  20260717222500_notification_type_contract.sql
  20260716192000_social_edge_write_contract.sql
)
readonly -a RECOVERY_PREREQUISITE_MIGRATIONS

# These index migrations were present in the immutable target application
# snapshot but omitted from the original cutover manifest. PostgreSQL forbids
# CREATE INDEX CONCURRENTLY inside a transaction, so each file runs in its own
# resumable autocommit session and receives its exact-body ledger row only after
# every index postflight succeeds.
CONCURRENT_RECOVERY_MIGRATIONS=(
  20260716090000_add_account_export_cursor_indexes.sql
  20260716091500_add_security_export_cursor_indexes.sql
  20260716094500_add_bookmark_export_cursor_indexes.sql
  20260716101500_add_interaction_export_cursor_indexes.sql
  20260716110000_add_domain_export_cursor_indexes.sql
)
readonly -a CONCURRENT_RECOVERY_MIGRATIONS

# These transactional migrations were also present in the immutable target
# application snapshot but omitted from the original cutover manifest. Apply
# them only after all 41 original cutover ledger rows exist. Each migration and
# its exact-body ledger row commit together in a short, resumable transaction so
# unrelated table locks are never held across the whole recovery phase.
RECOVERY_MIGRATIONS=(
  20260716112000_exchange_connections_server_only.sql
  20260716112200_atomic_impression_recording.sql
  20260716083256_repair_legacy_exchange_logo_paths.sql
)
readonly -a RECOVERY_MIGRATIONS

# Never replay these. Each one names, in superseder_version, the ledger version
# whose presence makes it unnecessary:
# - 20260716104500: the separately applied 20260717230000 migration replaces its
#   policies with current-owner/current-resource audience checks and atomic
#   service-only writes.
# - 20260808001418: production already applied this body under ledger version
#   20260808071456 (docs/LAUNCH_REHEARSAL_2026-11-11.md).
# - The rest fail on production state and were replaced by 20261111* forward
#   migrations that run in the original's ordered slot (PR #400/#401; the
#   whole-database rehearsal passed 113/113 with these replacements).
# - 20260715231500 and 20260803090000 likewise fail on production state; their
#   replacements are ADR-023 single-file migrations (see above), not ordered.
# - 20261111134416 (the first replacement for 20260728124000) never finished on
#   production: one join over arena.leaderboard_entries looped ~1.4M times and
#   hit the file's own 2-minute statement_timeout. 20261115013558 is the same
#   body with that join order pinned and takes the slot.
# - 20261113150757 evaluates a correlated probe of arena.leaderboard_entries
#   for all 180,875 in-scope trader_stats rows (~6 min on production against
#   its own 5-minute statement_timeout). 20261115142045 is the same body with
#   the probe scoped to the 8,883 rows that can use it and takes the slot.
# - 20261217211808 pins the 20260804042000 records-page body (md5 331976fb...),
#   which production does not run (read-only check 2026-12-17: md5 092394a5...,
#   the 20261111134937 body). 20261217222839 is the same positions guard on the
#   production body and takes the slot. 211808 must never be applied: its
#   preflight refuses both the production body and the 222839 body.
# - 20261219204830 selects its traders with IN (subquery); production planned
#   the position_history delete as a sequential scan of all 13 partitions and
#   the file hit its own 60 s statement_timeout on 2026-12-28 (rolled back,
#   never recorded). 20261227202100 did the same deletes one trader at a
#   time for all 7,411 traders of the three sources (#1691): about 30,000
#   statement executions, still running after 36 s when the client connection
#   dropped on 2026-12-28 (rolled back, never recorded). 20261227222106 finds
#   the roughly 185 traders that have rows with one correlated query per
#   table, deletes for those only, and takes the slot (#1704).
# - 20261113104533, 20261113151848 and 20261113151849 were applied to production
#   on 2026-11-13 through the ADR-023 MCP single-file channel, which records the
#   apply time as the ledger version (233535 / 233625 / 233643). Replaying
#   151848 would also fail there: it drops the trigger it created on
#   auth.users, and postgres holds TRIGGER on that table but does not own it.
SUPERSEDED_MIGRATIONS=(
  20260715231500_fix_gmx_source_contract.sql
  20260716104500_collection_read_write_boundaries.sql
  20260725017250_normalize_leaderboard_rank_max_drawdown.sql
  20260728122000_bitget_bots_canonical_timeframe.sql
  20260728124000_quarantine_bitget_bot_cumulative_rank_authority.sql
  20260729061000_tier_a_execution_claim_enforcement.sql
  20260729230000_token_ranking_generation_barrier.sql
  20260803090000_record_provenance_clocks.sql
  20260804043000_retire_legacy_token_rankings.sql
  20260804044000_freeze_legacy_position_history_relations.sql
  20260804045000_quarantine_bingx_rank_authority.sql
  20260808001418_atomic_group_channel_settings_update.sql
  20260817020000_rank_history_service_only_acl.sql
  20260817030000_trader_activities_publication_fence.sql
  20260817040000_notification_ranking_change_reader_fence.sql
  20260817050000_arena_bot_legacy_publication_isolation.sql
  20260817060000_trader_series_publication_isolation.sql
  20260817061000_legacy_raw_metric_publication_isolation.sql
  20261111134416_quarantine_bitget_bot_cumulative_rank_authority_prod_reader.sql
  20261113104533_trader_follows_hard_cap_lock.sql
  20261113150757_clean_derived_formal_win_rate.sql
  20261115170535_activate_local_public_sources.sql
  20261113151848_sync_user_profile_email_from_auth.sql
  20261113151849_auth_user_has_password_rpc.sql
  20261217211808_hide_declined_positions_in_records_page.sql
  20261219204830_cleanup_wrong_account_detail_rows.sql
  20261227202100_cleanup_wrong_account_detail_rows_per_trader.sql
)
readonly -a SUPERSEDED_MIGRATIONS

superseder_version() {
  case "$1" in
    20260715231500_fix_gmx_source_contract.sql) printf '%s' 20261111194845 ;;
    20260803090000_record_provenance_clocks.sql) printf '%s' 20261111134937 ;;
    20260716104500_collection_read_write_boundaries.sql) printf '%s' 20260717230000 ;;
    20260725017250_normalize_leaderboard_rank_max_drawdown.sql) printf '%s' 20261111185914 ;;
    20260728122000_bitget_bots_canonical_timeframe.sql) printf '%s' 20261111134210 ;;
    20260728124000_quarantine_bitget_bot_cumulative_rank_authority.sql) printf '%s' 20261115013558 ;;
    20261111134416_quarantine_bitget_bot_cumulative_rank_authority_prod_reader.sql) printf '%s' 20261115013558 ;;
    20260729061000_tier_a_execution_claim_enforcement.sql) printf '%s' 20261111192134 ;;
    20260729230000_token_ranking_generation_barrier.sql) printf '%s' 20261111133259 ;;
    20260804043000_retire_legacy_token_rankings.sql) printf '%s' 20261111133300 ;;
    20260804044000_freeze_legacy_position_history_relations.sql) printf '%s' 20261111135144 ;;
    20260804045000_quarantine_bingx_rank_authority.sql) printf '%s' 20261111135302 ;;
    20260808001418_atomic_group_channel_settings_update.sql) printf '%s' 20260808071456 ;;
    20260817020000_rank_history_service_only_acl.sql) printf '%s' 20261111132444 ;;
    20260817030000_trader_activities_publication_fence.sql) printf '%s' 20261111132445 ;;
    20260817040000_notification_ranking_change_reader_fence.sql) printf '%s' 20261111132446 ;;
    20260817050000_arena_bot_legacy_publication_isolation.sql) printf '%s' 20261111132447 ;;
    20260817060000_trader_series_publication_isolation.sql) printf '%s' 20261111132448 ;;
    20260817061000_legacy_raw_metric_publication_isolation.sql) printf '%s' 20261111132450 ;;
    20261113104533_trader_follows_hard_cap_lock.sql) printf '%s' 20261113233535 ;;
    20261113150757_clean_derived_formal_win_rate.sql) printf '%s' 20261115142045 ;;
    20261115170535_activate_local_public_sources.sql) printf '%s' 20261116204359 ;;
    20261113151848_sync_user_profile_email_from_auth.sql) printf '%s' 20261113233625 ;;
    20261113151849_auth_user_has_password_rpc.sql) printf '%s' 20261113233643 ;;
    20261217211808_hide_declined_positions_in_records_page.sql) printf '%s' 20261217222839 ;;
    20261219204830_cleanup_wrong_account_detail_rows.sql) printf '%s' 20261227222106 ;;
    20261227202100_cleanup_wrong_account_detail_rows_per_trader.sql) printf '%s' 20261227222106 ;;
    *)
      echo "superseded migration has no superseder: $1" >&2
      exit 1
      ;;
  esac
}

require_environment() {
  if [[ -z "${DATABASE_URL:-}" ]]; then
    echo "DATABASE_URL is required" >&2
    exit 1
  fi
  if ! command -v node >/dev/null 2>&1; then
    echo "node is required" >&2
    exit 1
  fi
  if ! command -v psql >/dev/null 2>&1; then
    echo "psql is required" >&2
    exit 1
  fi
}

# PGDATABASE is a literal database name, not a connection-URI expansion point.
# Parse DATABASE_URL in the wrapper and pass only individual libpq environment
# variables to psql. The credential never enters psql's argv.
psql_with_database() {
  node "$ROOT/scripts/maintenance/psql-from-database-url.mjs" "$@"
}

require_session_connection() {
  node "$ROOT/scripts/maintenance/psql-from-database-url.mjs" \
    --check-session-connection
}

migration_version() {
  printf '%s' "${1%%_*}"
}

migration_name() {
  local without_extension="${1%.sql}"
  printf '%s' "${without_extension#*_}"
}

migration_body_sha256() {
  local migration="$1"
  local cached_hash="$ORDERED_PREDEPLOY_SNAPSHOT_DIR/.sha256-$migration"

  if [[ -n "$ORDERED_PREDEPLOY_SNAPSHOT_DIR" && -f "$cached_hash" ]]; then
    perl -0pe '' "$cached_hash"
    return
  fi
  shasum -a 256 "$MIGRATIONS_DIR/$migration" | awk '{print $1}'
}

validate_transactional_migration_file() {
  local migration="$1"
  local file="$MIGRATIONS_DIR/$migration"
  local begin_count
  local commit_count
  local transaction_mode_count
  local repeatable_read_count
  local read_committed_count

  [[ -f "$file" ]] || {
    echo "migration file is missing: $migration" >&2
    exit 1
  }
  begin_count="$(grep -c '^BEGIN;$' "$file" || true)"
  commit_count="$(grep -c '^COMMIT;$' "$file" || true)"
  transaction_mode_count="$(grep -c '^SET TRANSACTION ' "$file" || true)"
  repeatable_read_count="$(
    grep -c '^SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;$' "$file" || true
  )"
  read_committed_count="$(
    grep -c '^SET TRANSACTION ISOLATION LEVEL READ COMMITTED;$' "$file" || true
  )"
  transaction_mode_count="${transaction_mode_count:-0}"
  repeatable_read_count="${repeatable_read_count:-0}"
  read_committed_count="${read_committed_count:-0}"
  # Either one exact outer BEGIN/COMMIT (stripped below so the runner owns the
  # transaction) or none at all: a file with no transaction statements is
  # already a plain body the runner can wrap. A lone BEGIN or COMMIT is not.
  if ! { [[ "$begin_count" == "1" && "$commit_count" == "1" ]] ||
    [[ "$begin_count" == "0" && "$commit_count" == "0" ]]; }; then
    echo "migration must contain one exact outer BEGIN/COMMIT or none: $migration" >&2
    exit 1
  fi
  if ((
    transaction_mode_count != repeatable_read_count + read_committed_count
    || repeatable_read_count + read_committed_count > 1
  )); then
    echo "migration has an unsupported transaction mode: $migration" >&2
    exit 1
  fi
}

transaction_begin_for_migrations() {
  local migration
  local begin_statement='BEGIN;'
  local isolation_level=''

  for migration in "$@"; do
    validate_transactional_migration_file "$migration"
    if grep -q '^SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;$' \
      "$MIGRATIONS_DIR/$migration"; then
      if [[ -n "$isolation_level" && "$isolation_level" != 'REPEATABLE READ' ]]; then
        echo "migration batch mixes incompatible transaction isolation levels" >&2
        exit 1
      fi
      isolation_level='REPEATABLE READ'
    elif grep -q '^SET TRANSACTION ISOLATION LEVEL READ COMMITTED;$' \
      "$MIGRATIONS_DIR/$migration"; then
      if [[ -n "$isolation_level" && "$isolation_level" != 'READ COMMITTED' ]]; then
        echo "migration batch mixes incompatible transaction isolation levels" >&2
        exit 1
      fi
      isolation_level='READ COMMITTED'
    fi
  done

  if [[ -n "$isolation_level" ]]; then
    begin_statement="BEGIN ISOLATION LEVEL $isolation_level;"
  fi

  printf '%s' "$begin_statement"
}

validate_concurrent_migration_file() {
  local migration="$1"
  local file="$MIGRATIONS_DIR/$migration"
  local begin_count
  local commit_count
  local concurrent_count

  [[ -f "$file" ]] || {
    echo "migration file is missing: $migration" >&2
    exit 1
  }
  begin_count="$(grep -c '^BEGIN;$' "$file" || true)"
  commit_count="$(grep -c '^COMMIT;$' "$file" || true)"
  concurrent_count="$(grep -c '^CREATE INDEX CONCURRENTLY ' "$file" || true)"
  if ((begin_count != 0 || commit_count != 0 || concurrent_count < 1)); then
    echo "concurrent migration must have CREATE INDEX CONCURRENTLY and no outer transaction: $migration" >&2
    exit 1
  fi
}

emit_ledger_absence_preflight() {
  local version="$1"
  local tag="arena_ledger_preflight_${version}"
  printf '%s\n' \
    "DO \$$tag\$" \
    'BEGIN' \
    "  IF EXISTS (" \
    "    SELECT 1 FROM supabase_migrations.schema_migrations" \
    "    WHERE version = '$version'" \
    "  ) THEN" \
    "    RAISE EXCEPTION 'migration ledger version already exists: $version';" \
    "  END IF;" \
    'END' \
    "\$$tag\$;"
}

emit_ledger_exact_preflight() {
  local migration="$1"
  local phase="${2:-migration}"
  local version
  local name
  local hash
  local tag
  local file="$MIGRATIONS_DIR/$migration"

  version="$(migration_version "$migration")"
  name="$(migration_name "$migration")"
  hash="$(migration_body_sha256 "$migration")"
  tag="arena_ledger_exact_${version}"

  # Re-attest and lock an exact ledger row inside the migration transaction.
  # The host-side status check decides whether to emit a migration, but it
  # cannot protect the interval before psql begins the transaction.
  printf '%s\n' \
    "DO \$$tag\$" \
    'BEGIN' \
    '  PERFORM 1' \
    '  FROM supabase_migrations.schema_migrations AS ledger' \
    "  WHERE ledger.version = '$version'" \
    "    AND ledger.name = '$name'" \
    "    AND ledger.created_by = 'codex'" \
    "    AND ledger.idempotency_key = 'codex:$version:$hash'" \
    '    AND pg_catalog.array_length(ledger.statements, 1) = 1' \
    '    AND pg_catalog.encode(' \
    "      extensions.digest(ledger.statements[1], 'sha256')," \
    "      'hex'" \
    "    ) = '$hash'" \
    '  FOR SHARE;' \
    '  IF NOT FOUND THEN' \
    "    RAISE EXCEPTION '$phase requires exact ledger: $migration';" \
    '  END IF;' \
    'END' \
    "\$$tag\$;"
}

emit_ledger_insert() {
  local migration="$1"
  local version
  local name
  local hash
  local tag
  local file="$MIGRATIONS_DIR/$migration"

  version="$(migration_version "$migration")"
  name="$(migration_name "$migration")"
  hash="$(migration_body_sha256 "$migration")"
  tag="arena_ledger_body_${version}"

  if grep -F -q "\$$tag\$" "$file"; then
    echo "ledger dollar-quote tag collides with migration: $migration" >&2
    exit 1
  fi

  printf '%s' \
    "INSERT INTO supabase_migrations.schema_migrations" \
    " (version, statements, name, created_by, idempotency_key)" \
    " VALUES ('$version', ARRAY[\$$tag\$"
  perl -0pe '' "$file"
  printf '%s\n' \
    "\$$tag\$]::text[], '$name', 'codex'," \
    " 'codex:$version:$hash');"
}

emit_migration() {
  local migration="$1"
  local version
  local file="$MIGRATIONS_DIR/$migration"
  validate_transactional_migration_file "$migration"
  version="$(migration_version "$migration")"

  printf '\\echo APPLY %s\n' "$migration"
  emit_ledger_absence_preflight "$version"
  # The exact outer COMMIT may be followed by rollback documentation. Strip
  # the validated transaction statements wherever their exact lines occur;
  # otherwise a dry run could change isolation too late or commit before the
  # runner emits its terminal ROLLBACK.
  perl -0pe \
    's/(^|\n)BEGIN;\n/$1/; s/(^|\n)SET TRANSACTION ISOLATION LEVEL (?:REPEATABLE READ|READ COMMITTED);\n/$1/; s/(^|\n)COMMIT;(?:\n|\z)/$1/' \
    "$file"
  printf '%s\n' \
    'SET LOCAL search_path TO DEFAULT;' \
    'SET LOCAL lock_timeout TO DEFAULT;' \
    'SET LOCAL statement_timeout TO DEFAULT;'
  emit_ledger_insert "$migration"
}

emit_pending_migration() {
  local migration="$1"
  local state

  validate_transactional_migration_file "$migration"
  state="$(ledger_state "$migration")"
  if [[ "$state" == "exact" ]]; then
    printf '\\echo SKIP exact ledger: %s\n' "$migration"
    emit_ledger_exact_preflight "$migration"
    return
  fi
  if [[ "$state" != "missing" ]]; then
    echo "refusing drifted ledger: $migration" >&2
    exit 1
  fi
  emit_migration "$migration"
}

require_exact_migrations() {
  local phase="$1"
  shift
  local migration
  local state

  for migration in "$@"; do
    validate_transactional_migration_file "$migration"
    state="$(ledger_state "$migration")"
    if [[ "$state" != "exact" ]]; then
      echo "$phase requires exact ledger: $migration ($state)" >&2
      exit 1
    fi
  done
}

require_predeploy_target() {
  local target="$1"
  local migration

  for migration in "${PREDEPLOY_MIGRATIONS[@]}"; do
    if [[ "$migration" == "$target" ]]; then
      return
    fi
  done
  echo "predeploy target is not in the ordered candidate manifest: $target" >&2
  exit 2
}

require_tracked_migration() {
  local migration="$1"
  local relative_path="supabase/migrations/$migration"

  if ! git -C "$ROOT" ls-files --error-unmatch -- "$relative_path" >/dev/null 2>&1; then
    echo "predeploy target must be tracked by git: $relative_path" >&2
    exit 1
  fi
}

require_production_project_ref() {
  EXPECTED_PROJECT_REF="$PRODUCTION_PROJECT_REF" node <<'NODE'
const expected = process.env.EXPECTED_PROJECT_REF
let parsed
try {
  parsed = new URL(process.env.DATABASE_URL)
} catch {
  process.stderr.write('single predeploy requires a valid production DATABASE_URL\n')
  process.exit(1)
}
const host = parsed.hostname.toLowerCase()
let username
let database
try {
  username = decodeURIComponent(parsed.username)
  database = decodeURIComponent(parsed.pathname)
} catch {
  process.stderr.write('single predeploy requires a valid production DATABASE_URL\n')
  process.exit(1)
}
const isPostgresProtocol = parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:'
const isSessionPort = parsed.port === '5432'
const isPostgresDatabase = database === '/postgres'
const sslModes = parsed.searchParams.getAll('sslmode')
const hasVerifiedTls = sslModes.length === 1 && sslModes[0] === 'verify-full'
const hasOnlyApprovedParameters = [...parsed.searchParams.keys()].every(
  (parameter) => parameter === 'sslmode'
)
const isDirect = host === `db.${expected}.supabase.co` && username === 'postgres'
const isPooler =
  host === 'aws-0-us-west-2.pooler.supabase.com' && username === `postgres.${expected}`
if (
  !isPostgresProtocol ||
  !isSessionPort ||
  !isPostgresDatabase ||
  !hasVerifiedTls ||
  !hasOnlyApprovedParameters ||
  (!isDirect && !isPooler)
) {
  process.stderr.write('single predeploy requires the exact production session endpoint\n')
  process.exit(1)
}
NODE
}

require_release_provenance() {
  local migration="$1"
  local head_sha
  local origin_main_sha
  local dirty

  require_tracked_migration "$migration"
  # Cleanliness is an operator guard, not artifact provenance: index flags can
  # hide worktree edits. Snapshot bytes come from the verified HEAD object, so
  # hidden or concurrent worktree changes can never enter the preview.
  dirty="$(git -C "$ROOT" status --porcelain=v1 --untracked-files=all)"
  if [[ -n "$dirty" ]]; then
    echo "single predeploy requires a clean worktree" >&2
    exit 1
  fi
  head_sha="$(git -C "$ROOT" rev-parse --verify HEAD)"
  origin_main_sha="$(git -C "$ROOT" rev-parse --verify refs/remotes/origin/main)"
  if [[ "$head_sha" != "$origin_main_sha" ]]; then
    echo "single predeploy requires HEAD to equal the pushed origin/main SHA" >&2
    exit 1
  fi
  ORDERED_PREDEPLOY_RELEASE_SHA="$head_sha"
  require_live_origin_main
}

require_live_origin_main() {
  local remote_main_line
  local remote_main_sha

  if [[ ! "$ORDERED_PREDEPLOY_RELEASE_SHA" =~ ^[0-9a-f]{40,64}$ ]]; then
    echo "single predeploy has no verified release SHA" >&2
    exit 1
  fi
  if ! remote_main_line="$(
    GIT_TERMINAL_PROMPT=0 git -C "$ROOT" ls-remote --exit-code origin refs/heads/main 2>/dev/null
  )"; then
    echo "single predeploy could not verify the live origin/main SHA" >&2
    exit 1
  fi
  remote_main_sha="$(printf '%s\n' "$remote_main_line" | awk 'NR == 1 {print $1}')"
  if [[ ! "$remote_main_sha" =~ ^[0-9a-f]{40,64}$ || \
    "$ORDERED_PREDEPLOY_RELEASE_SHA" != "$remote_main_sha" ]]; then
    echo "single predeploy release no longer equals the live pushed origin/main SHA" >&2
    exit 1
  fi
}

cleanup_ordered_predeploy_snapshot() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n "$ORDERED_PREDEPLOY_SNAPSHOT_DIR" && \
    -d "$ORDERED_PREDEPLOY_SNAPSHOT_DIR" ]]; then
    chmod -R u+w "$ORDERED_PREDEPLOY_SNAPSHOT_DIR" 2>/dev/null || true
    rm -rf -- "$ORDERED_PREDEPLOY_SNAPSHOT_DIR"
  fi
  exit "$status"
}

snapshot_ordered_predeploy_manifest() {
  local target="$1"
  local migration
  local relative_path
  local snapshot
  local found=false

  if [[ ! "$ORDERED_PREDEPLOY_RELEASE_SHA" =~ ^[0-9a-f]{40,64}$ ]]; then
    echo "cannot snapshot predeploy without a verified release SHA" >&2
    exit 1
  fi
  snapshot="$(mktemp -d "${TMPDIR:-/tmp}/arena-predeploy-snapshot.XXXXXX")"
  ORDERED_PREDEPLOY_SNAPSHOT_DIR="$snapshot"
  trap cleanup_ordered_predeploy_snapshot EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM

  for migration in "${PREDEPLOY_MIGRATIONS[@]}"; do
    relative_path="supabase/migrations/$migration"
    if ! git -C "$ROOT" show \
      "$ORDERED_PREDEPLOY_RELEASE_SHA:$relative_path" >"$snapshot/$migration"; then
      echo "verified release is missing migration object: $relative_path" >&2
      exit 1
    fi
    shasum -a 256 "$snapshot/$migration" | awk '{print $1}' \
      >"$snapshot/.sha256-$migration"
    chmod 0400 "$snapshot/$migration" "$snapshot/.sha256-$migration"
    if [[ "$migration" == "$target" ]]; then
      found=true
      break
    fi
  done
  if [[ "$found" != "true" ]]; then
    echo "predeploy target was not captured in the verified release snapshot: $target" >&2
    exit 1
  fi
  chmod 0500 "$snapshot"
  MIGRATIONS_DIR="$snapshot"
}

prepare_ordered_predeploy_artifacts() {
  local target="$1"

  require_predeploy_target "$target"
  require_release_provenance "$target"
  snapshot_ordered_predeploy_manifest "$target"
}

ORDERED_PREDEPLOY_PREREQUISITES=()

prepare_ordered_predeploy_preview_target() {
  local target="$1"
  local migration

  require_predeploy_target "$target"
  ORDERED_PREDEPLOY_PREREQUISITES=()
  for migration in "${PREDEPLOY_MIGRATIONS[@]}"; do
    validate_transactional_migration_file "$migration"
    if [[ "$migration" == "$target" ]]; then
      return
    fi
    ORDERED_PREDEPLOY_PREREQUISITES+=("$migration")
  done

  echo "predeploy preview target is not in the ordered manifest: $target" >&2
  exit 1
}

# Database-aware target selection is exercised only by the disposable PG17
# harness. No production CLI command wires this helper to a SQL write path.
prepare_ordered_predeploy_target() {
  local target="$1"
  local migration
  local state

  require_predeploy_target "$target"
  ORDERED_PREDEPLOY_PREREQUISITES=()
  for migration in "${PREDEPLOY_MIGRATIONS[@]}"; do
    validate_transactional_migration_file "$migration"
    state="$(ledger_state "$migration")"
    case "$state" in
      exact)
        ORDERED_PREDEPLOY_PREREQUISITES+=("$migration")
        ;;
      missing)
        if [[ "$migration" != "$target" ]]; then
          echo \
            "predeploy target must be the first missing migration: requested $target, first missing $migration" \
            >&2
          exit 1
        fi
        return
        ;;
      *)
        echo "refusing drifted predeploy ledger before target: $migration ($state)" >&2
        exit 1
        ;;
    esac
  done

  echo "predeploy manifest has no missing migration; requested target is not pending: $target" >&2
  exit 1
}

require_tip_checkout_cutover_attestation() {
  if [[ "${ARENA_TIP_CHECKOUT_CUTOVER_CONFIRM:-}" != \
    "$TIP_CHECKOUT_CUTOVER_ATTESTATION" ]]; then
    echo \
      "Tip checkout lifecycle apply is blocked: freeze the old Tip checkout route, verify pending Tips are zero, then set ARENA_TIP_CHECKOUT_CUTOVER_CONFIRM=$TIP_CHECKOUT_CUTOVER_ATTESTATION" \
      >&2
    exit 1
  fi
}

require_tip_checkout_cutover_for_target() {
  local migration="$1"
  local version
  local protected_version
  version="$(migration_version "$migration")"
  for protected_version in "${TIP_CHECKOUT_CUTOVER_VERSIONS[@]}"; do
    if [[ "$version" == "$protected_version" ]]; then
      require_tip_checkout_cutover_attestation
      return
    fi
  done
}

emit_concurrent_migration() {
  local migration="$1"
  local version
  local file="$MIGRATIONS_DIR/$migration"
  local lock_key

  validate_concurrent_migration_file "$migration"
  version="$(migration_version "$migration")"
  lock_key="arena:concurrent-recovery:$version"

  printf '\\echo APPLY %s\n' "$migration"
  printf '%s\n' \
    "SELECT pg_catalog.pg_advisory_lock(" \
    "  pg_catalog.hashtextextended('$lock_key', 0)" \
    ');'
  emit_ledger_absence_preflight "$version"
  perl -0pe '' "$file"
  emit_ledger_insert "$migration"
  printf '%s\n' \
    "SELECT pg_catalog.pg_advisory_unlock(" \
    "  pg_catalog.hashtextextended('$lock_key', 0)" \
    ');'
}

ledger_state() {
  local migration="$1"
  local version
  local name
  local hash

  version="$(migration_version "$migration")"
  name="$(migration_name "$migration")"
  hash="$(migration_body_sha256 "$migration")"

  psql_with_database -X -q -v ON_ERROR_STOP=1 -Atc \
    "SELECT CASE
       WHEN ledger.version IS NULL THEN 'missing'
       WHEN ledger.name = '$name'
        AND ledger.created_by = 'codex'
        AND ledger.idempotency_key = 'codex:$version:$hash'
        AND pg_catalog.array_length(ledger.statements, 1) = 1
        AND pg_catalog.encode(
          extensions.digest(ledger.statements[1], 'sha256'),
          'hex'
        ) = '$hash'
       THEN 'exact'
       ELSE 'drift'
     END
     FROM (SELECT 1) AS seed
     LEFT JOIN supabase_migrations.schema_migrations AS ledger
       ON ledger.version = '$version';"
}

emit_predeploy_ledger_requirement() {
  local migration
  for migration in "${PREDEPLOY_MIGRATIONS[@]}"; do
    emit_ledger_exact_preflight "$migration" 'postdeploy'
  done
}

emit_cutover_ledger_requirement() {
  local migration
  for migration in "${RECOVERY_PREREQUISITE_MIGRATIONS[@]}"; do
    emit_ledger_exact_preflight "$migration" 'recovery'
  done
}

emit_transaction() {
  local terminal="$1"
  shift
  local migration
  local begin_statement

  begin_statement="$(transaction_begin_for_migrations "$@")"
  printf '%s\n' \
    "$begin_statement" \
    "SET LOCAL client_min_messages = 'warning';"
  for migration in "$@"; do
    emit_pending_migration "$migration"
  done
  printf '%s\n' "$terminal;"
}

emit_ordered_predeploy_transaction() {
  local terminal="$1"
  local target="$2"
  local migration
  local begin_statement
  local lock_key='arena:production-schema-migration'

  begin_statement="$(transaction_begin_for_migrations "$target")"
  # Take the session lock before BEGIN. A repeatable-read target must not
  # establish its snapshot and then wait behind another ordered apply.
  printf '%s\n' \
    "SET lock_timeout = '10s';" \
    "SET statement_timeout = '15min';" \
    "SELECT pg_catalog.pg_advisory_lock(" \
    "  pg_catalog.hashtextextended('$lock_key', 0)" \
    ');' \
    "$begin_statement" \
    "SET LOCAL lock_timeout = '10s';" \
    "SET LOCAL statement_timeout = '15min';" \
    "SET LOCAL idle_in_transaction_session_timeout = '60s';" \
    'LOCK TABLE supabase_migrations.schema_migrations' \
    '  IN SHARE ROW EXCLUSIVE MODE;' \
    "SET LOCAL client_min_messages = 'warning';"
  for migration in "${ORDERED_PREDEPLOY_PREREQUISITES[@]}"; do
    emit_ledger_exact_preflight "$migration" 'ordered predeploy'
  done
  emit_migration "$target"
  printf '%s\n' \
    "$terminal;" \
    'DO $arena_ordered_predeploy_unlock$' \
    'BEGIN' \
    '  IF NOT pg_catalog.pg_advisory_unlock(' \
    "    pg_catalog.hashtextextended('$lock_key', 0)" \
    '  ) THEN' \
    "    RAISE EXCEPTION 'ordered predeploy advisory unlock failed';" \
    '  END IF;' \
    'END' \
    '$arena_ordered_predeploy_unlock$;'
}

emit_all_dry_run() {
  local migration
  local begin_statement

  begin_statement="$(
    transaction_begin_for_migrations \
      "${PREDEPLOY_MIGRATIONS[@]}" \
      "${POSTDEPLOY_MIGRATIONS[@]}" \
      "${RECOVERY_MIGRATIONS[@]}"
  )"
  printf '%s\n' \
    "$begin_statement" \
    "SET LOCAL client_min_messages = 'warning';"
  for migration in "${PREDEPLOY_MIGRATIONS[@]}"; do
    emit_pending_migration "$migration"
  done
  emit_predeploy_ledger_requirement
  for migration in "${POSTDEPLOY_MIGRATIONS[@]}"; do
    emit_pending_migration "$migration"
  done
  emit_cutover_ledger_requirement
  for migration in "${RECOVERY_MIGRATIONS[@]}"; do
    emit_pending_migration "$migration"
  done
  printf '%s\n' 'ROLLBACK;'
}

status() {
  local migration
  local phase
  {
    printf '%s\n' \
      'WITH target(version, phase, ordinal, expected_name, expected_hash, superseder) AS (VALUES'
    local ordinal=0
    local separator=''
    for phase in predeploy single-file postdeploy concurrent-recovery recovery quarantined superseded; do
      local -a phase_migrations
      if [[ "$phase" == "predeploy" ]]; then
        phase_migrations=("${PREDEPLOY_MIGRATIONS[@]}")
      elif [[ "$phase" == "single-file" ]]; then
        phase_migrations=("${ADR023_SINGLE_FILE_MIGRATIONS[@]}")
      elif [[ "$phase" == "postdeploy" ]]; then
        phase_migrations=("${POSTDEPLOY_MIGRATIONS[@]}")
      elif [[ "$phase" == "concurrent-recovery" ]]; then
        phase_migrations=("${CONCURRENT_RECOVERY_MIGRATIONS[@]}")
      elif [[ "$phase" == "recovery" ]]; then
        phase_migrations=("${RECOVERY_MIGRATIONS[@]}")
      elif [[ "$phase" == "quarantined" ]]; then
        phase_migrations=("${QUARANTINED_PREDEPLOY_MIGRATIONS[@]}")
      else
        phase_migrations=("${SUPERSEDED_MIGRATIONS[@]}")
      fi
      for migration in "${phase_migrations[@]}"; do
        ordinal=$((ordinal + 1))
        local version
        local name
        local hash
        local superseder='NULL'
        version="$(migration_version "$migration")"
        name="$(migration_name "$migration")"
        hash="$(migration_body_sha256 "$migration")"
        if [[ "$phase" == "superseded" ]]; then
          superseder="$(superseder_version "$migration")"
          superseder="'$superseder'"
        fi
        printf "%s  ('%s', '%s', %d, '%s', '%s', %s)" \
          "$separator" "$version" "$phase" "$ordinal" "$name" "$hash" "$superseder"
        separator=$',\n'
      done
    done
    printf '%s\n' \
      ')' \
      "SELECT target.phase || '|' || target.version || '|' ||" \
      "  CASE" \
      "    WHEN target.phase = 'superseded' AND EXISTS (" \
      "      SELECT 1 FROM supabase_migrations.schema_migrations AS replacement" \
      "      WHERE replacement.version = target.superseder" \
      "    ) THEN 'superseded-by-' || target.superseder" \
      "    WHEN target.phase = 'superseded' THEN 'missing-superseder'" \
      "    WHEN target.phase = 'quarantined' AND NOT EXISTS (" \
      "      SELECT 1 FROM supabase_migrations.schema_migrations AS candidate" \
      "      WHERE candidate.name = target.expected_name" \
      "         OR candidate.version = target.version" \
      "    ) THEN 'quarantined-unapplied'" \
      "    WHEN target.phase = 'quarantined' AND (" \
      "      SELECT pg_catalog.count(*)" \
      "      FROM supabase_migrations.schema_migrations AS candidate" \
      "      WHERE candidate.name = target.expected_name" \
      "         OR candidate.version = target.version" \
      "    ) = 1 AND EXISTS (" \
      "      SELECT 1 FROM supabase_migrations.schema_migrations AS candidate" \
      "      WHERE candidate.name = target.expected_name" \
      "        AND pg_catalog.array_length(candidate.statements, 1) = 1" \
      "        AND pg_catalog.encode(" \
      "          extensions.digest(candidate.statements[1], 'sha256')," \
      "          'hex'" \
      "        ) = target.expected_hash" \
      "    ) THEN 'quarantined-exact-forward-repair-required'" \
      "    WHEN target.phase = 'quarantined' THEN 'quarantined-drift'" \
      "    WHEN ledger.version IS NULL THEN 'missing'" \
      "    WHEN ledger.name = target.expected_name" \
      "      AND ledger.created_by = 'codex'" \
      "      AND ledger.idempotency_key =" \
      "        'codex:' || target.version || ':' || target.expected_hash" \
      "      AND pg_catalog.array_length(ledger.statements, 1) = 1" \
      "      AND pg_catalog.encode(" \
      "        extensions.digest(ledger.statements[1], 'sha256')," \
      "        'hex'" \
      "      ) = target.expected_hash" \
      "    THEN 'exact'" \
      "    ELSE 'drift'" \
      "  END" \
      'FROM target' \
      'LEFT JOIN supabase_migrations.schema_migrations AS ledger USING (version)' \
      'ORDER BY target.ordinal;'
  } | psql_with_database -X -q -v ON_ERROR_STOP=1 -At
}

run_sql_stream() {
  psql_with_database -X -q -v ON_ERROR_STOP=1
}

require_single_file_target() {
  local target="$1"
  local migration
  for migration in "${SINGLE_FILE_CHANNEL_MIGRATIONS[@]}" "${POSTDEPLOY_MIGRATIONS[@]}"; do
    if [[ "$migration" == "$target" ]]; then
      return
    fi
  done
  echo "apply-single-file target is not a single-file or postdeploy migration: $target" >&2
  exit 2
}

# Bytes come from the verified release object, never the mutable worktree.
snapshot_single_file() {
  local target="$1"
  local snapshot
  local relative_path="supabase/migrations/$target"

  snapshot="$(mktemp -d "${TMPDIR:-/tmp}/arena-single-file-snapshot.XXXXXX")"
  ORDERED_PREDEPLOY_SNAPSHOT_DIR="$snapshot"
  trap cleanup_ordered_predeploy_snapshot EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  if ! git -C "$ROOT" show "$ORDERED_PREDEPLOY_RELEASE_SHA:$relative_path" >"$snapshot/$target"; then
    echo "verified release is missing migration object: $relative_path" >&2
    exit 1
  fi
  shasum -a 256 "$snapshot/$target" | awk '{print $1}' >"$snapshot/.sha256-$target"
  chmod 0400 "$snapshot/$target" "$snapshot/.sha256-$target"
  chmod 0500 "$snapshot"
  MIGRATIONS_DIR="$snapshot"
}

# The single-file channel entry that must already be in the ledger before
# $1 may run: its predecessor in SINGLE_FILE_CHANNEL_MIGRATIONS. The two
# ADR-023 heads start their own chains and postdeploy targets are ordered by
# their own phase, so both print nothing.
single_file_predecessor() {
  local target="$1"
  local previous=''
  local migration
  for migration in "${ADR023_SINGLE_FILE_MIGRATIONS[@]}"; do
    if [[ "$migration" == "$target" ]]; then
      return 0
    fi
  done
  for migration in "${SINGLE_FILE_CHANNEL_MIGRATIONS[@]}"; do
    if [[ "$migration" == "$target" ]]; then
      printf '%s' "$previous"
      return 0
    fi
    previous="$migration"
  done
}

# Refuses, inside the transaction and under the ledger lock, unless the
# predecessor is recorded (by version, or by name for an MCP-applied file
# whose ledger version is its apply time).
emit_single_file_predecessor_preflight() {
  local migration="$1"
  local predecessor
  local version
  local name
  predecessor="$(single_file_predecessor "$migration")"
  if [[ -z "$predecessor" ]]; then
    return 0
  fi
  version="$(migration_version "$predecessor")"
  name="$(migration_name "$predecessor")"
  printf '%s\n' \
    'DO $arena_single_file_predecessor$' \
    'BEGIN' \
    '  IF NOT EXISTS (' \
    '    SELECT 1 FROM supabase_migrations.schema_migrations' \
    "    WHERE version = '$version' OR name = '$name'" \
    '  ) THEN' \
    "    RAISE EXCEPTION 'single-file predecessor is not in the ledger: $predecessor';" \
    '  END IF;' \
    'END' \
    '$arena_single_file_predecessor$;'
}

# One file, one transaction, under the same session advisory lock and ledger
# lock as the ordered channel: refuses a version already in the ledger or a
# channel entry whose predecessor is not, runs the body, records the exact
# body and hash.
emit_single_file_transaction() {
  local migration="$1"
  local begin_statement
  local lock_key='arena:production-schema-migration'

  begin_statement="$(transaction_begin_for_migrations "$migration")"
  printf '%s\n' \
    "SET lock_timeout = '10s';" \
    "SET statement_timeout = '15min';" \
    "SELECT pg_catalog.pg_advisory_lock(" \
    "  pg_catalog.hashtextextended('$lock_key', 0)" \
    ');' \
    "$begin_statement" \
    "SET LOCAL lock_timeout = '10s';" \
    "SET LOCAL statement_timeout = '15min';" \
    "SET LOCAL idle_in_transaction_session_timeout = '60s';" \
    'LOCK TABLE supabase_migrations.schema_migrations' \
    '  IN SHARE ROW EXCLUSIVE MODE;' \
    "SET LOCAL client_min_messages = 'warning';"
  emit_single_file_predecessor_preflight "$migration"
  emit_migration "$migration"
  printf '%s\n' \
    'COMMIT;' \
    'DO $arena_single_file_unlock$' \
    'BEGIN' \
    '  IF NOT pg_catalog.pg_advisory_unlock(' \
    "    pg_catalog.hashtextextended('$lock_key', 0)" \
    '  ) THEN' \
    "    RAISE EXCEPTION 'single-file advisory unlock failed';" \
    '  END IF;' \
    'END' \
    '$arena_single_file_unlock$;'
}

main() {
  local command="${1:-status}"

  # ADR-023 approves only the Supabase MCP production channel. Reject every
  # psql-backed schema write before environment parsing, ledger access or a
  # psql connection; no public environment literal can activate these paths.
  case "$command" in
    apply-concurrent-recovery | apply-predeploy | apply-postdeploy | apply-recovery)
      echo "$command is disabled by ADR-023 pending shared production-channel serialization" >&2
      exit 2
      ;;
    apply-predeploy-one | apply-single-file)
      # Fail closed before environment parsing, git or psql unless the owner
      # opened the window (ADR-023 amendment 2026-11-14).
      require_launch_window "$command"
      ;;
    dry-run-all | dry-run-recovery)
      echo "$command is disabled because rollback is not a side-effect-free dry run" >&2
      exit 2
      ;;
  esac

  case "$command" in
    status)
      require_environment
      status
      ;;
    dry-run-predeploy-one | render-predeploy-one)
      if [[ "$#" != "2" ]]; then
        echo "usage: $0 $command <manifest-migration.sql>" >&2
        exit 2
      fi
      local migration="$2"
      prepare_ordered_predeploy_artifacts "$migration"
      prepare_ordered_predeploy_preview_target "$migration"
      # The manifest can take time to render. Refuse a preview labeled with a
      # release that ceased to be current during preparation.
      require_live_origin_main
      printf '\\echo VERIFIED_RELEASE %s\n' "$ORDERED_PREDEPLOY_RELEASE_SHA"
      emit_ordered_predeploy_transaction 'ROLLBACK' "$migration"
      ;;
    apply-predeploy-one)
      if [[ "$#" != "2" ]]; then
        echo "usage: $0 $command <manifest-migration.sql>" >&2
        exit 2
      fi
      local migration="$2"
      require_environment
      require_production_project_ref
      require_session_connection
      prepare_ordered_predeploy_artifacts "$migration"
      # Database-aware: the target must be the first missing manifest entry and
      # every earlier entry must be exact in the ledger.
      prepare_ordered_predeploy_target "$migration"
      require_tip_checkout_cutover_for_target "$migration"
      require_live_origin_main
      printf 'APPLY %s at release %s\n' "$migration" "$ORDERED_PREDEPLOY_RELEASE_SHA" >&2
      emit_ordered_predeploy_transaction 'COMMIT' "$migration" | run_sql_stream
      ;;
    apply-single-file)
      if [[ "$#" != "2" ]]; then
        echo "usage: $0 $command <single-file-or-postdeploy-migration.sql>" >&2
        exit 2
      fi
      local migration="$2"
      require_single_file_target "$migration"
      require_environment
      require_production_project_ref
      require_session_connection
      require_release_provenance "$migration"
      snapshot_single_file "$migration"
      validate_transactional_migration_file "$migration"
      require_live_origin_main
      printf 'APPLY %s at release %s\n' "$migration" "$ORDERED_PREDEPLOY_RELEASE_SHA" >&2
      emit_single_file_transaction "$migration" | run_sql_stream
      ;;
    *)
      echo "usage: $0 {status|render-predeploy-one|apply-predeploy-one|apply-single-file|dry-run-predeploy-one|dry-run-all|dry-run-recovery|apply-concurrent-recovery|apply-predeploy|apply-predeploy-one|apply-postdeploy|apply-recovery}" >&2
      exit 2
      ;;
  esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
