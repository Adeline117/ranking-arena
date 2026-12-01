/** Canonical base URL for the site. Uses env var with hardcoded fallback. */
export const BASE_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://www.arenafi.org'

/**
 * Public support mailbox shown in the footer, legal pages and support copy (#695).
 * Keep i18n copy that
 * embeds the address in sync with this value.
 * 2026-11-30 owner: support@arenafi.org could not receive mail, so the public
 * contact reverts to the owner mailbox (#783).
 */
export const SUPPORT_EMAIL = 'adelinewen1107@outlook.com'
