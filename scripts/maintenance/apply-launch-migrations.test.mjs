import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const source = readFileSync(resolve(ROOT, 'scripts/maintenance/apply-launch-migrations.sh'), 'utf8')

function migrationArray(name) {
  const marker = new RegExp(`^${name}=\\(\\n`, 'm')
  const match = marker.exec(source)
  assert.ok(match, `${name} is missing`)
  const bodyStart = match.index + match[0].length
  const end = source.indexOf('\n)', bodyStart)
  assert.notEqual(end, -1, `${name} is not terminated`)
  const body = source.slice(bodyStart, end)
  return [...body.matchAll(/^\s+(202\d{11}_[a-z0-9_]+\.sql)$/gm)].map((match) => match[1])
}

function writeFakeCleanReleaseGit(directory) {
  const fakeGit = resolve(directory, 'git')
  writeFileSync(
    fakeGit,
    [
      '#!/usr/bin/env bash',
      'set -eu',
      'args=" $* "',
      'if [[ -n "${FAKE_GIT_CALLS:-}" ]]; then',
      '  printf "%s\\n" "$*" >> "$FAKE_GIT_CALLS"',
      'fi',
      'if [[ "$args" == *" ls-files --error-unmatch -- "* ]]; then',
      '  [[ "${FAKE_GIT_TRACKED:-true}" == "true" ]] || exit 1',
      '  printf "%s\\n" "${*: -1}"',
      'elif [[ "$args" == *" status --porcelain=v1 --untracked-files=all "* ]]; then',
      '  printf "%s" "${FAKE_GIT_DIRTY:-}"',
      'elif [[ "$args" == *" ls-remote --exit-code origin refs/heads/main "* ]]; then',
      '  [[ "${FAKE_GIT_REMOTE_AVAILABLE:-true}" == "true" ]] || exit 2',
      '  printf "%s\\trefs/heads/main\\n" "$FAKE_GIT_LIVE_MAIN"',
      'elif [[ "$args" == *" rev-parse --verify refs/remotes/origin/main "* ]]; then',
      '  printf "%s\\n" "$FAKE_GIT_ORIGIN_MAIN"',
      'elif [[ "$args" == *" rev-parse --verify HEAD "* ]]; then',
      '  printf "%s\\n" "$FAKE_GIT_HEAD"',
      'elif [[ "$args" == *" show "* ]]; then',
      '  object="${*: -1}"',
      '  relative_path="${object#*:}"',
      '  if [[ "$relative_path" == "${FAKE_GIT_TARGET_PATH:-}" && -n "${FAKE_GIT_TARGET_BODY+x}" ]]; then',
      '    printf "%s" "$FAKE_GIT_TARGET_BODY"',
      '  else',
      '    perl -0pe \'\' "$FAKE_GIT_ROOT/$relative_path"',
      '  fi',
      'else',
      '  printf "unexpected fake git invocation: %s\\n" "$*" >&2',
      '  exit 99',
      'fi',
      '',
    ].join('\n')
  )
  chmodSync(fakeGit, 0o755)
}

function cleanReleaseEnvironment(directory, overrides = {}) {
  const releaseSha = '1111111111111111111111111111111111111111'
  return {
    PATH: `${directory}:${process.env.PATH}`,
    FAKE_GIT_ROOT: ROOT,
    FAKE_GIT_HEAD: releaseSha,
    FAKE_GIT_ORIGIN_MAIN: releaseSha,
    FAKE_GIT_LIVE_MAIN: releaseSha,
    FAKE_GIT_TRACKED: 'true',
    FAKE_GIT_DIRTY: '',
    ...overrides,
  }
}

function migrationBodySha(migration) {
  return createHash('sha256')
    .update(readFileSync(resolve(ROOT, 'supabase/migrations', migration)))
    .digest('hex')
}

test('runner uses baseline grep instead of optional ripgrep', () => {
  assert.doesNotMatch(source, /\brg\s/)
  assert.match(source, /grep -c '\^BEGIN;\$'/)
})

