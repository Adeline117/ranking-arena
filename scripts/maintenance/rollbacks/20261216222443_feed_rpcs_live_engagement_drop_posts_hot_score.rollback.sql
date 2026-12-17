-- Rollback of 20261216222443_feed_rpcs_live_engagement_drop_posts_hot_score.sql.
-- Restores public.posts.hot_score (integer, default 0, nullable), its three
-- indexes, the production bodies of get_following_posts_page and
-- get_personalized_feed (md5 d397712b... and 49f6b99d...), and the five dropped
-- functions with the bodies and execute grants read from production on
-- 2026-12-17.
--
-- Column values are not in this file. Restore them afterwards from the private
-- backup posts_hot_score.csv (sha256
-- ad1961f84284dc2b6aa7d22f31d3a794a8ae225ea4476d50246ca0b4c6b42939):
--   CREATE TEMP TABLE hs(id uuid, hot_score integer);
--   \copy hs FROM 'posts_hot_score.csv' WITH (FORMAT csv, HEADER true)
--   UPDATE public.posts p SET hot_score = hs.hot_score FROM hs WHERE hs.id = p.id;
-- (Rows created after the drop keep the default 0, as before: nothing wrote
-- the column.)
--
-- Refuses if the column or any dropped function already exists.
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $preflight$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
     WHERE attrelid = 'public.posts'::regclass AND attname = 'hot_score' AND NOT attisdropped
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
     WHERE pronamespace = 'public'::regnamespace
       AND proname IN ('calculate_hot_score', 'refresh_hot_scores',
                       'refresh_hot_scores_incremental', 'search_posts_with_weight')
  ) THEN
    RAISE EXCEPTION 'posts.hot_score or a dropped function already exists; nothing to roll back';
  END IF;
END
$preflight$;

ALTER TABLE public.posts ADD COLUMN hot_score integer DEFAULT 0;
CREATE INDEX idx_posts_hot_score ON public.posts USING btree (hot_score DESC NULLS LAST, created_at DESC);
CREATE INDEX idx_posts_group_hot_score ON public.posts USING btree (group_id, hot_score DESC NULLS LAST) WHERE (deleted_at IS NULL);
CREATE INDEX idx_posts_visibility_hot_score ON public.posts USING btree (visibility, hot_score DESC NULLS LAST) WHERE (deleted_at IS NULL);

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
      COALESCE(wrapper.hot_score, 0) AS hot_score,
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
$function$
;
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
      COALESCE(p.hot_score, 0) * 0.7 as hot_component,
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
$function$
;

CREATE OR REPLACE FUNCTION public.calculate_hot_score(p_like_count integer, p_comment_count integer, p_repost_count integer, p_view_count integer, p_dislike_count integer, p_report_count integer, p_likes_last_hour integer, p_comments_last_hour integer, p_author_id uuid, p_content text, p_images text[], p_poll_id uuid, p_created_at timestamp with time zone)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Delegate to the JSONB version with a cast
  RETURN calculate_hot_score(
    p_like_count,
    p_comment_count,
    p_repost_count,
    p_view_count,
    p_dislike_count,
    p_report_count,
    p_likes_last_hour,
    p_comments_last_hour,
    p_author_id,
    p_content,
    CASE WHEN p_images IS NOT NULL THEN to_jsonb(p_images) ELSE NULL END,
    p_poll_id,
    p_created_at
  );
END;
$function$
;
CREATE OR REPLACE FUNCTION public.calculate_hot_score(p_like_count integer, p_comment_count integer, p_repost_count integer, p_view_count integer, p_dislike_count integer, p_report_count integer, p_likes_last_hour integer, p_comments_last_hour integer, p_author_id uuid, p_content text, p_images jsonb, p_poll_id uuid, p_created_at timestamp with time zone)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_search_heat NUMERIC;
  v_exposure_heat NUMERIC;
  v_interaction_heat NUMERIC;
  v_ctr_score NUMERIC;
  v_quality_boost NUMERIC;
  v_author_weight NUMERIC;
  v_penalty NUMERIC;
  v_velocity_boost NUMERIC;
  v_time_decay NUMERIC;
  v_hours NUMERIC;
  v_final_score NUMERIC;
  v_impression_count INTEGER;
  v_click_count INTEGER;
  v_search_hit_count INTEGER;
