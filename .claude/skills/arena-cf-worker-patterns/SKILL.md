# Arena CF Worker, Avatar-Proxy, Avatar-Backfill Containment and Avatar-Mirror Boundary — V1 NO-GO

This skill is a report-only source-review aid during V1. It does not authorize a
Cloudflare deployment, dashboard/API access, credential use, route invocation, proxy
configuration, upstream fetch, or host/VPS action.

## Checked-in source contract

`cloudflare-worker/src/index.ts` is a historical proxy implementation held to a fixed
response: every request returns `410 LEGACY_PROXY_IMPORT_NOT_PUBLISHED` with all three
no-store headers (`Cache-Control`, `CDN-Cache-Control`, and
`Vercel-CDN-Cache-Control`) and does not make an upstream fetch.

`GET /api/proxy/phemex` is a separate Edge-route hold. It authenticates before
disclosing the hold: missing or invalid service authentication returns `401`; valid
authentication returns `410 LEGACY_PROXY_ACQUISITION_NOT_PUBLISHED`. Both paths carry
the same three no-store headers and finish before URL/query parsing, logging, or an
upstream request.

The canonical `GET /api/cron/backfill-avatars` route and its
`/api/v1/cron/backfill-avatars` rewrite alias resolve to the same source-only tombstone
handler. It authenticates first: missing or invalid service authentication returns
`401`; valid authentication returns `410 CRON_EXECUTION_NOT_PUBLISHED`. Both paths
carry the same three `no-store` headers and return before parameter parsing, database
access, logging, or upstream fetch. It is not a cron-invocation or backfill procedure.

Anonymous `GET /api/avatar` and its `/api/v1/avatar` rewrite alias are a separate
source-only hold. Both resolve to one fixed `410` response with `Cache-Control`,
`CDN-Cache-Control`, and `Vercel-CDN-Cache-Control` `no-store` headers before query
parsing, DNS lookup, upstream fetch, or logging. Their matching proxy bypass only
preserves that anonymous response contract; it does not authorize upstream proxy use.
Registered helpers and known UI/OG consumers no longer generate a proxy request: a
proxy-required origin without a mirror falls back to local, inline, or default behavior.

The checked-in `avatar-mirror` worker job is a bounded mirror again (#951), no longer a
no-op. An hourly, local-only schedule behind a global lease copies exchange avatars of
traders on the public 7D/30D/90D boards (`public.public_ranked_leaderboard`, best rank
first, at most `AVATAR_MIRROR_BATCH` per run) into the `trader-avatars` Storage bucket
and writes `arena.traders.avatar_url_mirror`. It downloads only over https from the
exact-host allowlist in `lib/ingest/avatar-mirror-policy.ts` through
`lib/utils/safe-fetch.ts`, skips exchange default avatars, and never selects a trader
that already has a mirror. The processor reads, downloads, and writes nothing unless
the worker environment sets `AVATAR_MIRROR_ENABLED=1`. This checked-in contract does
not prove that a deployed worker runs this revision, has the flag set, or has the
schedule registered. The separate avatar-proxy route stays a `410` and is not reopened
by it; other avatar-related API paths/helpers, UI/read RPCs, adapters, and unlisted
writers remain outside this worker boundary.
Do not treat this as a worker-operation procedure or as permission to set the flag.

These are checked-in source contracts, not evidence that an external Worker, route,
proxy, host, queue, Redis, external scheduler, or healthcheck is deployed, stopped, or
healthy. In particular, the avatar-mirror boundary cannot start, stop, inspect, or prove an
already-running worker, Redis, host process, or schedule. The avatar-proxy hold cannot
clear old CDN cache, stop older deployed code, or prove external state.

## Scope boundary

The corresponding legacy acquisition containment is restricted to the named CF/edge
entries plus these historical script entrypoints:

- `scripts/import/import_all_platforms.mjs`
- `scripts/import/refresh.sh`
- `scripts/import/import-all-blocked.sh`
- `scripts/import/run_hl_enrichment.sh`
- `scripts/vps-deploy/scraper-v16-parallel.js`
- `scripts/vps-deploy/arena-proxy.mjs`
- `scripts/archive/test-vps-scrapers.ts`
- `scripts/archive/verify-data-accuracy.mjs`

The scripts report `RETIRED` and exit `2` before proxy, browser, import, or host work.
Do not generalize this list into a claim that all source writers have been closed. The
separate avatar-backfill tombstone covers only its canonical/rewrite-alias handler, and
the separately bounded avatar-mirror worker covers only its processor, schedule, and
download policy. The separate avatar-proxy hold covers only `GET
/api/avatar`, its `/api/v1/avatar` rewrite alias, and the documented helper/UI/OG
fallback contract. It does not mean avatar browser/network activity is zero: existing
Supabase mirrors and direct allowed raw-avatar URLs may still render; other
avatar-related API paths/helpers, adapters, and unlisted writers remain outside this
skill's conclusion and need separate review.

## Safe review output

When a geo-block, proxy, or source-acquisition issue is reported, record only the
local source path, its fixed contract, test evidence, and the missing owner-approved
evidence needed for a future review. Do not provide a workaround, deployment sequence,
route-addition recipe, fallback order, or operational command.