test('concurrent migration validation treats grep counts numerically', () => {
  const directory = mkdtempSync(resolve(tmpdir(), 'arena-concurrent-migration-'))
  const script = resolve(ROOT, 'scripts/maintenance/apply-launch-migrations.sh')
  const validate = (migration) =>
    spawnSync(
      'bash',
      [
        '-c',
        'source "$1"; MIGRATIONS_DIR="$2"; validate_concurrent_migration_file "$3"',
        'bash',
        script,
        directory,
        migration,
      ],
      { cwd: ROOT, encoding: 'utf8' }
    )

  try {
    writeFileSync(
      resolve(directory, 'valid.sql'),
      'CREATE INDEX CONCURRENTLY idx_valid ON arena.valid_table (id);\n'
    )
    writeFileSync(
      resolve(directory, 'transactional.sql'),
      'BEGIN;\nCREATE INDEX CONCURRENTLY idx_bad ON arena.valid_table (id);\nCOMMIT;\n'
    )
    writeFileSync(resolve(directory, 'missing.sql'), 'SELECT 1;\n')

    const valid = validate('valid.sql')
    assert.equal(valid.status, 0, valid.stderr)
    for (const migration of ['transactional.sql', 'missing.sql']) {
      const rejected = validate(migration)
      assert.equal(rejected.status, 1)
      assert.match(rejected.stderr, /concurrent migration must have CREATE INDEX CONCURRENTLY/)
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('predeploy, postdeploy and recovery phases are exact, unique and ordered', () => {
  const predeploy = migrationArray('PREDEPLOY_MIGRATIONS')
  const postdeploy = migrationArray('POSTDEPLOY_MIGRATIONS')
  const recoveryPrerequisites = migrationArray('RECOVERY_PREREQUISITE_MIGRATIONS')
  const concurrentRecovery = migrationArray('CONCURRENT_RECOVERY_MIGRATIONS')
  const recovery = migrationArray('RECOVERY_MIGRATIONS')
  const quarantined = migrationArray('QUARANTINED_PREDEPLOY_MIGRATIONS')
  const superseded = migrationArray('SUPERSEDED_MIGRATIONS')
  const singleFile = migrationArray('ADR023_SINGLE_FILE_MIGRATIONS')
  const all = [
    ...predeploy,
    ...singleFile,
    ...postdeploy,
    ...concurrentRecovery,
    ...recovery,
    ...quarantined,
    ...superseded,
  ]

  // +3 found by the 2026-11-14 rehearsal, -3 already applied via MCP, +1 20261114193017, +1 20261114211033, +1 20261115141050, +1 20261116203816, +1 20261116205144, +1 20261116215328
  assert.equal(predeploy.length, 161)
  // Season publication follow-ups stay last; 011058 must follow the Bitget-bot
  // freshness-authority rewrite slot (20261115013558, the replacement for 20260728124000).
  assert.deepEqual(predeploy.slice(-15), [
    '20261113010326_release_leaderboard_rank_generation_lease_after_seal.sql',
    '20261113011058_leaderboard_publication_source_isolation.sql',
    '20261113012028_public_snapshot_readers_sealed_freshness.sql',
    '20261113105605_retention_preserves_metric_trust_evidence.sql',
    '20261113110021_leaderboard_snapshot_retention.sql',
    '20261113110430_rank_publication_source_evidence_binding.sql',
    '20261114101605_first_screen_core_modules_sealed_only.sql',
    '20261114103025_hero_stats_sealed_public_cohort.sql',
    '20261114193017_rank_publication_requires_attempt_bound_evidence.sql',
    '20261114211033_public_source_board_metric_contracts.sql',
    '20261115141050_leaderboard_exhaustion_completeness_evidence.sql',
    '20261116203816_metric_source_contract_retirement.sql',
    '20261116205144_trader_stats_score_input_evidence_pointer.sql',
    '20261116215328_profile_acquisition_evidence_ledger.sql',
    '20261117130152_metric_trust_readiness_encoder_pnl_domain_pin.sql',
  ])
  assert.ok(
    predeploy.indexOf('20261113011058_leaderboard_publication_source_isolation.sql') >
      predeploy.indexOf(
        '20261115013558_quarantine_bitget_bot_cumulative_rank_authority_join_order.sql'
      )
  )
  // The list is not in timestamp order. 20261204221302 (roi_basis) accepts only
  // the 40-column view that rank_board and pnl_currency leave behind, so it
  // must come after both.
  for (const prerequisite of [
    '20261130114329_usdx_rank_board_columns.sql',
    '20261130224628_leaderboard_ranks_pnl_currency.sql',
  ]) {
    assert.ok(
      postdeploy.indexOf('20261204221302_leaderboard_ranks_roi_basis.sql') >
        postdeploy.indexOf(prerequisite),
      `roi_basis must follow ${prerequisite}`
    )
  }
  // 20261215015225 (data_as_of) accepts only the 41-column view roi_basis leaves.
  assert.ok(
    postdeploy.indexOf('20261215015225_public_ranked_leaderboard_data_as_of.sql') >
      postdeploy.indexOf('20261204221302_leaderboard_ranks_roi_basis.sql'),
    'data_as_of must follow roi_basis'
  )
  // 20261219210636 (style_categories) accepts only the 42-column view data_as_of leaves.
  assert.ok(
    postdeploy.indexOf('20261219210636_public_ranked_leaderboard_style_categories.sql') >
      postdeploy.indexOf('20261215015225_public_ranked_leaderboard_data_as_of.sql'),
    'style_categories must follow data_as_of'
  )
  // 040440's forward replacement freezes legacy position history only after the
  // RAW-only release is deployed and legacy callers are drained (V1 contract).
  assert.deepEqual(postdeploy, [
    '20261111135144_freeze_legacy_position_history_relations_prod_creator.sql',
    '20260716192000_social_edge_write_contract.sql',
    '20260717120000_trader_follows_composite_identity.sql',
    '20261115142045_clean_derived_formal_win_rate_scoped_probe.sql',
    '20261114211034_public_source_attempt_bound_capture_contracts.sql',
    '20261115160917_public_source_exhaustion_and_total_capture_contracts.sql',
    '20261116204359_move_public_sources_to_local_region_prod_state.sql',
    '20261116203817_binance_web3_bsc_metric_contract_v2.sql',
    '20261116204006_publication_score_rows_board_headline_only.sql',
    '20261116210122_publication_score_rows_require_stats_evidence.sql',
    '20261116210657_rank_publication_evidence_score_input_digest.sql',
    '20261116215329_publication_score_rows_profile_attested.sql',
    '20261117015119_register_profile_capture_contracts.sql',
    '20261117204948_move_binance_sources_to_local_region.sql',
    '20261117204557_source_capabilities_refresh_index_probe.sql',
    '20261118114301_hyperliquid_board_capture_contract.sql',
    '20261118112703_metric_trust_exhaustion_observation_authority.sql',
    '20261118113319_binance_leaderboard_page_size_served_caps.sql',
    '20261118114230_leaderboard_exhaustion_reported_total_drift.sql',
    '20261118113759_expected_sources_require_capture_contract.sql',
    '20261118141652_toobit_leaderboard_single_page.sql',
    '20261118150737_public_boards_larger_served_pages.sql',
    '20261118161307_tier_a_window_receipt_exhaustion_branch.sql',
    '20261118134500_register_binance_live_board_exhaustion_contracts.sql',
    '20261120233328_publication_score_rows_board_attested_freshness.sql',
    '20261120190124_register_bybit_mt5_live_board_exhaustion_contract.sql',
    '20261121185937_metric_trust_readiness_bounded_lineage_count.sql',
    '20261118135918_trust_evidence_retention.sql',
    '20261118144144_rank_publication_trust_requires_run.sql',
    '20261121201553_visible_sources_from_served_ranks.sql',
    '20261122152622_metric_trust_observation_lineage_per_statement.sql',
    '20261122154211_score_bundle_index_only_entry_counts.sql',
    '20261127103322_score_bundle_columnar_rows.sql',
    '20261118134316_raw_retention_backlog_census.sql',
    '20261120235710_register_blofin_spot_profile_capture_contract.sql',
    '20261128180606_register_btcc_okx_profile_capture_contracts.sql',
    '20261128211446_derived_leaderboard_evidence_ledger.sql',
    '20261128214042_derived_board_publication_read_side.sql',
    '20261123020207_metric_trust_artifact_raw_integrity_per_statement.sql',
    '20261122201611_row_eligibility_roi_pnl_only.sql',
    '20261123021904_public_ranked_leaderboard_window_flags.sql',
    '20261124114140_stale_source_hides_only_its_own_rows.sql',
    '20261127104836_public_ranked_leaderboard_inline_row_policy.sql',
    '20261124114433_register_bitget_spot_live_board_exhaustion_contract.sql',
    '20261127101312_bitget_cfd_one_row_per_trader_exhaustion_contract.sql',
    '20261125035803_readiness_reads_run_metadata_once.sql',
    '20261125183157_clear_gate_cfd_unverified_mdd.sql',
    '20261127094031_xt_spot_out_of_serving.sql',
    '20261127200517_trader_stats_score_input_value_inline.sql',
    '20261127201511_metric_trust_observations_drop_lookup_index.sql',
    '20261127202748_tier_a_window_republish_receipt.sql',
    '20261128181305_trader_history_continuation_table.sql',
    '20261128001007_trader_stats_drop_as_of_index.sql',
    '20261128001008_traders_drop_last_seen_index.sql',
    '20261128022325_trader_stats_fillfactor_90.sql',
    '20261128022326_traders_fillfactor_90.sql',
    '20261128165939_exchange_rankings_stats_pk_lookup.sql',
    '20261128172341_trader_stats_drop_tf_roi_index.sql',
    '20261128173314_metric_trust_observations_snapshot_unique_key.sql',
    '20261129190425_restore_profile_notification_acl_after_claim_cutover.sql',
    '20261129122802_leaderboard_ranks_win_rate_basis.sql',
    '20261129122803_publication_score_rows_win_rate_basis.sql',
    '20261118114212_gmx_attempt_bound_capture_contract.sql',
    '20261129221307_core_modules_board_backed_freshness.sql',
    '20261130113530_purge_stale_leaderboard_rank_sources.sql',
    '20261130114537_trader_lifecycle_labels.sql',
    '20261118115310_phemex_attempt_bound_capture_contract.sql',
    '20261118114254_mexc_futures_total_capture_contract.sql',
    '20261121000026_register_bitget_cfd_profile_capture_contract.sql',
    '20261130110208_bot_header_accept_neutral_direction.sql',
    '20261130111007_register_okx_web3_solana_live_board_exhaustion_contract.sql',
    '20261130113155_gtrade_attempt_bound_capture_contract.sql',
    '20261130120413_bitfinex_ranked_snapshot_capture_contract.sql',
    '20261130113729_score_bundle_platform_segments.sql',
    '20261203111529_rank_publication_proven_count_gate_keeps_last_passed.sql',
    '20261130122719_publication_source_idle_counts.sql',
    '20261130132622_leaderboard_exhaustion_signed_boundary_proof.sql',
    '20261130133327_bitmart_attempt_bound_capture_contract.sql',
    '20261130140429_leaderboard_outcome_exhaustion_holds_accepts_v4.sql',
    '20261201005542_register_bitget_futures_signed_boundary_v4_capture_contract.sql',
    '20261202182549_rank_publication_trust_accepts_v4_attempt_bound.sql',
    '20261201102006_register_mexc_profile_capture_contract.sql',
    '20261204140109_register_mexc_profile_capture_contract_v2.sql',
    '20261204194819_register_mexc_profile_capture_contract_v3.sql',
    '20261204200352_register_gate_futures_profile_capture_contract.sql',
    '20261204201842_register_bitget_bots_profile_capture_contracts.sql',
    '20261204215228_register_gtrade_profile_capture_contract.sql',
    '20261216123944_register_bitget_futures_profile_capture_contract.sql',
    '20261216131438_register_xt_futures_profile_capture_contract.sql',
    '20261216145654_register_phemex_profile_capture_contract.sql',
    '20261217162346_register_bitget_futures_uta_profile_capture_contract.sql',
    '20261217222839_hide_declined_positions_on_prod_records_page.sql',
    '20261130182537_wallet_claim_challenges_table.sql',
    '20261130114329_usdx_rank_board_columns.sql',
    '20261130142226_rank_board_hero_counts.sql',
    '20261130114330_usdx_rank_board_split_on.sql',
    '20261130224628_leaderboard_ranks_pnl_currency.sql',
    '20261204221302_leaderboard_ranks_roi_basis.sql',
    '20261202191203_bybit_mt5_rate_budget_step1.sql',
    '20261202212025_bingx_futures_rate_budget_step1.sql',
    '20261202212443_bingx_futures_attempt_bound_capture_contract.sql',
    '20261203110711_bitfinex_numeric_pagination_kind.sql',
    '20261204135757_count_gate_pending_windows_for_freshness.sql',
    '20261204140446_promote_bingx_futures_rank_serving.sql',
    '20261204174015_register_gate_live_board_exhaustion_contracts.sql',
    '20261204181455_raw_orphan_scan_c_collation.sql',
    '20261204192852_promote_okx_web3_solana_rank_serving.sql',
    '20261204195344_drop_bitget_bots_cumulative_90d_stats.sql',
    '20261212193717_trust_evidence_derived_lateral_bounded.sql',
    '20261212203206_register_bitunix_live_board_exhaustion_contract.sql',
    '20261212203429_publication_score_rows_copier_count_window_carry.sql',
    '20261212213409_bitget_bots_derived_7d_window.sql',
    '20261213001647_publication_score_rows_copier_carry_guarded.sql',
    '20261214024656_publication_score_rows_derived_proof_native_gate.sql',
    '20261214033129_publication_score_rows_derived_proof_lateral_order.sql',
    '20261214210352_source_capabilities_refresh_six_hourly.sql',
    '20261214213117_weekly_leaders_from_published_ranks.sql',
    '20261214205040_promote_bitget_bots_window_rank_serving.sql',
    '20261214003134_promote_gtrade_rank_serving.sql',
    '20261214214314_search_reads_published_identities.sql',
    '20261215012620_exchange_rankings_precomputed.sql',
    '20261215021901_siwe_nonces_server_single_use.sql',
    '20261215021253_siwe_wallet_marker_backfill.sql',
    '20261215021059_revoke_anon_leaderboard_ranks_base_read.sql',
    '20261215020055_small_board_tier_a_cadence_two_hours.sql',
    '20261215015225_public_ranked_leaderboard_data_as_of.sql',
    '20261214210313_quarantine_xt_board_chart_pnl_series.sql',
    '20261215125251_source_capabilities_public_source.sql',
    '20261215162651_gtrade_pnl_currency_usd_contract_v2.sql',
    '20261215191650_gmx_pnl_currency_usd_contract_v2.sql',
    '20261215193535_bot_header_accept_derived_7d_window.sql',
    '20261216221541_drop_dead_market_tables_and_functions.sql',
    '20261216222443_feed_rpcs_live_engagement_drop_posts_hot_score.sql',
    '20261217235440_publication_exclusion_details.sql',
    '20261218215505_bitget_tier_d_shared_rate_group.sql',
    '20261227222106_cleanup_wrong_account_detail_rows_with_rows.sql',
    '20261219210636_public_ranked_leaderboard_style_categories.sql',
    '20261219211736_publication_score_rows_style_categories.sql',
    '20261130131613_drop_zero_reference_legacy_tables.sql',
    '20261122204058_resolve_trader_public_source.sql',
    '20261124225312_hero_stats_exclude_idle_window.sql',
    '20261111192134_tier_a_execution_claim_enforcement_later_raw_guards.sql',
  ])
  // Classified, never emitted: applied one file at a time via ADR-023 at the
  // positions docs/LAUNCH_CHECKLIST.md fixes.
  assert.deepEqual(singleFile, [
    '20261111194845_fix_gmx_source_contract_current_population.sql',
    '20261111134937_record_provenance_clocks_prod_reader.sql',
  ])
  assert.equal(recoveryPrerequisites.length, 41)
  // Recovery repairs the frozen 41-migration cutover: every predeploy migration
  // before the 2026-07-17 hero-stats change plus the two notification
  // contracts. Later launch additions must never join it.
  assert.deepEqual(recoveryPrerequisites, [
    ...predeploy.filter(
      (migration) =>
        migration < '20260717130000' ||
        [
          '20260717220000_notification_read_authority.sql',
          '20260717222500_notification_type_contract.sql',
        ].includes(migration)
    ),
    '20260716192000_social_edge_write_contract.sql',
  ])
  assert.deepEqual(concurrentRecovery, [
    '20260716090000_add_account_export_cursor_indexes.sql',
    '20260716091500_add_security_export_cursor_indexes.sql',
    '20260716094500_add_bookmark_export_cursor_indexes.sql',
    '20260716101500_add_interaction_export_cursor_indexes.sql',
    '20260716110000_add_domain_export_cursor_indexes.sql',
  ])
  assert.deepEqual(recovery, [
    '20260716112000_exchange_connections_server_only.sql',
    '20260716112200_atomic_impression_recording.sql',
    '20260716083256_repair_legacy_exchange_logo_paths.sql',
  ])
  assert.deepEqual(quarantined, ['20260722054000_metric_trust_source_page_lineage.sql'])
  assert.deepEqual(superseded, [
    '20260715231500_fix_gmx_source_contract.sql',
    '20260716104500_collection_read_write_boundaries.sql',
    '20260725017250_normalize_leaderboard_rank_max_drawdown.sql',
    '20260728122000_bitget_bots_canonical_timeframe.sql',
    '20260728124000_quarantine_bitget_bot_cumulative_rank_authority.sql',
    '20260729061000_tier_a_execution_claim_enforcement.sql',
    '20260729230000_token_ranking_generation_barrier.sql',
    '20260803090000_record_provenance_clocks.sql',
    '20260804043000_retire_legacy_token_rankings.sql',
    '20260804044000_freeze_legacy_position_history_relations.sql',
    '20260804045000_quarantine_bingx_rank_authority.sql',
    '20260808001418_atomic_group_channel_settings_update.sql',
    '20260817020000_rank_history_service_only_acl.sql',
    '20260817030000_trader_activities_publication_fence.sql',
    '20260817040000_notification_ranking_change_reader_fence.sql',
    '20260817050000_arena_bot_legacy_publication_isolation.sql',
    '20260817060000_trader_series_publication_isolation.sql',
    '20260817061000_legacy_raw_metric_publication_isolation.sql',
    '20261111134416_quarantine_bitget_bot_cumulative_rank_authority_prod_reader.sql',
    '20261113104533_trader_follows_hard_cap_lock.sql',
    '20261113150757_clean_derived_formal_win_rate.sql',
    '20261115170535_activate_local_public_sources.sql',
    '20261113151848_sync_user_profile_email_from_auth.sql',
    '20261113151849_auth_user_has_password_rpc.sql',
    '20261217211808_hide_declined_positions_in_records_page.sql',
    '20261219204830_cleanup_wrong_account_detail_rows.sql',
    '20261227202100_cleanup_wrong_account_detail_rows_per_trader.sql',
  ])
  assert.equal(new Set(all).size, 341)
  assert.equal(predeploy[0], '20260716111600_atomic_group_application_review.sql')
  assert.deepEqual(predeploy.slice(-120), [
    '20260718120000_leaderboard_source_freshness.sql',
    '20260718123000_shadow_sources_without_roi_basis.sql',
    '20260718130000_count_trader_account_followers.sql',
    '20260718131000_source_scope_trader_follow_activity.sql',
    '20260718132000_active_source_platform_freshness.sql',
    '20260718133000_history_partition_range_guard.sql',
    '20260718134000_freshness_expected_sources.sql',
    '20260718135000_partition_child_rls_convergence.sql',
    '20260718140000_add_metric_completeness_daily.sql',
    '20260718182917_arena_resolver_fetch_region.sql',
    '20260718183000_atomic_stripe_entitlement_identity.sql',
    '20260718183500_harden_stripe_entitlement_null_validation.sql',
    '20260718183600_fix_stripe_lifetime_duplicate_and_early_expiry.sql',
    '20260718184000_arena_score_inputs_board_as_of.sql',
    '20260718184500_classify_non_entitlement_stripe_payments.sql',
    '20260718184550_durable_tip_completion_notification.sql',
    '20260721120000_metric_trust_shadow_gate.sql',
    '20260721130000_raw_object_gc_outbox.sql',
    '20260721140000_idempotent_equivalent_refund_events.sql',
    '20260721150000_metric_trust_raw_artifact_identity.sql',
    '20260721180903_metric_rankable_score_inputs_shadow.sql',
    '20260721175746_arena_score_inputs_publish_bundle.sql',
    '20260721210000_tip_checkout_lifecycle_atomic.sql',
    '20260721211000_tip_checkout_completion_identity.sql',
    '20260722030000_durable_leaderboard_acquisition_attempt_ledger.sql',
    '20260722040000_leaderboard_acquisition_manifest_v3_compat.sql',
    '20260722041000_pure_arena_score_v4_scorer.sql',
    '20260722042000_leaderboard_terminal_publication_fence.sql',
    '20260722050000_metric_trust_attempt_outcome_authority.sql',
    '20260722051000_leaderboard_score_input_manifest_contract.sql',
    '20260722052000_leaderboard_score_input_manifest_rank_eligible_pnl.sql',
    '20261111191927_binance_spot_contract_registration_serving_hold.sql',
    '20260722053000_binance_spot_metric_source_contract.sql',
    '20261111191928_binance_spot_contract_registration_serving_restore.sql',
    '20260722055000_metric_trust_source_page_lineage_forward_repair.sql',
    '20260724010000_shadow_unverified_okx_web3_ranks.sql',
    '20260724232500_allow_pipeline_logs_partial_success.sql',
    '20260724234000_optimize_arena_score_inputs_json_hot_path.sql',
    '20260724235000_leaderboard_publication_mutation_fence.sql',
    '20260725011000_durable_ingest_worker_fence_substrate.sql',
    '20260725012000_strengthen_arena_score_publish_evidence.sql',
    '20260725013000_cleanup_leaderboard_rank_publication.sql',
    '20260725014000_strengthen_leaderboard_publication_proof_authority.sql',
    '20260725014500_close_rank_cleanup_public_execute.sql',
    '20260725015000_leaderboard_rank_generation_claim.sql',
    '20260725015500_bound_leaderboard_rank_generation_batches.sql',
    '20260725016000_leaderboard_rank_generation_receipt_substrate.sql',
    '20261111140053_leaderboard_ranks_codec_layout_rebuild.sql',
    '20260725016500_leaderboard_rank_persisted_codec.sql',
    '20260725017000_leaderboard_rank_typed_batch_contract.sql',
    '20261111185914_normalize_leaderboard_rank_max_drawdown_prod_constraint.sql',
    '20260725017500_leaderboard_rank_generation_atomic_batch_writer.sql',
    '20261111134210_bitget_bots_canonical_timeframe_partial_seed.sql',
    '20260728123000_arena_bot_header_canonical_snapshot.sql',
    '20261115013558_quarantine_bitget_bot_cumulative_rank_authority_join_order.sql',
    '20260729010000_api_keys_server_authority.sql',
    '20260729011000_leaderboard_rank_manifest_attestation_substrate.sql',
    '20260729012000_partitioned_bot_acquisition_manifest_v4.sql',
    '20260729013000_bitget_bot_attempt_health_contract.sql',
    '20260729014000_bitget_bot_copier_aggregate_authority.sql',
    '20260729014500_leaderboard_rank_generation_canonical_batches.sql',
    '20260729015000_leaderboard_rank_generation_attested_batch_writer.sql',
    '20260729015500_tier_a_execution_claim_fence.sql',
    '20260729054400_leaderboard_rank_generation_private_staging.sql',
    '20260729060000_stale_leaderboard_attempt_report.sql',
    '20260729061533_leaderboard_rank_generation_staging_only_writer.sql',
    '20260729063000_leaderboard_rank_staging_full_xid_guard.sql',
    '20260729064500_leaderboard_rank_generation_publication_plan.sql',
    '20260729065000_normalize_arena_score_input_platform_aliases.sql',
    '20260729070000_pure_arena_score_v5_zero_metric_scorer.sql',
    '20260729070500_leaderboard_score_input_manifest_v2.sql',
    '20260729071000_leaderboard_metric_trust_projection_v2.sql',
    '20260729071500_tier_a_one_phase_commit_guard.sql',
    '20260729220908_season_scoped_leaderboard_count_cache.sql',
    '20260729223000_rerank_public_eligible_rows_only.sql',
    '20260729224000_rank_eligible_leaderboard_count_cache.sql',
    '20260729225000_token_trader_rank_authority.sql',
    '20261111133259_token_ranking_generation_barrier_cron_api.sql',
    '20261111133300_retire_legacy_token_rankings_cron_api.sql',
    '20260730033000_token_trade_fact_authority_shadow.sql',
    '20261111135302_quarantine_bingx_rank_authority_blocked_spot.sql',
    '20260804050000_harden_serving_trader_resolver.sql',
    '20260804051000_harden_serving_source_capabilities.sql',
    '20260804052000_fail_closed_unbound_copier_aggregates.sql',
    '20260804053000_copier_snapshot_publication_substrate.sql',
    '20260804054000_publish_copier_snapshot_atomically.sql',
    '20260808010000_copier_snapshot_trust_raw_role.sql',
    '20260808020000_copier_snapshot_trust_publication_substrate.sql',
    '20260808021000_publish_copier_snapshot_trust_v2.sql',
    '20260808090000_quarantine_legacy_trader_daily_snapshots.sql',
    '20260816130000_quarantine_v1_trader_alert_browser_mutations.sql',
    '20260816151614_public_ranked_leaderboard.sql',
    '20260816184500_public_ranked_leaderboard_source_freshness_gate.sql',
    '20260817000000_finalize_trader_alert_delivery_epoch_fence.sql',
    '20261111132444_rank_history_service_only_acl_hosted_role_graph.sql',
    '20261111132445_trader_activities_publication_fence_hosted_role_graph.sql',
    '20261111132446_notification_ranking_change_reader_fence_hosted_role_graph.sql',
    '20261111132447_arena_bot_legacy_publication_isolation_hosted_role_graph.sql',
    '20261111132448_trader_series_publication_isolation_hosted_role_graph.sql',
    '20261111132450_legacy_raw_metric_publication_isolation_hosted_role_graph.sql',
    '20260817134214_quarantine_legacy_platform_stats_rpc.sql',
    '20261013094743_retire_v2_partition_cron_extend_arena_partitions.sql',
    '20261113014105_arena_score_unknown_trades_confidence.sql',
    '20261114101514_arena_score_true_zero_trades_confidence.sql',
    '20261114104438_sealed_publication_data_gap_summary.sql',
    '20261113010326_release_leaderboard_rank_generation_lease_after_seal.sql',
    '20261113011058_leaderboard_publication_source_isolation.sql',
    '20261113012028_public_snapshot_readers_sealed_freshness.sql',
    '20261113105605_retention_preserves_metric_trust_evidence.sql',
    '20261113110021_leaderboard_snapshot_retention.sql',
    '20261113110430_rank_publication_source_evidence_binding.sql',
    '20261114101605_first_screen_core_modules_sealed_only.sql',
    '20261114103025_hero_stats_sealed_public_cohort.sql',
    '20261114193017_rank_publication_requires_attempt_bound_evidence.sql',
    '20261114211033_public_source_board_metric_contracts.sql',
    '20261115141050_leaderboard_exhaustion_completeness_evidence.sql',
    '20261116203816_metric_source_contract_retirement.sql',
    '20261116205144_trader_stats_score_input_evidence_pointer.sql',
    '20261116215328_profile_acquisition_evidence_ledger.sql',
    '20261117130152_metric_trust_readiness_encoder_pnl_domain_pin.sql',
  ])
  assert.ok(predeploy.includes('20260718183000_atomic_stripe_entitlement_identity.sql'))
  assert.ok(predeploy.includes('20260718183500_harden_stripe_entitlement_null_validation.sql'))
  assert.ok(predeploy.includes('20260718183600_fix_stripe_lifetime_duplicate_and_early_expiry.sql'))
  assert.ok(predeploy.includes('20260718184000_arena_score_inputs_board_as_of.sql'))
  assert.ok(predeploy.includes('20260718184500_classify_non_entitlement_stripe_payments.sql'))
  assert.ok(predeploy.includes('20260718184550_durable_tip_completion_notification.sql'))
  assert.ok(predeploy.includes('20260721120000_metric_trust_shadow_gate.sql'))
  assert.ok(predeploy.includes('20260721130000_raw_object_gc_outbox.sql'))
  assert.ok(predeploy.includes('20260721140000_idempotent_equivalent_refund_events.sql'))
  assert.ok(predeploy.includes('20260721150000_metric_trust_raw_artifact_identity.sql'))
  assert.ok(predeploy.includes('20260721175746_arena_score_inputs_publish_bundle.sql'))
  assert.ok(predeploy.includes('20260721210000_tip_checkout_lifecycle_atomic.sql'))
  assert.ok(predeploy.includes('20260721211000_tip_checkout_completion_identity.sql'))
  assert.ok(predeploy.includes('20260722030000_durable_leaderboard_acquisition_attempt_ledger.sql'))
  assert.ok(predeploy.includes('20260722040000_leaderboard_acquisition_manifest_v3_compat.sql'))
  assert.ok(predeploy.includes('20260722041000_pure_arena_score_v4_scorer.sql'))
  assert.ok(predeploy.includes('20260722042000_leaderboard_terminal_publication_fence.sql'))
  assert.ok(predeploy.includes('20260722050000_metric_trust_attempt_outcome_authority.sql'))
  assert.ok(predeploy.includes('20260722051000_leaderboard_score_input_manifest_contract.sql'))
  assert.ok(
    predeploy.includes('20260722052000_leaderboard_score_input_manifest_rank_eligible_pnl.sql')
  )
  assert.ok(predeploy.includes('20260722053000_binance_spot_metric_source_contract.sql'))
  assert.ok(
    predeploy.includes('20260722055000_metric_trust_source_page_lineage_forward_repair.sql')
  )
  assert.ok(predeploy.includes('20260724010000_shadow_unverified_okx_web3_ranks.sql'))
  assert.ok(!recoveryPrerequisites.includes('20260724010000_shadow_unverified_okx_web3_ranks.sql'))
  assert.ok(predeploy.includes('20260724232500_allow_pipeline_logs_partial_success.sql'))
  assert.ok(predeploy.includes('20260724234000_optimize_arena_score_inputs_json_hot_path.sql'))
  assert.ok(predeploy.includes('20260724235000_leaderboard_publication_mutation_fence.sql'))
  assert.ok(predeploy.includes('20260725011000_durable_ingest_worker_fence_substrate.sql'))
  assert.ok(predeploy.includes('20260725012000_strengthen_arena_score_publish_evidence.sql'))
  assert.ok(predeploy.includes('20260725013000_cleanup_leaderboard_rank_publication.sql'))
  assert.ok(
    predeploy.includes('20260725014000_strengthen_leaderboard_publication_proof_authority.sql')
  )
  assert.ok(predeploy.includes('20260725014500_close_rank_cleanup_public_execute.sql'))
  assert.ok(predeploy.includes('20260725015000_leaderboard_rank_generation_claim.sql'))
  assert.ok(predeploy.includes('20260725015500_bound_leaderboard_rank_generation_batches.sql'))
  assert.ok(predeploy.includes('20260725016000_leaderboard_rank_generation_receipt_substrate.sql'))
  assert.ok(predeploy.includes('20260725016500_leaderboard_rank_persisted_codec.sql'))
  assert.ok(predeploy.includes('20260725017000_leaderboard_rank_typed_batch_contract.sql'))
  assert.ok(!predeploy.includes('20260725017250_normalize_leaderboard_rank_max_drawdown.sql'))
  assert.ok(
    predeploy.includes('20261111185914_normalize_leaderboard_rank_max_drawdown_prod_constraint.sql')
  )
  assert.ok(!predeploy.includes('20260728122000_bitget_bots_canonical_timeframe.sql'))
  assert.ok(predeploy.includes('20261111134210_bitget_bots_canonical_timeframe_partial_seed.sql'))
  assert.ok(predeploy.includes('20260728123000_arena_bot_header_canonical_snapshot.sql'))
  assert.ok(
    !predeploy.includes('20260728124000_quarantine_bitget_bot_cumulative_rank_authority.sql')
  )
  assert.ok(
    predeploy.includes(
      '20261115013558_quarantine_bitget_bot_cumulative_rank_authority_join_order.sql'
    )
  )
  assert.ok(predeploy.includes('20260729010000_api_keys_server_authority.sql'))
  assert.ok(
    predeploy.includes('20260729011000_leaderboard_rank_manifest_attestation_substrate.sql')
  )
  assert.ok(predeploy.includes('20260729012000_partitioned_bot_acquisition_manifest_v4.sql'))
  assert.ok(predeploy.includes('20260729013000_bitget_bot_attempt_health_contract.sql'))
  assert.ok(predeploy.includes('20260729014000_bitget_bot_copier_aggregate_authority.sql'))
  assert.ok(predeploy.includes('20260729014500_leaderboard_rank_generation_canonical_batches.sql'))
  assert.ok(
    predeploy.includes('20260729015000_leaderboard_rank_generation_attested_batch_writer.sql')
  )
  assert.ok(predeploy.includes('20260729015500_tier_a_execution_claim_fence.sql'))
  assert.ok(predeploy.includes('20260729054400_leaderboard_rank_generation_private_staging.sql'))
  assert.ok(predeploy.includes('20260729060000_stale_leaderboard_attempt_report.sql'))
  assert.ok(!predeploy.includes('20260729061000_tier_a_execution_claim_enforcement.sql'))
  assert.ok(!postdeploy.includes('20260729061000_tier_a_execution_claim_enforcement.sql'))
  assert.ok(superseded.includes('20260729061000_tier_a_execution_claim_enforcement.sql'))
  assert.ok(
    !predeploy.includes('20261111192134_tier_a_execution_claim_enforcement_later_raw_guards.sql')
  )
  assert.ok(
    predeploy.includes('20260729061533_leaderboard_rank_generation_staging_only_writer.sql')
  )
  assert.ok(predeploy.includes('20260729063000_leaderboard_rank_staging_full_xid_guard.sql'))
  assert.ok(predeploy.includes('20260729064500_leaderboard_rank_generation_publication_plan.sql'))
  assert.ok(predeploy.includes('20260729065000_normalize_arena_score_input_platform_aliases.sql'))
  assert.ok(predeploy.includes('20260729070000_pure_arena_score_v5_zero_metric_scorer.sql'))
  assert.ok(predeploy.includes('20260729070500_leaderboard_score_input_manifest_v2.sql'))
  assert.ok(predeploy.includes('20260729071000_leaderboard_metric_trust_projection_v2.sql'))
  assert.ok(predeploy.includes('20260729071500_tier_a_one_phase_commit_guard.sql'))
  assert.deepEqual(predeploy.slice(-48, -15), [
    '20260729071500_tier_a_one_phase_commit_guard.sql',
    '20260729220908_season_scoped_leaderboard_count_cache.sql',
    '20260729223000_rerank_public_eligible_rows_only.sql',
    '20260729224000_rank_eligible_leaderboard_count_cache.sql',
    '20260729225000_token_trader_rank_authority.sql',
    '20261111133259_token_ranking_generation_barrier_cron_api.sql',
    '20261111133300_retire_legacy_token_rankings_cron_api.sql',
    '20260730033000_token_trade_fact_authority_shadow.sql',
    '20261111135302_quarantine_bingx_rank_authority_blocked_spot.sql',
    '20260804050000_harden_serving_trader_resolver.sql',
    '20260804051000_harden_serving_source_capabilities.sql',
    '20260804052000_fail_closed_unbound_copier_aggregates.sql',
    '20260804053000_copier_snapshot_publication_substrate.sql',
    '20260804054000_publish_copier_snapshot_atomically.sql',
    '20260808010000_copier_snapshot_trust_raw_role.sql',
    '20260808020000_copier_snapshot_trust_publication_substrate.sql',
    '20260808021000_publish_copier_snapshot_trust_v2.sql',
    '20260808090000_quarantine_legacy_trader_daily_snapshots.sql',
    '20260816130000_quarantine_v1_trader_alert_browser_mutations.sql',
    '20260816151614_public_ranked_leaderboard.sql',
    '20260816184500_public_ranked_leaderboard_source_freshness_gate.sql',
    '20260817000000_finalize_trader_alert_delivery_epoch_fence.sql',
    '20261111132444_rank_history_service_only_acl_hosted_role_graph.sql',
    '20261111132445_trader_activities_publication_fence_hosted_role_graph.sql',
    '20261111132446_notification_ranking_change_reader_fence_hosted_role_graph.sql',
    '20261111132447_arena_bot_legacy_publication_isolation_hosted_role_graph.sql',
    '20261111132448_trader_series_publication_isolation_hosted_role_graph.sql',
    '20261111132450_legacy_raw_metric_publication_isolation_hosted_role_graph.sql',
    '20260817134214_quarantine_legacy_platform_stats_rpc.sql',
    '20261013094743_retire_v2_partition_cron_extend_arena_partitions.sql',
    '20261113014105_arena_score_unknown_trades_confidence.sql',
    '20261114101514_arena_score_true_zero_trades_confidence.sql',
    '20261114104438_sealed_publication_data_gap_summary.sql',
  ])
  assert.ok(!recoveryPrerequisites.includes('20260729223000_rerank_public_eligible_rows_only.sql'))
  assert.ok(
    !recoveryPrerequisites.includes('20260729224000_rank_eligible_leaderboard_count_cache.sql')
  )
  assert.ok(!recoveryPrerequisites.includes('20260729225000_token_trader_rank_authority.sql'))
  assert.ok(!recoveryPrerequisites.includes('20260729230000_token_ranking_generation_barrier.sql'))
  assert.ok(!recoveryPrerequisites.includes('20260804043000_retire_legacy_token_rankings.sql'))
  assert.ok(
    !recoveryPrerequisites.includes('20260804044000_freeze_legacy_position_history_relations.sql')
  )
  assert.ok(!recoveryPrerequisites.includes('20260804045000_quarantine_bingx_rank_authority.sql'))
  assert.ok(!recoveryPrerequisites.includes('20260804050000_harden_serving_trader_resolver.sql'))
  assert.ok(
    !recoveryPrerequisites.includes('20260804051000_harden_serving_source_capabilities.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260804052000_fail_closed_unbound_copier_aggregates.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260804053000_copier_snapshot_publication_substrate.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260804054000_publish_copier_snapshot_atomically.sql')
  )
  assert.ok(
    predeploy.includes('20260725017500_leaderboard_rank_generation_atomic_batch_writer.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260724232500_allow_pipeline_logs_partial_success.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260724234000_optimize_arena_score_inputs_json_hot_path.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260724235000_leaderboard_publication_mutation_fence.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260725011000_durable_ingest_worker_fence_substrate.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260725012000_strengthen_arena_score_publish_evidence.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260725013000_cleanup_leaderboard_rank_publication.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes(
      '20260725014000_strengthen_leaderboard_publication_proof_authority.sql'
    )
  )
  assert.ok(!recoveryPrerequisites.includes('20260725014500_close_rank_cleanup_public_execute.sql'))
  assert.ok(!recoveryPrerequisites.includes('20260725015000_leaderboard_rank_generation_claim.sql'))
  assert.ok(
    !recoveryPrerequisites.includes('20260725015500_bound_leaderboard_rank_generation_batches.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes(
      '20260725016000_leaderboard_rank_generation_receipt_substrate.sql'
    )
  )
  assert.ok(!recoveryPrerequisites.includes('20260725016500_leaderboard_rank_persisted_codec.sql'))
  assert.ok(
    !recoveryPrerequisites.includes('20260725017000_leaderboard_rank_typed_batch_contract.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260725017250_normalize_leaderboard_rank_max_drawdown.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes(
      '20260725017500_leaderboard_rank_generation_atomic_batch_writer.sql'
    )
  )
  assert.ok(!recoveryPrerequisites.includes('20260728122000_bitget_bots_canonical_timeframe.sql'))
  assert.ok(
    !recoveryPrerequisites.includes('20260728123000_arena_bot_header_canonical_snapshot.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes(
      '20260728124000_quarantine_bitget_bot_cumulative_rank_authority.sql'
    )
  )
  assert.ok(!recoveryPrerequisites.includes('20260729010000_api_keys_server_authority.sql'))
  assert.ok(
    !recoveryPrerequisites.includes(
      '20260729011000_leaderboard_rank_manifest_attestation_substrate.sql'
    )
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260729012000_partitioned_bot_acquisition_manifest_v4.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260729013000_bitget_bot_attempt_health_contract.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260729014000_bitget_bot_copier_aggregate_authority.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes(
      '20260729014500_leaderboard_rank_generation_canonical_batches.sql'
    )
  )
  assert.ok(
    !recoveryPrerequisites.includes(
      '20260729015000_leaderboard_rank_generation_attested_batch_writer.sql'
    )
  )
  assert.ok(
    !recoveryPrerequisites.includes(
      '20260729054400_leaderboard_rank_generation_private_staging.sql'
    )
  )
  assert.ok(!recoveryPrerequisites.includes('20260729015500_tier_a_execution_claim_fence.sql'))
  assert.ok(!recoveryPrerequisites.includes('20260729060000_stale_leaderboard_attempt_report.sql'))
  assert.ok(
    !recoveryPrerequisites.includes('20260729061000_tier_a_execution_claim_enforcement.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes(
      '20260729061533_leaderboard_rank_generation_staging_only_writer.sql'
    )
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260729063000_leaderboard_rank_staging_full_xid_guard.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes(
      '20260729064500_leaderboard_rank_generation_publication_plan.sql'
    )
  )
  assert.ok(
    !recoveryPrerequisites.includes(
      '20260729065000_normalize_arena_score_input_platform_aliases.sql'
    )
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260729070000_pure_arena_score_v5_zero_metric_scorer.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260729070500_leaderboard_score_input_manifest_v2.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260729071000_leaderboard_metric_trust_projection_v2.sql')
  )
  assert.ok(!predeploy.includes('20260722054000_metric_trust_source_page_lineage.sql'))
  assert.ok(!postdeploy.includes('20260718183000_atomic_stripe_entitlement_identity.sql'))
  assert.ok(!recoveryPrerequisites.includes('20260717120000_trader_follows_composite_identity.sql'))
  assert.ok(
    !recoveryPrerequisites.includes('20260718183000_atomic_stripe_entitlement_identity.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260718183500_harden_stripe_entitlement_null_validation.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes(
      '20260718183600_fix_stripe_lifetime_duplicate_and_early_expiry.sql'
    )
  )
  assert.ok(!recoveryPrerequisites.includes('20260718184000_arena_score_inputs_board_as_of.sql'))
  assert.ok(
    !recoveryPrerequisites.includes('20260718184500_classify_non_entitlement_stripe_payments.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260718184550_durable_tip_completion_notification.sql')
  )
  assert.ok(!recoveryPrerequisites.includes('20260721120000_metric_trust_shadow_gate.sql'))
  assert.ok(!recoveryPrerequisites.includes('20260721130000_raw_object_gc_outbox.sql'))
  assert.ok(
    !recoveryPrerequisites.includes('20260721140000_idempotent_equivalent_refund_events.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260721150000_metric_trust_raw_artifact_identity.sql')
  )
  assert.ok(!recoveryPrerequisites.includes('20260721175746_arena_score_inputs_publish_bundle.sql'))
  assert.ok(!recoveryPrerequisites.includes('20260721210000_tip_checkout_lifecycle_atomic.sql'))
  assert.ok(!recoveryPrerequisites.includes('20260721211000_tip_checkout_completion_identity.sql'))
  assert.ok(
    !recoveryPrerequisites.includes(
      '20260722030000_durable_leaderboard_acquisition_attempt_ledger.sql'
    )
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260722040000_leaderboard_acquisition_manifest_v3_compat.sql')
  )
  assert.ok(!recoveryPrerequisites.includes('20260722041000_pure_arena_score_v4_scorer.sql'))
  assert.ok(
    !recoveryPrerequisites.includes('20260722042000_leaderboard_terminal_publication_fence.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260722050000_metric_trust_attempt_outcome_authority.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260722051000_leaderboard_score_input_manifest_contract.sql')
  )
  assert.ok(
    !recoveryPrerequisites.includes('20260722053000_binance_spot_metric_source_contract.sql')
  )
})

test('runner records exact file bodies and hashes in the same transaction', () => {
  assert.ok(source.includes('ARRAY[\\$$tag\\$'))
  assert.match(source, /shasum -a 256/)
  assert.match(source, /created_by, idempotency_key/)
  assert.match(source, /perl -0pe '' "\$file"/)
  assert.match(source, /migration ledger version already exists/)
  assert.match(source, /SET LOCAL search_path TO DEFAULT/)
})

test('transactional body stripping survives documentation after COMMIT', () => {
  assert.ok(source.includes('s/(^|\\n)COMMIT;(?:\\n|\\z)/$1/'))
  assert.ok(
    source.includes(
      's/(^|\\n)SET TRANSACTION ISOLATION LEVEL (?:REPEATABLE READ|READ COMMITTED);\\n/$1/'
    )
  )

  for (const migration of [
    ...migrationArray('PREDEPLOY_MIGRATIONS'),
    ...migrationArray('POSTDEPLOY_MIGRATIONS'),
    ...migrationArray('RECOVERY_MIGRATIONS'),
  ]) {
    const body = readFileSync(resolve(ROOT, 'supabase/migrations', migration), 'utf8')
    const stripped = body
      .replace(/(^|\n)BEGIN;\n/, '$1')
      .replace(/(^|\n)SET TRANSACTION ISOLATION LEVEL (?:REPEATABLE READ|READ COMMITTED);\n/, '$1')
      .replace(/(^|\n)COMMIT;(?:\n|$)/, '$1')
    assert.doesNotMatch(
      stripped,
      /^BEGIN;$|^COMMIT;$|^SET TRANSACTION ISOLATION LEVEL (?:REPEATABLE READ|READ COMMITTED);$/m,
      migration
    )
  }
})

test('repeatable-read migrations promote isolation to the outer transaction', () => {
  const shadowMigration = '20260718123000_shadow_sources_without_roi_basis.sql'
  const shadowBody = readFileSync(resolve(ROOT, 'supabase/migrations', shadowMigration), 'utf8')

  assert.match(shadowBody, /^SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;$/m)
  assert.match(source, /transaction_begin_for_migrations/)
  assert.match(source, /isolation_level='REPEATABLE READ'/)
  assert.match(source, /begin_statement="BEGIN ISOLATION LEVEL \$isolation_level;"/)
  assert.match(source, /migration has an unsupported transaction mode/)
  assert.match(source, /migration batch mixes incompatible transaction isolation levels/)
  assert.match(
    source,
    /emit_all_dry_run[\s\S]*transaction_begin_for_migrations[\s\S]*PREDEPLOY_MIGRATIONS/
  )
})

test('read-committed migrations pin isolation on the outer transaction', () => {
  const migration = '20260804045000_quarantine_bingx_rank_authority.sql'
  const body = readFileSync(resolve(ROOT, 'supabase/migrations', migration), 'utf8')

  assert.match(body, /^SET TRANSACTION ISOLATION LEVEL READ COMMITTED;$/m)
  assert.match(source, /begin_statement="BEGIN ISOLATION LEVEL \$isolation_level;"/)
  assert.match(source, /isolation_level='READ COMMITTED'/)
  assert.match(source, /read_committed_count/)
})

test('disposable diagnostic emitters retain exact-ledger drift checks', () => {
  assert.match(source, /emit_pending_migration/)
  assert.match(source, /SKIP exact ledger/)
  assert.match(source, /refusing drifted ledger/)
  assert.match(
    source,
    /emit_pending_migration\(\)[\s\S]*SKIP exact ledger[\s\S]*emit_ledger_exact_preflight "\$migration"/
  )
  assert.match(source, /echo "\$phase requires exact ledger: \$migration \(\$state\)"/)
})

test('transactional exact-ledger checks re-attest and lock every skipped prerequisite', () => {
  assert.match(
    source,
    /emit_ledger_exact_preflight\(\)[\s\S]*ledger\.name = '\$name'[\s\S]*ledger\.created_by = 'codex'/
  )
  assert.match(
    source,
    /emit_ledger_exact_preflight\(\)[\s\S]*ledger\.idempotency_key = 'codex:\$version:\$hash'/
  )
  assert.match(
    source,
    /emit_ledger_exact_preflight\(\)[\s\S]*extensions\.digest\(ledger\.statements\[1\], 'sha256'\)/
  )
  assert.match(source, /emit_ledger_exact_preflight\(\)[\s\S]*FOR SHARE;/)
  assert.match(
    source,
    /emit_predeploy_ledger_requirement\(\)[\s\S]*emit_ledger_exact_preflight "\$migration" 'postdeploy'/
  )
  assert.match(
    source,
    /emit_cutover_ledger_requirement\(\)[\s\S]*emit_ledger_exact_preflight "\$migration" 'recovery'/
  )
})

test('every public write-shaped command fails closed before environment parsing', () => {
  const mainSource = source.slice(source.indexOf('main() {'))
  const rejection = mainSource.indexOf(
    'apply-concurrent-recovery | apply-predeploy | apply-postdeploy | apply-recovery)'
  )
  // ADR-023 amendment 2026-11-14: the two single-target commands are gated by
  // the owner-opened window attestation instead of being unconditionally off.
  const windowGate = mainSource.indexOf('apply-predeploy-one | apply-single-file)')
  const environmentParsing = mainSource.indexOf('require_environment')

  assert.notEqual(rejection, -1)
  assert.notEqual(environmentParsing, -1)
  assert.ok(rejection < environmentParsing)
  assert.notEqual(windowGate, -1)
  assert.ok(windowGate < environmentParsing)
  assert.match(
    mainSource,
    /apply-predeploy-one \| apply-single-file\)[\s\S]*?require_launch_window "\$command"/
  )
  assert.match(
    source,
    /require_launch_window\(\) \{[\s\S]*?ARENA_LAUNCH_WINDOW_CONFIRM[\s\S]*?exit 2/
  )
  assert.match(
    mainSource,
    /apply-concurrent-recovery \| apply-predeploy \| apply-postdeploy \| apply-recovery\)[\s\S]*disabled by ADR-023[\s\S]*exit 2/
  )
  assert.match(
    mainSource,
    /dry-run-all \| dry-run-recovery\)[\s\S]*not a side-effect-free dry run[\s\S]*exit 2/
  )
  // The only committing emitters are the two window-gated single-target
  // commands, each behind the production-endpoint and provenance checks.
  assert.equal(mainSource.match(/emit_ordered_predeploy_transaction 'COMMIT'/g)?.length, 1)
  for (const command of ['apply-predeploy-one', 'apply-single-file']) {
    const body = mainSource.slice(mainSource.indexOf(`    ${command})\n`))
    const section = body.slice(0, body.indexOf('\n      ;;'))
    assert.match(section, /require_production_project_ref/)
    assert.match(section, /require_session_connection/)
    assert.match(section, /require_live_origin_main/)
    assert.match(section, /\| run_sql_stream/)
  }
})

test('single predeploy preview is Git-object-bound, offline and serialized before BEGIN', () => {
  assert.match(
    source,
    /require_predeploy_target\(\)[\s\S]*PREDEPLOY_MIGRATIONS\[@\][\s\S]*not in the ordered candidate manifest/
  )
  assert.doesNotMatch(source, /INDEPENDENT_PREDEPLOY_MIGRATIONS/)
  assert.match(
    source,
    /ROOT="\$\(cd "\$\(dirname "\$\{BASH_SOURCE\[0\]\}"\)\/\.\.\/\.\." && pwd\)"/
  )
  assert.doesNotMatch(source, /ROOT="\$\(git rev-parse --show-toplevel\)"/)
  assert.match(source, /git -C "\$ROOT" ls-files --error-unmatch/)
  assert.match(source, /status --porcelain=v1 --untracked-files=all/)
  assert.match(source, /ls-remote --exit-code origin refs\/heads\/main/)
  assert.match(source, /rev-parse --verify HEAD/)
  assert.match(source, /rev-parse --verify refs\/remotes\/origin\/main/)
  assert.match(
    source,
    /snapshot_ordered_predeploy_manifest\(\)[\s\S]*git -C "\$ROOT" show[\s\S]*"\$ORDERED_PREDEPLOY_RELEASE_SHA:\$relative_path"/
  )
  assert.match(source, /migration_body_sha256\(\)[\s\S]*\.sha256-\$migration/)
  assert.match(source, /PRODUCTION_PROJECT_REF='iknktzifjdyujdccyhsv'/)
  assert.match(source, /aws-0-us-west-2\.pooler\.supabase\.com/)
  assert.match(source, /sslModes\.length === 1 && sslModes\[0\] === 'verify-full'/)
  assert.match(
    source,
    /prepare_ordered_predeploy_preview_target\(\)[\s\S]*ORDERED_PREDEPLOY_PREREQUISITES[\s\S]*validate_transactional_migration_file/
  )
  assert.match(
    source,
    /emit_ordered_predeploy_transaction\(\)[\s\S]*pg_advisory_lock[\s\S]*"\$begin_statement"[\s\S]*LOCK TABLE supabase_migrations\.schema_migrations[\s\S]*IN SHARE ROW EXCLUSIVE MODE[\s\S]*emit_ledger_exact_preflight[\s\S]*emit_migration "\$target"/
  )
  assert.match(
    source,
    /dry-run-predeploy-one \| render-predeploy-one\)[\s\S]*prepare_ordered_predeploy_artifacts "\$migration"[\s\S]*prepare_ordered_predeploy_preview_target "\$migration"[\s\S]*require_live_origin_main[\s\S]*emit_ordered_predeploy_transaction 'ROLLBACK' "\$migration"/
  )
  assert.match(source, /IF NOT pg_catalog\.pg_advisory_unlock/)
  assert.match(source, /ordered predeploy advisory unlock failed/)
  assert.match(source, /BASH_SOURCE\[0\].*==.*\$0/)
  const renderCase = /dry-run-predeploy-one \| render-predeploy-one\)([\s\S]*?)\n\s*;;/.exec(
    source
  )?.[1]
  assert.ok(renderCase)
  assert.doesNotMatch(renderCase, /psql_with_database|run_sql_stream|ledger_state/)
})

