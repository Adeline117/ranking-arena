# Arena Skill System

> Project-specific skill routing for Arena development tasks.

## Arena Skills (`.claude/skills/`)

| Skill                          | Purpose                                            |
| ------------------------------ | -------------------------------------------------- |
| `arena-supabase-ops`           | DB operations, RLS, migrations                     |
| `arena-enrichment-patterns`    | Enrichment job patterns                            |
| `arena-vps-cron`               | Read-only external-worker schedule evidence review |
| `arena-cf-worker-patterns`     | V1 report-only legacy CF proxy-containment review  |
| `arena-anti-block`             | Approved source transport and block handling       |
| `arena-vercel-deploy`          | V1 release evidence only; no deployment path       |
| `arena-fetcher-error-handling` | Worker adapter failure/publication boundaries      |
| `ccxt-typescript`              | Approved CCXT market-data reads                    |
| `security-review`              | Auth/payment security                              |

## Skill Router

| Task                            | Primary Skill                         | Fallback                                             |
| ------------------------------- | ------------------------------------- | ---------------------------------------------------- |
| New leaderboard source adapter  | `/add-connector`                      | `arena-fetcher-error-handling`                       |
| Approved CCXT market-data read  | `ccxt-typescript`                     | `arena-anti-block`                                   |
| Data pipeline fix               | `arena-fetcher-error-handling`        | `arena-enrichment-patterns`                          |
| DB schema/migration             | `arena-supabase-ops`                  | —                                                    |
| Geo-blocking issue              | `arena-anti-block` (evidence only)    | `arena-cf-worker-patterns` (containment review only) |
| External-worker schedule review | `arena-vps-cron` (evidence only)      | —                                                    |
| Release/deployment review       | `arena-vercel-deploy` (evidence only) | —                                                    |
| Payment/auth security           | `security-review`                     | —                                                    |

## Slash Commands

| Command                        | Purpose                                                            |
| ------------------------------ | ------------------------------------------------------------------ |
| `/fix-pipeline`                | Diagnose data pipeline issues; implementation is separately scoped |
| `/debug-cron`                  | Report-only cron evidence triage; never invokes a cron             |
| `/deploy-staging`              | Suspended in V1; records required owner evidence only              |
| `/add-connector`               | Add a worker SourceAdapter                                         |
| `/code-review`                 | Review code for style/security                                     |
| `/implement-spec specs/xxx.md` | Autonomous feature implementation                                  |
| `/weekly-self-check`           | Weekly self-improvement analysis                                   |

## Custom Agents

| Agent                   | Purpose                      |
| ----------------------- | ---------------------------- |
| `code-reviewer`         | Style guide + best practices |
| `silent-failure-hunter` | Find error handling gaps     |
| `security-reviewer`     | Auth/payment/API security    |
| `perf-reviewer`         | N+1 queries, missing indexes |
| `data-auditor`          | Data quality sampling        |

## Engineering Constraints (from CLAUDE.md)

- Minimal changes only — no "while I'm here" refactors
- Every commit atomic and rollable
- RLS on all tables,幂等 migrations
- i18n via `t('key')`, no hardcoded strings
- No investment advice, no storing API secrets

## V1 proxy/import, avatar-proxy, avatar-backfill guardrail and avatar-mirror boundary

No skill grants authority to deploy or invoke a Cloudflare Worker, configure/use a
VPS proxy, start a browser scraper, run an import, add a schedule, or access an
external control plane. The named legacy proxy/import source containment covers only
`GET /api/proxy/phemex`, `cloudflare-worker/src/index.ts`, and the historical script
entrypoints listed in `arena-cf-worker-patterns/SKILL.md`. It is source-only and does
not stop or prove a deployed host, worker, proxy, queue, or schedule.

Anonymous `GET /api/avatar` and its `/api/v1/avatar` rewrite alias are separately held
to the same fixed `410` response with `Cache-Control`, `CDN-Cache-Control`, and
`Vercel-CDN-Cache-Control` `no-store` headers before query parsing, DNS lookup,
upstream fetch, or logging. Their matching proxy bypass preserves that response
contract only; it is not authority to use an upstream proxy. Registered helpers and
known UI/OG consumers no longer generate a proxy request: a proxy-required origin
without a mirror uses local, inline, or default fallback. Do not turn this into a claim
that all avatar browser/network loads are zero: existing Supabase mirrors and direct
allowed raw-avatar URLs may still render, while other avatar-related API paths/helpers,
adapters, and unlisted writers remain outside. This source-only boundary cannot clear
old CDN cache, stop older deployed code, or prove external state.

The canonical `GET /api/cron/backfill-avatars` route and its
`/api/v1/cron/backfill-avatars` rewrite alias resolve to the same source-only tombstone
handler, not permission to invoke a cron. It authenticates first: missing or invalid
service authentication returns `401`; valid authentication returns `410
CRON_EXECUTION_NOT_PUBLISHED`. Both paths have three `no-store` headers and return
before parameters, database access, logging, or upstream fetch. This cannot stop,
inspect, or prove a deployed host, external scheduler, or healthcheck. It does not
cover the separate avatar-proxy route, other avatar-related API paths/helpers, UI/read
RPCs, adapters, or unlisted writers.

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