BEGIN
  v_hours := GREATEST(EXTRACT(EPOCH FROM (NOW() - p_created_at)) / 3600, 0);

  -- Fetch CTR columns from the post (these are passed via the UPDATE query)
  -- We use view_count as proxy for clicks, impression_count from table
  -- Note: This function is called within UPDATE context where we can access row data

  -- 1. 搜索热度 (Search Heat) - based on search_hit_count
  -- We approximate: posts that get more views relative to age are "searched for"
  v_search_heat := LEAST(COALESCE(p_view_count, 0) * 0.05, 20);

  -- 2. 消费热度 (Exposure/Consumption Heat) - based on view_count (曝光量)
  v_exposure_heat := COALESCE(p_view_count, 0) * 0.1;

  -- 3. 互动热度 (Interaction Heat) - likes, comments, reposts, shares
  v_interaction_heat := COALESCE(p_like_count, 0) * 3 +
                        COALESCE(p_comment_count, 0) * 5 +
                        COALESCE(p_repost_count, 0) * 4;

  -- 4. 点击率 (CTR) - click_count / impression_count
  -- Higher CTR means content is appealing → bonus
  -- We use view_count as click proxy for now
  IF COALESCE(p_view_count, 0) > 10 THEN
    -- Rough CTR: views / (views + some baseline)
    -- Posts with high engagement-to-view ratio get boosted
    v_ctr_score := LEAST(
      (COALESCE(p_like_count, 0) + COALESCE(p_comment_count, 0))::NUMERIC /
      GREATEST(COALESCE(p_view_count, 0), 1) * 50,
      15
    );
  ELSE
    v_ctr_score := 0;
  END IF;

  -- Quality & author modifiers (kept from v4)
  v_quality_boost := get_content_quality_score(p_content, p_images, p_poll_id);
  v_author_weight := get_author_weight(p_author_id);
  v_penalty := get_post_penalty(p_like_count, p_dislike_count, p_report_count);

  -- Velocity boost (recent engagement)
  v_velocity_boost := (COALESCE(p_likes_last_hour, 0) * 5 +
                       COALESCE(p_comments_last_hour, 0) * 10) * 0.1;

  -- Time decay
  v_time_decay := get_time_decay(v_hours);

  -- Final: 四维热度模型
  v_final_score := (
    (v_search_heat + v_exposure_heat + v_interaction_heat + v_ctr_score)
    * v_quality_boost * v_author_weight * v_penalty
    + v_velocity_boost
  ) - v_time_decay;

  RETURN GREATEST(v_final_score, 0);
END;
$function$
;
CREATE OR REPLACE FUNCTION public.refresh_hot_scores()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  UPDATE posts SET hot_score = (
    (COALESCE(like_count, 0) * 3 + COALESCE(comment_count, 0) * 5 + COALESCE(bookmark_count, 0) * 2 + COALESCE(repost_count, 0) * 4)
    * GREATEST(0.1, EXP(-0.693 * EXTRACT(EPOCH FROM (now() - created_at)) / 86400))
  )::INT
  WHERE created_at > now() - interval '7 days' AND deleted_at IS NULL;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.refresh_hot_scores_incremental()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE updated_count INTEGER;
BEGIN
  UPDATE posts SET hot_score = calculate_hot_score(like_count, comment_count, repost_count, view_count, dislike_count, report_count, likes_last_hour, comments_last_hour, author_id, content, images, poll_id, created_at), last_hot_refresh_at = now()
  WHERE created_at > NOW() - INTERVAL '7 days' AND (last_hot_refresh_at IS NULL OR updated_at > last_hot_refresh_at OR created_at > NOW() - INTERVAL '1 hour');
  GET DIAGNOSTICS updated_count = ROW_COUNT; RETURN updated_count;
END; $function$
;
CREATE OR REPLACE FUNCTION public.search_posts_with_weight(search_query text, result_limit integer DEFAULT 20, result_offset integer DEFAULT 0, weight_factor numeric DEFAULT 0.4)
 RETURNS TABLE(id uuid, title text, content text, author_id uuid, author_handle text, group_id uuid, poll_enabled boolean, poll_id uuid, poll_bull integer, poll_bear integer, poll_wait integer, like_count integer, dislike_count integer, comment_count integer, bookmark_count integer, repost_count integer, view_count integer, hot_score numeric, is_pinned boolean, images text[], created_at timestamp with time zone, updated_at timestamp with time zone, original_post_id uuid, group_name text, group_name_en text, author_weight integer, weighted_score numeric)
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN QUERY
  SELECT 
    p.id,
    p.title,
    p.content,
    p.author_id,
    p.author_handle,
    p.group_id,
    p.poll_enabled,
    p.poll_id,
    p.poll_bull,
    p.poll_bear,
    p.poll_wait,
    p.like_count,
    p.dislike_count,
    p.comment_count,
    p.bookmark_count,
    p.repost_count,
    p.view_count,
    p.hot_score,
    p.is_pinned,
    p.images,
    p.created_at,
    p.updated_at,
    p.original_post_id,
    g.name as group_name,
    g.name_en as group_name_en,
    COALESCE(up.weight, 0) as author_weight,
    (COALESCE(p.hot_score, 0) * (1 + weight_factor * COALESCE(up.weight, 0) / 100.0)) as weighted_score
  FROM posts p
  LEFT JOIN user_profiles up ON p.author_id = up.id
  LEFT JOIN groups g ON p.group_id = g.id
  WHERE (p.title ILIKE '%' || search_query || '%' OR p.content ILIKE '%' || search_query || '%')
  ORDER BY (COALESCE(p.hot_score, 0) * (1 + weight_factor * COALESCE(up.weight, 0) / 100.0)) DESC
  LIMIT result_limit OFFSET result_offset;
END;
$function$
;

REVOKE ALL ON FUNCTION public.calculate_hot_score(integer,integer,integer,integer,integer,integer,integer,integer,uuid,text,text[],uuid,timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.calculate_hot_score(integer,integer,integer,integer,integer,integer,integer,integer,uuid,text,jsonb,uuid,timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.refresh_hot_scores() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.refresh_hot_scores_incremental() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.search_posts_with_weight(text,integer,integer,numeric) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.calculate_hot_score(integer,integer,integer,integer,integer,integer,integer,integer,uuid,text,text[],uuid,timestamp with time zone) TO PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.calculate_hot_score(integer,integer,integer,integer,integer,integer,integer,integer,uuid,text,jsonb,uuid,timestamp with time zone) TO PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.refresh_hot_scores() TO PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.refresh_hot_scores_incremental() TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