test('production endpoint allowlist requires the exact project session URL and verified TLS', () => {
  const script = resolve(ROOT, 'scripts/maintenance/apply-launch-migrations.sh')
  const invoke = (databaseUrl) =>
    spawnSync('bash', ['-c', 'source "$1"; require_production_project_ref', 'bash', script], {
      cwd: tmpdir(),
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: databaseUrl },
    })
  const project = 'iknktzifjdyujdccyhsv'
  const direct =
    `postgresql://postgres:allowlist-secret@db.${project}.supabase.co:5432/postgres` +
    '?sslmode=verify-full'
  const pooler =
    `postgresql://postgres.${project}:allowlist-secret@` +
    'aws-0-us-west-2.pooler.supabase.com:5432/postgres?sslmode=verify-full'

  for (const accepted of [direct, pooler]) {
    const result = invoke(accepted)
    assert.equal(result.status, 0, result.stderr)
  }

  for (const rejected of [
    direct.replace('?sslmode=verify-full', ''),
    direct.replace('verify-full', 'require'),
    direct.replace('verify-full', 'verify-ca'),
    `${direct}&sslmode=verify-full`,
    `${direct}&application_name=unapproved`,
    direct.replace(':5432/', '/'),
    direct.replace(`db.${project}`, 'db.wrongprojectref.supabase.co'),
    direct.replace('postgres:allowlist-secret', `postgres.${project}:allowlist-secret`),
    direct.replace('/postgres?', '/arena?'),
    direct.replace(':5432/', ':6543/'),
    pooler.replace('aws-0-us-west-2', 'aws-0-us-west-1'),
    pooler.replace(`postgres.${project}:`, 'postgres:'),
    pooler.replace(`postgres.${project}:`, `postgres.${project}.extra:`),
    pooler.replace('aws-0-us-west-2.pooler.supabase.com', 'evil.pooler.supabase.com'),
  ]) {
    const result = invoke(rejected)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /requires the exact production session endpoint/)
    assert.doesNotMatch(result.stderr, /allowlist-secret|postgresql:|supabase\.com/)
  }
})

