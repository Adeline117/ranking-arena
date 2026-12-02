/**
 * Hashtag token rules shared by the server extractor (lib/data/hashtags.ts) and
 * the client linkifiers (lib/utils/content.ts). Keep this module dependency-free
 * so client bundles can import it.
 *
 * Unicode-aware (\p{L}\p{N}) so #比特币 is a tag. A purely numeric token is NOT
 * a tag: "the #1 trader" / "排名 #261" are ranks and must stay plain text.
 */
export const HASHTAG_REGEX_SOURCE = '#([\\p{L}\\p{N}_]{1,30})'

const NON_TOPIC_TAG = /^[\p{N}_]+$/u

/** True when a captured tag body (without "#") is a real topic tag. */
export function isTopicHashtag(tag: string): boolean {
  return tag.length > 0 && !NON_TOPIC_TAG.test(tag)
}

/**
 * Where a #tag link points. The standalone /hashtag/[tag] page was removed
 * (#827): it opened for any string, so missing topics rendered an empty page.
 * Tags now open site search for the tag text.
 */
export function hashtagHref(tag: string): string {
  return `/search?q=${encodeURIComponent(tag.toLowerCase())}`
}
