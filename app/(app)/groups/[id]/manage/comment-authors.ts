/**
 * Comments store their author as `user_id`. These two steps turn stored rows
 * into the rows the manage page renders, with the author's handle attached.
 */

export interface StoredComment {
  id: string
  content: string
  created_at: string
  post_id: string
  user_id: string
}

export type CommentWithAuthor = Omit<StoredComment, 'user_id'> & { author_handle: string | null }

type KnownProfiles = ReadonlyMap<string, { handle?: string | null }>

/** Comment authors whose profile has not been loaded yet (each id once). */
export function unresolvedCommentAuthorIds(
  comments: readonly StoredComment[],
  known: KnownProfiles
): string[] {
  const ids = new Set<string>()
  for (const comment of comments) {
    if (comment.user_id && !known.has(comment.user_id)) ids.add(comment.user_id)
  }
  return [...ids]
}

/** Replace `user_id` with the author's handle; null when the profile is gone. */
export function withCommentAuthors(
  comments: readonly StoredComment[],
  known: KnownProfiles
): CommentWithAuthor[] {
  return comments.map(({ user_id, ...comment }) => ({
    ...comment,
    author_handle: known.get(user_id)?.handle ?? null,
  }))
}