test('write-shaped commands exit 2 before any git or psql access', () => {
  const directory = mkdtempSync(resolve(tmpdir(), 'arena-disabled-migration-commands-'))
  const fakePsql = resolve(directory, 'psql')
  const psqlCalls = resolve(directory, 'psql-calls')
  const gitCalls = resolve(directory, 'git-calls')
  const script = resolve(ROOT, 'scripts/maintenance/apply-launch-migrations.sh')
  try {
    writeFakeCleanReleaseGit(directory)
    writeFileSync(
      fakePsql,
      '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$FAKE_PSQL_CALLS"\nexit 99\n'
    )
    chmodSync(fakePsql, 0o755)
    const baseOptions = {
      cwd: directory,
      encoding: 'utf8',
      env: {
        ...process.env,
        ...cleanReleaseEnvironment(directory),
        DATABASE_URL: 'not-a-database-url',
        FAKE_GIT_CALLS: gitCalls,
        FAKE_PSQL_CALLS: psqlCalls,
      },
    }
    const commands = [
      ['apply-concurrent-recovery'],
      ['apply-predeploy'],
      // Without the window attestation these two stop before git or psql too.
      ['apply-predeploy-one', '20260716111600_atomic_group_application_review.sql'],
      ['apply-single-file', '20261111194845_fix_gmx_source_contract_current_population.sql'],
      ['apply-postdeploy'],
      ['apply-recovery'],
      ['dry-run-all'],
      ['dry-run-recovery'],
    ]

    for (const args of commands) {
      rmSync(gitCalls, { force: true })
      rmSync(psqlCalls, { force: true })
      const result = spawnSync('bash', [script, ...args], baseOptions)
      assert.equal(result.status, 2, result.stderr)
      if (args[0] === 'apply-predeploy-one' || args[0] === 'apply-single-file') {
        // No ARENA_LAUNCH_WINDOW_CONFIRM in this environment: the window gate
        // refuses before any environment parsing, git or psql.
        assert.match(result.stderr, /requires an owner-opened launch window/)
      } else if (args[0].startsWith('apply-')) {
        assert.match(result.stderr, /disabled by ADR-023/)
      } else {
        assert.match(result.stderr, /not a side-effect-free dry run/)
      }
      assert.equal(existsSync(gitCalls), false, `${args[0]} reached git`)
      assert.equal(existsSync(psqlCalls), false, `${args[0]} reached psql`)
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('single predeploy render ignores clean-worktree simulation and uses one Git snapshot', () => {
  const directory = mkdtempSync(resolve(tmpdir(), 'arena-single-predeploy-render-'))
  const fakePsql = resolve(directory, 'psql')
  const psqlCalls = resolve(directory, 'psql-calls')
  const gitCalls = resolve(directory, 'git-calls')
  const script = resolve(ROOT, 'scripts/maintenance/apply-launch-migrations.sh')
  const target = '20260718123000_shadow_sources_without_roi_basis.sql'
  const targetPath = `supabase/migrations/${target}`
  const version = target.split('_')[0]
  const gitObjectBody = [
    'BEGIN;',
    'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;',
    "SELECT 'verified-git-object-snapshot'::text;",
    'COMMIT;',
    '',
  ].join('\n')
  const objectHash = createHash('sha256').update(gitObjectBody).digest('hex')
  const worktreeHash = migrationBodySha(target)
  // The fake status stays clean, as it would for an assume-unchanged path, while
  // the verified commit object deliberately differs from the mutable worktree.
  assert.notEqual(objectHash, worktreeHash)

  try {
    writeFakeCleanReleaseGit(directory)
    writeFileSync(
      fakePsql,
      '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$FAKE_PSQL_CALLS"\nexit 99\n'
    )
    chmodSync(fakePsql, 0o755)
    const inheritedEnvironment = { ...process.env }
    delete inheritedEnvironment.DATABASE_URL
    const baseOptions = {
      cwd: directory,
      encoding: 'utf8',
      env: {
        ...inheritedEnvironment,
        ...cleanReleaseEnvironment(directory),
        FAKE_GIT_CALLS: gitCalls,
        FAKE_GIT_TARGET_PATH: targetPath,
        FAKE_GIT_TARGET_BODY: gitObjectBody,
        FAKE_PSQL_CALLS: psqlCalls,
      },
    }

    for (const command of ['dry-run-predeploy-one', 'render-predeploy-one']) {
      rmSync(gitCalls, { force: true })
      rmSync(psqlCalls, { force: true })
      const result = spawnSync('bash', [script, command, target], baseOptions)
      assert.equal(result.status, 0, result.stderr)
      assert.equal(existsSync(psqlCalls), false, `${command} reached psql`)
      assert.equal(
        result.stdout.split('\n')[0],
        `\\echo VERIFIED_RELEASE ${baseOptions.env.FAKE_GIT_HEAD}`
      )
      assert.equal(result.stdout.match(/^\\echo APPLY /gm)?.length, 1)
      assert.match(result.stdout, /^BEGIN ISOLATION LEVEL REPEATABLE READ;$/m)
      assert.match(result.stdout, /SELECT 'verified-git-object-snapshot'::text;/)
      assert.match(result.stdout, new RegExp(`codex:${version}:${objectHash}`))
      assert.doesNotMatch(result.stdout, new RegExp(`codex:${version}:${worktreeHash}`))
      assert.match(result.stdout, /^ROLLBACK;$/m)

      const ledgerTag = `$arena_ledger_body_${version}$`
      const applyStart = result.stdout.indexOf(`\\echo APPLY ${target}`)
      const executionBody = result.stdout.indexOf(
        "SELECT 'verified-git-object-snapshot'::text;",
        applyStart
      )
      const ledgerStart = result.stdout.indexOf(`ARRAY[${ledgerTag}`)
      const ledgerEnd = result.stdout.indexOf(`${ledgerTag}]::text[]`, ledgerStart)
      assert.notEqual(applyStart, -1)
      assert.notEqual(executionBody, -1)
      assert.notEqual(ledgerStart, -1)
      assert.notEqual(ledgerEnd, -1)
      assert.ok(executionBody < ledgerStart)
      const ledgerBody = result.stdout.slice(ledgerStart + `ARRAY[${ledgerTag}`.length, ledgerEnd)
      assert.equal(ledgerBody, gitObjectBody)

      const calls = readFileSync(gitCalls, 'utf8')
      assert.match(
        calls,
        new RegExp(
          `-C ${ROOT.replaceAll('/', '\\/')} show ${baseOptions.env.FAKE_GIT_HEAD}:${targetPath}`
        )
      )
      assert.equal(calls.match(/ls-remote --exit-code origin refs\/heads\/main/g)?.length, 2)
      assert.doesNotMatch(calls, /rev-parse --show-toplevel/)
    }

    rmSync(gitCalls, { force: true })
    rmSync(psqlCalls, { force: true })
    const outsideManifest = spawnSync(
      'bash',
      [script, 'render-predeploy-one', '20260721000000_not_a_manifest_migration.sql'],
      baseOptions
    )
    assert.equal(outsideManifest.status, 2)
    assert.match(outsideManifest.stderr, /not in the ordered candidate manifest/)
    assert.equal(existsSync(gitCalls), false)
    assert.equal(existsSync(psqlCalls), false)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('single predeploy rejects untrusted release provenance before rendering', () => {
  const directory = mkdtempSync(resolve(tmpdir(), 'arena-single-provenance-'))
  const fakePsql = resolve(directory, 'psql')
  const psqlCalls = resolve(directory, 'psql-calls')
  const gitCalls = resolve(directory, 'git-calls')
  const script = resolve(ROOT, 'scripts/maintenance/apply-launch-migrations.sh')
  const target = '20260716111600_atomic_group_application_review.sql'
  try {
    writeFakeCleanReleaseGit(directory)
    writeFileSync(
      fakePsql,
      '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$FAKE_PSQL_CALLS"\nexit 99\n'
    )
    chmodSync(fakePsql, 0o755)
    const baseOptions = {
      cwd: directory,
      encoding: 'utf8',
      env: {
        ...process.env,
        ...cleanReleaseEnvironment(directory),
        FAKE_GIT_CALLS: gitCalls,
        FAKE_PSQL_CALLS: psqlCalls,
      },
    }
    const cases = [
      [{ FAKE_GIT_TRACKED: 'false' }, /must be tracked by git/],
      [{ FAKE_GIT_DIRTY: ' M changed.sql' }, /requires a clean worktree/],
      [{ FAKE_GIT_DIRTY: '?? untracked.sql' }, /requires a clean worktree/],
      [{ FAKE_GIT_ORIGIN_MAIN: 'different-sha' }, /HEAD to equal the pushed origin\/main SHA/],
      [
        { FAKE_GIT_LIVE_MAIN: '2222222222222222222222222222222222222222' },
        /release no longer equals the live pushed origin\/main SHA/,
      ],
      [{ FAKE_GIT_REMOTE_AVAILABLE: 'false' }, /could not verify the live origin\/main SHA/],
      [
        { FAKE_GIT_HEAD: 'not-a-release-sha', FAKE_GIT_ORIGIN_MAIN: 'not-a-release-sha' },
        /no verified release SHA/,
      ],
    ]
    for (const [environment, message] of cases) {
      rmSync(gitCalls, { force: true })
      rmSync(psqlCalls, { force: true })
      const result = spawnSync('bash', [script, 'render-predeploy-one', target], {
        ...baseOptions,
        env: { ...baseOptions.env, ...environment },
      })
      assert.equal(result.status, 1, result.stderr)
      assert.match(result.stderr, message)
      assert.equal(existsSync(psqlCalls), false)
      const calls = readFileSync(gitCalls, 'utf8')
      assert.match(calls, new RegExp(`^-C ${ROOT.replaceAll('/', '\\/')} `, 'm'))
      assert.doesNotMatch(calls, / show /)
      assert.doesNotMatch(calls, /rev-parse --show-toplevel/)
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('keeps the database credential out of psql process arguments', () => {
  assert.match(source, /psql_with_database\(\)[\s\S]*psql-from-database-url\.mjs" "\$@"/)
  assert.doesNotMatch(source, /psql\s+"\$DATABASE_URL"/)
  assert.equal(source.match(/\bpsql_with_database\b/g)?.length, 4)

  const directory = mkdtempSync(resolve(tmpdir(), 'arena-migration-psql-'))
  try {
    const fakePsql = resolve(directory, 'psql')
    const argsPath = resolve(directory, 'args')
    const environmentPath = resolve(directory, 'environment')
    writeFileSync(
      fakePsql,
      [
        '#!/usr/bin/env bash',
        'printf "%s\\n" "$@" > "$FAKE_PSQL_ARGS"',
        'printf "%s\\n" \\',
        '  "$PGHOST" "$PGPORT" "$PGDATABASE" "$PGUSER" "$PGPASSWORD" \\',
        '  "$PGSSLMODE" "$PGAPPNAME" "${DATABASE_URL-unset}" \\',
        '  "${PGSERVICE-unset}" "${PGPASSFILE-unset}" "${PGHOSTADDR-unset}" \\',
        '  > "$FAKE_PSQL_ENVIRONMENT"',
        'cat >/dev/null',
        '',
      ].join('\n')
    )
    chmodSync(fakePsql, 0o755)
    const databaseUrl =
      'postgresql://runner%40team:argv%2Dsecret@db.example.test:5433/' +
      'arena%2Dprod?application_name=launch%20runner'
    const result = spawnSync(
      'bash',
      [resolve(ROOT, 'scripts/maintenance/apply-launch-migrations.sh'), 'status'],
      {
        cwd: ROOT,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${directory}:${process.env.PATH}`,
          DATABASE_URL: databaseUrl,
          FAKE_PSQL_ARGS: argsPath,
          FAKE_PSQL_ENVIRONMENT: environmentPath,
          PGSERVICE: 'must-not-survive',
          PGPASSFILE: '/must/not/survive',
          PGHOSTADDR: '192.0.2.1',
        },
      }
    )

    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(readFileSync(environmentPath, 'utf8').trimEnd().split('\n'), [
      'db.example.test',
      '5433',
      'arena-prod',
      'runner@team',
      'argv-secret',
      'require',
      'launch runner',
      'unset',
      'unset',
      'unset',
      'unset',
    ])
    assert.doesNotMatch(readFileSync(argsPath, 'utf8'), /argv-secret|postgresql:\/\//)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('database URL parser fails closed on unsupported or duplicate libpq options', () => {
  const helper = resolve(ROOT, 'scripts/maintenance/psql-from-database-url.mjs')
  for (const databaseUrl of [
    'postgresql://runner:secret@db.example.test:5432/arena?unknown=value',
    'postgresql://runner:secret@db.example.test:5432/arena?sslmode=require&sslmode=verify-full',
  ]) {
    const result = spawnSync(process.execPath, [helper, '--version'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: databaseUrl },
    })
    assert.equal(result.status, 2)
    assert.match(result.stderr, /psql connection configuration error/)
    assert.doesNotMatch(result.stderr, /runner|secret|db\.example|postgresql/)
  }
})

test('session-pooler guard is bound to the parsed URL and ignores ambient libpq values', () => {
  const helper = resolve(ROOT, 'scripts/maintenance/psql-from-database-url.mjs')
  const result = spawnSync(process.execPath, [helper, '--check-session-connection'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      DATABASE_URL: 'postgresql://runner:secret@db.example.test:6543/arena',
      PGPORT: '5432',
      PGSERVICE: 'bypass-attempt',
    },
  })
  assert.equal(result.status, 2)
  assert.match(result.stderr, /refuses transaction-pooler port 6543/)
  assert.doesNotMatch(result.stderr, /runner|secret|db\.example|postgresql/)

  const accepted = spawnSync(process.execPath, [helper, '--check-session-connection'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      DATABASE_URL: 'postgresql://runner:secret@db.example.test:5432/arena',
      PGPORT: '6543',
    },
  })
  assert.equal(accepted.status, 0, accepted.stderr)
})

test('recovery emitters remain internal while every public recovery path is disabled', () => {
  assert.match(source, /validate_concurrent_migration_file/)
  assert.match(source, /CREATE INDEX CONCURRENTLY/)
  assert.match(
    source,
    /apply-concurrent-recovery \| apply-predeploy \| apply-postdeploy \| apply-recovery\)[\s\S]*exit 2/
  )
  assert.match(source, /dry-run-all \| dry-run-recovery\)[\s\S]*exit 2/)
})

test('status makes intentionally quarantined and superseded migrations explicit', () => {
  assert.match(
    source,
    /phase in predeploy single-file postdeploy concurrent-recovery recovery quarantined superseded/
  )
  assert.match(source, /quarantined-unapplied/)
  assert.match(source, /quarantined-exact-forward-repair-required/)
  assert.match(source, /quarantined-drift/)
  assert.match(source, /'superseded-by-' \|\| target\.superseder/)
  assert.match(source, /replacement\.version = target\.superseder/)
  assert.match(source, /missing-superseder/)
  assert.match(source, /THEN 'exact'/)
  assert.match(source, /ELSE 'drift'/)
})

test('every superseded migration names a superseder and forward replacements take its slot', () => {
  const predeploy = migrationArray('PREDEPLOY_MIGRATIONS')
  const postdeploy = migrationArray('POSTDEPLOY_MIGRATIONS')
  const superseded = migrationArray('SUPERSEDED_MIGRATIONS')
  const singleFile = migrationArray('ADR023_SINGLE_FILE_MIGRATIONS')
  const ordered = [...predeploy, ...postdeploy, ...singleFile]
  // Superseders that are not ordered launch files: a separately applied repo
  // migration, and the production ledger version that already holds 001418.
  const external = new Map([
    ['20260716104500_collection_read_write_boundaries.sql', '20260717230000'],
    ['20260808001418_atomic_group_channel_settings_update.sql', '20260808071456'],
    // Applied through the ADR-023 MCP channel; the ledger holds the apply time.
    ['20261113104533_trader_follows_hard_cap_lock.sql', '20261113233535'],
    ['20261113151848_sync_user_profile_email_from_auth.sql', '20261113233625'],
    ['20261113151849_auth_user_has_password_rpc.sql', '20261113233643'],
  ])
  const script = resolve(ROOT, 'scripts/maintenance/apply-launch-migrations.sh')
  for (const migration of superseded) {
    const result = spawnSync(
      'bash',
      ['-c', 'source "$1"; superseder_version "$2"', 'bash', script, migration],
      { cwd: ROOT, encoding: 'utf8' }
    )
    assert.equal(result.status, 0, `${migration}: ${result.stderr}`)
    const superseder = result.stdout
    assert.match(superseder, /^\d{14}$/)
    assert.ok(!ordered.includes(migration), `${migration} must not be replayed`)
    if (external.has(migration)) {
      assert.equal(superseder, external.get(migration))
      continue
    }
    const replacement = ordered.filter((file) => file.startsWith(`${superseder}_`))
    assert.equal(replacement.length, 1, `${migration} superseder ${superseder} is not ordered`)
    const body = readFileSync(resolve(ROOT, 'supabase/migrations', replacement[0]), 'utf8')
    assert.ok(body.includes(migration.slice(0, 14)), `${replacement[0]} must cite ${migration}`)
  }
  const unknown = spawnSync(
    'bash',
    ['-c', 'source "$1"; superseder_version 20990101000000_unknown.sql', 'bash', script],
    { cwd: ROOT, encoding: 'utf8' }
  )
  assert.equal(unknown.status, 1)
  assert.match(unknown.stderr, /superseded migration has no superseder/)

  // Forward replacements and inserts run where the rehearsal ran them.
  const before = (a, b) => assert.ok(predeploy.indexOf(a) < predeploy.indexOf(b), `${a} < ${b}`)
  assert.equal(
    predeploy[predeploy.indexOf('20260722053000_binance_spot_metric_source_contract.sql') - 1],
    '20261111191927_binance_spot_contract_registration_serving_hold.sql'
  )
  assert.equal(
    predeploy[predeploy.indexOf('20260722053000_binance_spot_metric_source_contract.sql') + 1],
    '20261111191928_binance_spot_contract_registration_serving_restore.sql'
  )
  assert.equal(
    predeploy[predeploy.indexOf('20260725016500_leaderboard_rank_persisted_codec.sql') - 1],
    '20261111140053_leaderboard_ranks_codec_layout_rebuild.sql'
  )
  before(
    '20260725017000_leaderboard_rank_typed_batch_contract.sql',
    '20261111185914_normalize_leaderboard_rank_max_drawdown_prod_constraint.sql'
  )
  before(
    '20261111185914_normalize_leaderboard_rank_max_drawdown_prod_constraint.sql',
    '20260725017500_leaderboard_rank_generation_atomic_batch_writer.sql'
  )
  before(
    '20260817000000_finalize_trader_alert_delivery_epoch_fence.sql',
    '20261111132444_rank_history_service_only_acl_hosted_role_graph.sql'
  )
  before(
    '20261111132450_legacy_raw_metric_publication_isolation_hosted_role_graph.sql',
    '20260817134214_quarantine_legacy_platform_stats_rpc.sql'
  )
  // 014105 rewrites the v4/v5 scorers and manifest encoders; every migration
  // whose pre/postflight pins their old prosrc digests must run before it.
  for (const pinned of [
    '20260722041000_pure_arena_score_v4_scorer.sql',
    '20260722051000_leaderboard_score_input_manifest_contract.sql',
    '20260722052000_leaderboard_score_input_manifest_rank_eligible_pnl.sql',
    '20260725017500_leaderboard_rank_generation_atomic_batch_writer.sql',
    '20260729015000_leaderboard_rank_generation_attested_batch_writer.sql',
    '20260729061533_leaderboard_rank_generation_staging_only_writer.sql',
    '20260729070000_pure_arena_score_v5_zero_metric_scorer.sql',
    '20260729070500_leaderboard_score_input_manifest_v2.sql',
    '20260729071000_leaderboard_metric_trust_projection_v2.sql',
  ]) {
    before(pinned, '20261113014105_arena_score_unknown_trades_confidence.sql')
  }
  before(
    '20261113014105_arena_score_unknown_trades_confidence.sql',
    '20261114101514_arena_score_true_zero_trades_confidence.sql'
  )
  // The scoring-definition change and the follow cap are predeploy, never
  // postdeploy: the pre-change application stays correct under both.
  assert.ok(!postdeploy.includes('20261113014105_arena_score_unknown_trades_confidence.sql'))
  assert.ok(!postdeploy.includes('20261114101514_arena_score_true_zero_trades_confidence.sql'))
  assert.ok(!postdeploy.includes('20261113104533_trader_follows_hard_cap_lock.sql'))
  // 192134 allowlists raw-object guards that later predeploy files install.
  assert.equal(
    postdeploy.at(-1),
    '20261111192134_tier_a_execution_claim_enforcement_later_raw_guards.sql'
  )
})

test('ADR-023 single-file migrations are classified, never emitted, and their slots are documented', () => {
  const singleFile = migrationArray('ADR023_SINGLE_FILE_MIGRATIONS')
  const predeploy = migrationArray('PREDEPLOY_MIGRATIONS')
  const emitted = [
    ...predeploy,
    ...migrationArray('POSTDEPLOY_MIGRATIONS'),
    ...migrationArray('CONCURRENT_RECOVERY_MIGRATIONS'),
    ...migrationArray('RECOVERY_MIGRATIONS'),
  ]
  for (const migration of singleFile) {
    assert.ok(!emitted.includes(migration), `${migration} must not be in an emitted phase`)
    const rendered = spawnSync(
      'bash',
      [
        resolve(ROOT, 'scripts/maintenance/apply-launch-migrations.sh'),
        'render-predeploy-one',
        migration,
      ],
      { cwd: ROOT, encoding: 'utf8' }
    )
    assert.equal(rendered.status, 2, rendered.stderr)
    assert.match(rendered.stderr, /not in the ordered candidate manifest/)
  }
  // 052000 (predeploy) only accepts the copier aggregate body 134937 installs,
  // so the single-file slot sits between token retirement and 052000.
  assert.ok(
    readFileSync(
      resolve(ROOT, 'supabase/migrations/20261111134937_record_provenance_clocks_prod_reader.sql'),
      'utf8'
    ).includes('32879cff833594969c2cf3c09b7fdea921a624338b03b2c9c4f717f8bfbf7cf4') &&
      readFileSync(
        resolve(
          ROOT,
          'supabase/migrations/20260804052000_fail_closed_unbound_copier_aggregates.sql'
        ),
        'utf8'
      ).includes('32879cff833594969c2cf3c09b7fdea921a624338b03b2c9c4f717f8bfbf7cf4')
  )
  assert.ok(
    predeploy.indexOf('20261111133300_retire_legacy_token_rankings_cron_api.sql') <
      predeploy.indexOf('20260804052000_fail_closed_unbound_copier_aggregates.sql')
  )
  const checklist = readFileSync(resolve(ROOT, 'docs/LAUNCH_CHECKLIST.md'), 'utf8')
  for (const anchor of [
    '`20261111194845_fix_gmx_source_contract_current_population.sql`',
    '`20260715232500_quarantine_gmx_mixed_pnl.sql`',
    '`20261111134937_record_provenance_clocks_prod_reader.sql`',
    '`20260803100000_record_surface_publication_substrate.sql`',
    '`20260803101000_verified_position_history_publication_writer.sql`',
    '`20261111133300_retire_legacy_token_rankings_cron_api.sql`',
    '`20260804052000_fail_closed_unbound_copier_aggregates.sql`',
    '`20261115142045_clean_derived_formal_win_rate_scoped_probe.sql`',
  ]) {
    assert.ok(checklist.includes(anchor), `LAUNCH_CHECKLIST.md must place ${anchor}`)
  }
  assert.doesNotMatch(checklist, /17 个迁移都不在清单里/)
})

test('the single-file channel runs the record chain, then the five identity files in V1 order', () => {
  const channel = migrationArray('SINGLE_FILE_CHANNEL_MIGRATIONS')
  assert.deepEqual(channel, [
    '20261111194845_fix_gmx_source_contract_current_population.sql',
    '20260715232500_quarantine_gmx_mixed_pnl.sql',
    '20261111134937_record_provenance_clocks_prod_reader.sql',
    '20260803100000_record_surface_publication_substrate.sql',
    '20260803101000_verified_position_history_publication_writer.sql',
    // Found missing in production 2026-11-30 (#432). Order fixed by
    // V1_EXECUTION_STATUS_2026-08-03.md: activation -> authorization ->
    // Portfolio retirement -> Claim Phase A -> smoke -> Claim Phase B.
    '20260803211000_b2c_activation_v2.sql',
    '20260803211500_trader_authorizations_server_only.sql',
    '20260803212000_legacy_portfolios_v1_retirement.sql',
    '20260803213000_trader_claim_v2_rpcs.sql',
    '20260803214000_trader_claim_v2_cutover.sql',
  ])
  // None of the five may also sit in an emitted or replay-refused phase.
  const elsewhere = [
    'PREDEPLOY_MIGRATIONS',
    'POSTDEPLOY_MIGRATIONS',
    'ADR023_SINGLE_FILE_MIGRATIONS',
    'CONCURRENT_RECOVERY_MIGRATIONS',
    'RECOVERY_MIGRATIONS',
    'QUARANTINED_PREDEPLOY_MIGRATIONS',
    'SUPERSEDED_MIGRATIONS',
  ].flatMap(migrationArray)
  for (const migration of channel.slice(5)) {
    assert.ok(!elsewhere.includes(migration), `${migration} must be single-file only`)
  }
  // Phase B refuses to run without Phase A's objects.
  assert.match(
    readFileSync(
      resolve(ROOT, 'supabase/migrations/20260803214000_trader_claim_v2_cutover.sql'),
      'utf8'
    ),
    /phase-A, activation, and legacy RPCs must exist before the V2 cutoff/
  )
  const checklist = readFileSync(resolve(ROOT, 'docs/LAUNCH_CHECKLIST.md'), 'utf8')
  for (const migration of channel.slice(5)) {
    assert.ok(checklist.includes(`\`${migration}\``), `LAUNCH_CHECKLIST.md must place ${migration}`)
  }
})

test('apply-single-file refuses a channel entry whose predecessor is not in the ledger', () => {
  const script = resolve(ROOT, 'scripts/maintenance/apply-launch-migrations.sh')
  const run = (fn, migration) =>
    spawnSync('bash', ['-c', `source "$1"; ${fn} "$2"`, 'bash', script, migration], {
      cwd: ROOT,
      encoding: 'utf8',
    })
  const channel = migrationArray('SINGLE_FILE_CHANNEL_MIGRATIONS')
  const heads = migrationArray('ADR023_SINGLE_FILE_MIGRATIONS')
  for (const [index, migration] of channel.entries()) {
    const result = run('single_file_predecessor', migration)
    assert.equal(result.status, 0, result.stderr)
    const expected = heads.includes(migration) ? '' : channel[index - 1]
    assert.equal(result.stdout, expected, migration)
  }
  // Postdeploy targets are ordered by their own phase.
  const postdeploy = migrationArray('POSTDEPLOY_MIGRATIONS')
  assert.equal(run('single_file_predecessor', postdeploy[0]).stdout, '')
  assert.equal(run('emit_single_file_predecessor_preflight', postdeploy[0]).stdout, '')

  const phaseB = run(
    'emit_single_file_predecessor_preflight',
    '20260803214000_trader_claim_v2_cutover.sql'
  )
  assert.equal(phaseB.status, 0, phaseB.stderr)
  assert.match(phaseB.stdout, /WHERE version = '20260803213000' OR name = 'trader_claim_v2_rpcs'/)
  assert.match(
    phaseB.stdout,
    /RAISE EXCEPTION 'single-file predecessor is not in the ledger: 20260803213000_trader_claim_v2_rpcs\.sql'/
  )
  const activation = run(
    'emit_single_file_predecessor_preflight',
    '20260803211000_b2c_activation_v2.sql'
  )
  assert.match(activation.stdout, /WHERE version = '20260803101000'/)

  // The guard runs inside the transaction, after the ledger lock and before
  // the body.
  const emitter = source.slice(
    source.indexOf('emit_single_file_transaction() {'),
    source.indexOf(
      '}',
      source.indexOf(
        'emit_migration "$migration"',
        source.indexOf('emit_single_file_transaction() {')
      )
    )
  )
  assert.ok(
    emitter.indexOf('IN SHARE ROW EXCLUSIVE MODE') <
      emitter.indexOf('emit_single_file_predecessor_preflight "$migration"') &&
      emitter.indexOf('emit_single_file_predecessor_preflight "$migration"') <
        emitter.indexOf('emit_migration "$migration"')
  )
})

test('a manifest migration may carry one outer BEGIN/COMMIT or none, never a lone one', () => {
  const source = readFileSync(
    resolve(ROOT, 'scripts/maintenance/apply-launch-migrations.sh'),
    'utf8'
  )
  assert.match(source, /"\$begin_count" == "0" && "\$commit_count" == "0"/)
  // The 2026-11-14 rehearsal stopped here: this predeploy file has no
  // transaction statements at all, and the runner refused to render it.
  for (const migration of migrationArray('PREDEPLOY_MIGRATIONS')) {
    const body = readFileSync(resolve(ROOT, 'supabase/migrations', migration), 'utf8')
    const begins = (body.match(/^BEGIN;$/gm) ?? []).length
    const commits = (body.match(/^COMMIT;$/gm) ?? []).length
    assert.ok(
      (begins === 1 && commits === 1) || (begins === 0 && commits === 0),
      `${migration} has ${begins} BEGIN / ${commits} COMMIT`
    )
  }
  const bare = readFileSync(
    resolve(
      ROOT,
      'supabase/migrations/20261013094743_retire_v2_partition_cron_extend_arena_partitions.sql'
    ),
    'utf8'
  )
  assert.doesNotMatch(bare, /^(BEGIN|COMMIT);$/m)
})
