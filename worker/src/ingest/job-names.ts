export const INGEST_JOB = {
  /** Tier A: full leaderboard crawl, all native TFs for one source. */
  TIER_A: 'tiera:leaderboard',
  /** Tier B: deep-profile crawl of topN for one source. */
  TIER_B: 'tierb:profiles',
  /** Tier B-S: slow series backfill for ranked traders beyond topN (spec §13.1). */
  TIER_B_SERIES: 'tierb:series',
  /** Tier C: on-demand single profile surface (priority 1, from Vercel). */
  TIER_C: 'tierc:profile',
  /** Tier D: open positions for top-100 of one source. */
  TIER_D: 'tierd:positions',
  /** Derived boards synthesis (MEXC/BTCC, spec §1.1-C). */
  DERIVE_BOARDS: 'derive:boards',
  /** Bounded avatar mirror for traders on the published boards (#951). */
  AVATAR_MIRROR: 'maint:avatar-mirror',
  /** Partitions + RAW cleanup + downsample + retention. */
  MAINTENANCE: 'maint:housekeeping',
  /** Freshness SLA sentinel (spec §5.4). */
  FRESHNESS: 'maint:freshness',
  /** Daily digest of non-paging alerts (spec §15). */
  DAILY_DIGEST: 'maint:daily-digest',
  /** Hard-delete accounts past their 30-day deletion grace period (#431). */
  ACCOUNT_PURGE: 'maint:account-purge',
  /** Fetch crypto RSS feeds into flash_news (homepage NewsFlash, #955 R-05). */
  FLASH_NEWS: 'maint:flash-news',
  /** Mark expired gifted (non-Stripe) Pro rows as expired (#955 D-02). */
  GRANT_EXPIRY: 'maint:grant-expiry',
  /** On-chain recompute of top-N web3 wallet profile detail (Phase A). */
  ONCHAIN_ENRICH: 'maint:onchain-enrich',
  /** First-party sync of a claimed trader's own account (认领 P1). */
  FIRST_PARTY: 'firstparty:sync',
  /** Clear expired temporary bans and group mutes (#955 D-09). */
  MODERATION_EXPIRY: 'maint:moderation-expiry',
} as const
