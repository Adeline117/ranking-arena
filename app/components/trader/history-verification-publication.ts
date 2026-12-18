/**
 * Whether the trader page shows the one-line "historical data is still being
 * verified" marker (HistoryVerificationNotice).
 *
 * The historical charts and stat blocks the marker stood in for were removed
 * from the page in #1532, so the line now announces an absence on every
 * trader page. It is off for the first public launch (phase 4A, #1594): the
 * Overview and Stats tabs simply omit it, and an empty Portfolio tab shows its
 * ordinary empty state. Set it back to true to restore the marker.
 */
export const HISTORY_VERIFICATION_NOTICE_PUBLISHED = false
