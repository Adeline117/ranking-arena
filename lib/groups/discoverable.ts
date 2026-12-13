/**
 * The one definition of "a group that may be suggested to someone who is not
 * a member": not dissolved, and open to join or to apply.
 *
 * Every discovery read (directory, recommendations, related groups, sitemap,
 * SSR seeds) applies both predicates:
 *
 *   .is('dissolved_at', null)
 *   .in('visibility', [...DISCOVERABLE_GROUP_VISIBILITIES])
 *
 * Reads through the admin client bypass RLS, so the predicates are the only
 * thing keeping a dissolved or private group out of a public list.
 */
export const DISCOVERABLE_GROUP_VISIBILITIES = ['open', 'apply'] as const
