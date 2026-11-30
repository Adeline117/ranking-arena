/** Canonical base URL for the site. Uses env var with hardcoded fallback. */
export const BASE_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://www.arenafi.org'

/**
 * Public support mailbox shown in the footer, legal pages and support copy (#695).
 * Uses the site domain instead of a personal address. Keep i18n copy that
 * embeds the address in sync with this value.
 */
export const SUPPORT_EMAIL = 'support@arenafi.org'
