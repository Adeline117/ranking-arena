/**
 * Whether a sealed rank-history publication exists for the trader page.
 *
 * The history endpoint returns a quarantined empty projection
 * (historical_metric_publication_unavailable), so the 30-day score sparkline
 * has nothing to draw. While this is false the header does not mount the
 * sparkline at all, and the component itself makes no request. Flip it to
 * true to restore both.
 */
export const RANK_HISTORY_PUBLICATION_AVAILABLE = false
