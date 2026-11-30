/**
 * Whether a public user profile has anything to show a search engine.
 *
 * A profile with no bio, no followers, no claimed trader and no public post
 * renders as an empty shell; Google reports such pages as "Soft 404". The
 * sitemap lists only profiles with substance, and the profile page marks the
 * rest noindex (still reachable, still followed). Both use this one rule.
 */
export interface ProfileSubstanceFields {
  bio: string | null
  follower_count: number | null
  verified_trader_id: string | null
}

export function hasPublicProfileSubstance(
  profile: ProfileSubstanceFields,
  hasPublicPost: boolean
): boolean {
  return (
    (typeof profile.bio === 'string' && profile.bio.trim().length > 0) ||
    (typeof profile.follower_count === 'number' && profile.follower_count > 0) ||
    (typeof profile.verified_trader_id === 'string' && profile.verified_trader_id.length > 0) ||
    hasPublicPost
  )
}
