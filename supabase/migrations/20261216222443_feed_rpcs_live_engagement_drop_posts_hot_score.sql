-- Migration: 20261216222443_feed_rpcs_live_engagement_drop_posts_hot_score.sql
-- Created: 2026-12-17
-- Description: Stop the two live feed RPCs reading the frozen posts.hot_score
--   column, then drop the column, its three indexes and four functions with
--   no caller (issue #1546, ledger #955 round 4 item 1).
--
--   posts.hot_score has had no writer since 2026-03 (no cron refreshes it;
--   62 of 866 rows non-zero on 2026-12-17) and the website stopped reading it
--   in #1519: heat is computed from the live counters by lib/posts/hot-rank.ts,
--   engagement E = like_count*3 + comment_count*5 + repost_count*2.
--
--   1. public.get_following_posts_page: the hot_score output column becomes E.
--      Name, position, ordering and every other line are byte-identical to the
--      production body (md5 d397712be4c7bbc64736af264cb49ff7).
--   2. public.get_personalized_feed: the hot component
--      COALESCE(p.hot_score, 0) * 0.7 becomes the hot-feed sort key of
--      hot-rank.ts in SQL, log10(GREATEST(E, 1)) + days since 2026-01-01,
--      still weighted 0.7. The function has a 7-day window filter but no
--      decay term, so the time term is kept. Every other line is
--      byte-identical to the production body (md5 49f6b99d98ffcd28353b85a2b7671963).
--   3. Drop posts.hot_score, idx_posts_hot_score, idx_posts_group_hot_score,
--      idx_posts_visibility_hot_score, both calculate_hot_score overloads,
--      refresh_hot_scores(), refresh_hot_scores_incremental() and
--      search_posts_with_weight(text,integer,integer,numeric). None has a
--      caller in app/, lib/, worker/ or scripts/, no trigger or cron job
--      runs them, and no view depends on the column.
--
--   Grants, owners, SECURITY DEFINER and search_path of the two RPCs are kept
--   (CREATE OR REPLACE). Every DROP is RESTRICT. posts(id, hot_score) and the
--   six function bodies were exported to the operator's private backup first.
--
-- Rollback: scripts/maintenance/rollbacks/20261216222443_feed_rpcs_live_engagement_drop_posts_hot_score.rollback.sql
--
-- Generated only; not applied to any environment.

BEGIN;

SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $preflight$
DECLARE
  v_function record;
  v_oid pg_catalog.regprocedure;
  v_attnum smallint;
BEGIN
  FOR v_function IN
    SELECT * FROM (VALUES
      ('public.get_following_posts_page(uuid,integer,timestamp with time zone,uuid,uuid,uuid[],text,text)', 'd397712be4c7bbc64736af264cb49ff7'),
      ('public.get_personalized_feed(uuid,integer,integer)', '49f6b99d98ffcd28353b85a2b7671963'),
      ('public.calculate_hot_score(integer,integer,integer,integer,integer,integer,integer,integer,uuid,text,text[],uuid,timestamp with time zone)', '459c933b34c2672a8701119e4cf220b8'),
      ('public.calculate_hot_score(integer,integer,integer,integer,integer,integer,integer,integer,uuid,text,jsonb,uuid,timestamp with time zone)', '56744d5c430372f6495e0e0821f89958'),
      ('public.refresh_hot_scores()', '6aa10469bafd2b3a96dd95c855cd4b14'),
      ('public.refresh_hot_scores_incremental()', 'eb7378f84d298ec29370934627f1606b'),
      ('public.search_posts_with_weight(text,integer,integer,numeric)', '37ab13776e0e59fa114c6133d2c24fa4')
    ) AS expected(signature, body_md5)
  LOOP
    v_oid := pg_catalog.to_regprocedure(v_function.signature);
    IF v_oid IS NULL THEN
      RAISE EXCEPTION '% is missing', v_function.signature;
    END IF;
    IF (SELECT pg_catalog.md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = v_oid)
       IS DISTINCT FROM v_function.body_md5 THEN
      RAISE EXCEPTION '% body changed since 2026-12-17', v_function.signature;
    END IF;
  END LOOP;

  IF (SELECT count(*) FROM pg_catalog.pg_proc
       WHERE pronamespace = 'public'::regnamespace
         AND proname IN ('get_following_posts_page', 'get_personalized_feed', 'calculate_hot_score',
                         'refresh_hot_scores', 'refresh_hot_scores_incremental', 'search_posts_with_weight')) <> 7 THEN
    RAISE EXCEPTION 'an unexpected overload of a rewritten or dropped function exists';
  END IF;

  SELECT attnum INTO v_attnum FROM pg_catalog.pg_attribute
   WHERE attrelid = 'public.posts'::regclass AND attname = 'hot_score' AND NOT attisdropped;
  IF v_attnum IS NULL THEN
    RAISE EXCEPTION 'public.posts.hot_score is missing';
  END IF;

  IF pg_catalog.to_regclass('public.idx_posts_hot_score') IS NULL
     OR pg_catalog.to_regclass('public.idx_posts_group_hot_score') IS NULL
     OR pg_catalog.to_regclass('public.idx_posts_visibility_hot_score') IS NULL THEN
    RAISE EXCEPTION 'a hot_score index is missing';
  END IF;

  -- Only the column default and the three indexes may depend on the column.
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_depend AS dep
     WHERE dep.refclassid = 'pg_catalog.pg_class'::regclass
       AND dep.refobjid = 'public.posts'::regclass
       AND dep.refobjsubid = v_attnum
       AND NOT (dep.classid = 'pg_catalog.pg_attrdef'::regclass)
       AND NOT (dep.classid = 'pg_catalog.pg_class'::regclass AND dep.objid IN (
         'public.idx_posts_hot_score'::regclass,
         'public.idx_posts_group_hot_score'::regclass,
         'public.idx_posts_visibility_hot_score'::regclass
       ))
  ) THEN
    RAISE EXCEPTION 'an unexpected object depends on public.posts.hot_score';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
     WHERE NOT tgisinternal
       AND tgfoid IN (SELECT oid FROM pg_catalog.pg_proc
                       WHERE pronamespace = 'public'::regnamespace
                         AND proname IN ('calculate_hot_score', 'refresh_hot_scores',
                                         'refresh_hot_scores_incremental', 'search_posts_with_weight'))
  ) THEN
    RAISE EXCEPTION 'a trigger runs a function this migration drops';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.get_following_posts_page(p_viewer_id uuid, p_limit integer DEFAULT 20, p_before_created_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_id uuid DEFAULT NULL::uuid, p_group_id uuid DEFAULT NULL::uuid, p_group_ids uuid[] DEFAULT NULL::uuid[], p_author_handle text DEFAULT NULL::text, p_language text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_result jsonb;
BEGIN
  IF COALESCE((SELECT auth.role()), '') IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'service role required';
  END IF;

  IF p_viewer_id IS NULL
     OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100
     OR ((p_before_created_at IS NULL) <> (p_before_id IS NULL))
     OR (p_group_ids IS NOT NULL AND cardinality(p_group_ids) > 100)
     OR (p_author_handle IS NOT NULL AND length(p_author_handle) > 64)
     OR (p_language IS NOT NULL AND length(p_language) > 16)
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid following feed page input';
  END IF;

  -- This SELECT is the only business-data statement in the function.
  -- Under READ COMMITTED it receives one statement snapshot, so follow/block/
  -- group/root facts cannot come from different points in time.
  WITH active_viewer AS MATERIALIZED (
    SELECT viewer_profile.id
    FROM public.user_profiles AS viewer_profile
    WHERE viewer_profile.id = p_viewer_id
      AND viewer_profile.banned_at IS NULL
      AND viewer_profile.deleted_at IS NULL
  ),
  following_total AS MATERIALIZED (
    SELECT count(*)::integer AS value
    FROM public.user_follows AS follow_count
    WHERE follow_count.follower_id = p_viewer_id
      AND EXISTS (SELECT 1 FROM active_viewer)
  ),
  candidates AS MATERIALIZED (
    SELECT
      wrapper.id,
      wrapper.title,
      wrapper.content,
      wrapper.author_id,
      COALESCE(author_profile.handle, wrapper.author_handle) AS author_handle,
      author_profile.avatar_url AS author_avatar_url,
      COALESCE(author_profile.subscription_tier = 'pro', false) AS author_is_pro,
      COALESCE(author_profile.show_pro_badge, true) AS author_show_pro_badge,
      wrapper.group_id,
      post_group.name AS group_name,
      post_group.name_en AS group_name_en,
      COALESCE(wrapper.poll_enabled, false) AS poll_enabled,
      wrapper.poll_id,
      COALESCE(wrapper.poll_bull, 0) AS poll_bull,
      COALESCE(wrapper.poll_bear, 0) AS poll_bear,
      COALESCE(wrapper.poll_wait, 0) AS poll_wait,
      COALESCE(wrapper.like_count, 0) AS like_count,
      COALESCE(wrapper.dislike_count, 0) AS dislike_count,
      COALESCE(wrapper.comment_count, 0) AS comment_count,
      COALESCE(wrapper.bookmark_count, 0) AS bookmark_count,
      COALESCE(wrapper.repost_count, 0) AS repost_count,
      COALESCE(wrapper.view_count, 0) AS view_count,
      -- Same engagement number lib/posts/hot-rank.ts shows as heat (#1546).
      (
        GREATEST(COALESCE(wrapper.like_count, 0), 0) * 3
        + GREATEST(COALESCE(wrapper.comment_count, 0), 0) * 5
        + GREATEST(COALESCE(wrapper.repost_count, 0), 0) * 2
      ) AS hot_score,
      COALESCE(wrapper.is_pinned, false) AS is_pinned,
      wrapper.images,
      wrapper.created_at,
      wrapper.updated_at,
      wrapper.original_post_id,
      wrapper.visibility,
      (
        COALESCE(wrapper.is_sensitive, false)
        OR (
          wrapper.original_post_id IS NOT NULL
          AND COALESCE(root.is_sensitive, false)
        )
      ) AS is_sensitive,
      CASE
        WHEN wrapper.original_post_id IS NOT NULL AND root.is_sensitive IS TRUE
          THEN COALESCE(wrapper.content_warning, root.content_warning)
        ELSE wrapper.content_warning
      END AS content_warning,
      COALESCE(wrapper.language, 'zh') AS language,
      CASE
        WHEN wrapper.original_post_id IS NULL THEN NULL::jsonb
        ELSE jsonb_build_object(
          'id', root.id,
          'title', root.title,
          'content', root.content,
          'author_handle', COALESCE(root_profile.handle, root.author_handle),
          'author_avatar_url', root_profile.avatar_url,
          'author_is_pro', COALESCE(root_profile.subscription_tier = 'pro', false),
          'author_show_pro_badge', COALESCE(root_profile.show_pro_badge, true),
          'images', root.images,
          'created_at', root.created_at
        )
      END AS original_post
    FROM public.posts AS wrapper
    LEFT JOIN public.groups AS post_group
      ON post_group.id = wrapper.group_id
    LEFT JOIN public.user_profiles AS author_profile
      ON author_profile.id = wrapper.author_id
    LEFT JOIN public.posts AS root
      ON root.id = wrapper.original_post_id
      AND root.original_post_id IS NULL
    LEFT JOIN public.user_profiles AS root_profile
      ON root_profile.id = root.author_id
    WHERE EXISTS (SELECT 1 FROM active_viewer)
      AND EXISTS (
        SELECT 1
        FROM public.user_follows AS followed_author
        WHERE followed_author.follower_id = p_viewer_id
          AND followed_author.following_id = wrapper.author_id
      )
      AND public.can_actor_read_post_fields(
        p_viewer_id,
        wrapper.author_id,
        wrapper.group_id,
        wrapper.visibility,
        wrapper.status,
        wrapper.deleted_at
      )
      AND (
        wrapper.original_post_id IS NULL
        OR (
          root.id IS NOT NULL
          AND public.can_actor_read_post_fields(
            p_viewer_id,
            root.author_id,
            root.group_id,
            root.visibility,
            root.status,
            root.deleted_at
          )
        )
      )
      AND (p_group_id IS NULL OR wrapper.group_id = p_group_id)
      -- Preserve the legacy single-group precedence when both filters arrive.
      AND (
        p_group_id IS NOT NULL
        OR p_group_ids IS NULL
        OR wrapper.group_id = ANY(p_group_ids)
      )
      AND (
        p_author_handle IS NULL
        OR COALESCE(author_profile.handle, wrapper.author_handle) = p_author_handle
      )
      AND (p_language IS NULL OR wrapper.language = p_language)
      AND (
        p_before_created_at IS NULL
        OR (wrapper.created_at, wrapper.id) < (p_before_created_at, p_before_id)
      )
    ORDER BY wrapper.created_at DESC, wrapper.id DESC
    LIMIT p_limit + 1
  ),
  page_rows AS MATERIALIZED (
    SELECT *
    FROM candidates
    ORDER BY created_at DESC, id DESC
    LIMIT p_limit
  ),
  page_tail AS (
    SELECT page_row.created_at, page_row.id
    FROM page_rows AS page_row
    ORDER BY page_row.created_at ASC, page_row.id ASC
    LIMIT 1
  ),
  page_state AS (
    SELECT (SELECT count(*) FROM candidates) > p_limit AS has_more
  )
  SELECT jsonb_build_object(
    'posts', COALESCE((
      SELECT jsonb_agg(to_jsonb(page_row) ORDER BY page_row.created_at DESC, page_row.id DESC)
      FROM page_rows AS page_row
    ), '[]'::jsonb),
    'following_count', (SELECT value FROM following_total),
    'has_more', (SELECT has_more FROM page_state),
    'next_cursor', CASE
      WHEN (SELECT has_more FROM page_state) THEN (
        SELECT jsonb_build_object('created_at', page_tail.created_at, 'id', page_tail.id)
        FROM page_tail
      )
      ELSE NULL::jsonb
    END
  ) INTO v_result;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_personalized_feed(p_user_id uuid, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS TABLE(post_id uuid, final_score numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN QUERY
  WITH user_group_ids AS (
    SELECT group_id FROM group_members WHERE user_id = p_user_id
  ),
  user_followed_ids AS (
    SELECT following_id FROM user_follows WHERE follower_id = p_user_id
  ),
  scored_posts AS (
    SELECT
      p.id,
      -- Hot-feed sort key of lib/posts/hot-rank.ts in SQL (#1546):
      -- log10 of engagement plus days since 2026-01-01.
      (
        log10(GREATEST(
          GREATEST(COALESCE(p.like_count, 0), 0) * 3
          + GREATEST(COALESCE(p.comment_count, 0), 0) * 5
          + GREATEST(COALESCE(p.repost_count, 0), 0) * 2,
          1
        ))
        + EXTRACT(EPOCH FROM (p.created_at - timestamptz '2026-01-01 00:00:00+00')) / 86400
      )::numeric * 0.7 as hot_component,
      CASE WHEN p.group_id IN (SELECT group_id FROM user_group_ids) THEN 20 ELSE 0 END +
      CASE WHEN p.author_id IN (SELECT following_id FROM user_followed_ids) THEN 30 ELSE 0 END +
      CASE WHEN EXISTS (SELECT 1 FROM user_profiles up WHERE up.id = p.author_id AND (up.is_verified = true OR up.role = 'admin')) THEN 15 ELSE 0 END +
      COALESCE((
        SELECT COUNT(*) * 5
        FROM user_interactions ui
        WHERE ui.user_id = p_user_id
          AND ui.target_type = 'post'
          AND ui.action IN ('like', 'comment')
          AND ui.target_id IN (
            SELECT id::text FROM posts WHERE group_id = p.group_id
          )
        LIMIT 10
      ), 0) as personalization_component
    FROM posts p
    WHERE p.created_at > NOW() - INTERVAL '7 days'
      AND p.status = 'active'
  )
  SELECT
    sp.id,
    sp.hot_component + sp.personalization_component * 0.3
  FROM scored_posts sp
  ORDER BY (sp.hot_component + sp.personalization_component * 0.3) DESC
  LIMIT p_limit OFFSET p_offset;
END;
$function$;

DROP FUNCTION public.calculate_hot_score(integer,integer,integer,integer,integer,integer,integer,integer,uuid,text,text[],uuid,timestamp with time zone) RESTRICT;
DROP FUNCTION public.calculate_hot_score(integer,integer,integer,integer,integer,integer,integer,integer,uuid,text,jsonb,uuid,timestamp with time zone) RESTRICT;
DROP FUNCTION public.refresh_hot_scores() RESTRICT;
DROP FUNCTION public.refresh_hot_scores_incremental() RESTRICT;
DROP FUNCTION public.search_posts_with_weight(text,integer,integer,numeric) RESTRICT;

DROP INDEX public.idx_posts_hot_score RESTRICT;
DROP INDEX public.idx_posts_group_hot_score RESTRICT;
DROP INDEX public.idx_posts_visibility_hot_score RESTRICT;

ALTER TABLE public.posts DROP COLUMN hot_score RESTRICT;

DO $postflight$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
     WHERE attrelid = 'public.posts'::regclass AND attname = 'hot_score' AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'public.posts.hot_score still exists';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
     WHERE pronamespace = 'public'::regnamespace
       AND (proname IN ('calculate_hot_score', 'refresh_hot_scores',
                        'refresh_hot_scores_incremental', 'search_posts_with_weight')
            OR (proname IN ('get_following_posts_page', 'get_personalized_feed')
                AND prosrc LIKE '%.hot_score,%'))
  ) THEN
    RAISE EXCEPTION 'a dropped function remains or a feed RPC still reads hot_score';
  END IF;
  IF NOT pg_catalog.has_function_privilege('service_role',
       'public.get_following_posts_page(uuid,integer,timestamp with time zone,uuid,uuid,uuid[],text,text)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon',
       'public.get_following_posts_page(uuid,integer,timestamp with time zone,uuid,uuid,uuid[],text,text)', 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('authenticated',
       'public.get_personalized_feed(uuid,integer,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'feed RPC execute grants changed';
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
