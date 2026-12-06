# Production-readiness gap analysis

Legend: ✅ done in this change · ⚠️ open (needs owner decision/infra) · P0 blocker, P1 important, P2 nice-to-have.

| # | Pri | Area | Gap | Status |
|---|-----|------|-----|--------|
| 1 | P0 | Security | Static handler served `server.js`, `lib/*`, `package.json`, `Dockerfile`, `*.bak`, docs etc. (only dotfiles blocked) | ✅ allowlist of public dirs/extensions |
| 2 | P0 | Data safety | `load()` silently re-seeded and overwrote `db.json` if it failed to parse (total data loss) | ✅ corrupt file moved aside, loud log |
| 3 | P0 | Data safety | `save()` was a non-atomic write (README claimed atomic) | ✅ temp file + rename |
| 4 | P0 | Security | JSON bodies unbounded by default (memory DoS) | ✅ 10 MB default cap |
| 5 | P1 | Reliability | No graceful shutdown; SIGTERM (Docker/systemd) could cut a write | ✅ SIGTERM/SIGINT flush + close |
| 6 | P1 | Reliability | No `unhandledRejection` handler; uncaught logs lacked stack | ✅ |
| 7 | P1 | Security | 500 responses leaked `e.message` | ✅ generic in production, stack logged |
| 8 | P1 | Testing | No automated tests wired to `npm test`; server untested | ✅ smoke tests (`test/`) + studio tests |
| 9 | P1 | CI | No CI | ✅ `.github/workflows/ci.yml` (syntax, tests on Node 18/20/22, docker build) |
| 10 | P1 | Hygiene | Tracked `.bak` files; `package.json` said UNLICENSED vs MIT LICENSE | ✅ |
| 11 | P1 | Privacy | `data/db.json` (real prospect contacts) is committed to git | ⚠️ move to private seed/untrack; history purge if repo goes public |
| 12 | P1 | Security | `Access-Control-Allow-Origin: *` on all API responses | ⚠️ restrict to own origin(s); verify auth is header-token only |
| 13 | P1 | Security | No HSTS/CSRF (HTTPS is via Caddy); README roadmap lists bcrypt/sessions/CSRF | ⚠️ set HSTS at proxy; review roadmap v1.1 |
| 14 | P1 | Scalability | Single JSON file DB, in-memory rate limiter, single process | ⚠️ acceptable for one tenant; plan Postgres before multi-instance |
| 15 | P2 | Maintainability | `server.js` is 5.6k lines / 250+ routes in one file | ⚠️ split into `lib/routes/*` incrementally |
| 16 | P2 | Docs | README opens with deploy section before the title/overview | ⚠️ reorder |
| 17 | P2 | Perf | Static files read fully into memory, no caching/ETag/range for mp4 | ⚠️ stream + Cache-Control |
| 18 | P2 | Observability | Plain `console.log`; no structured logs/metrics | ⚠️ |
| 19 | P2 | Accessibility | Not audited here | ⚠️ run axe/Lighthouse on key pages |

## Top improvements (next)
1. Untrack `data/db.json` and ship a sanitized seed (#11).
2. Lock CORS to your domain (#12).
3. Stream static assets with caching headers (#17).
4. Break up `server.js` and add route-level tests (#15).
5. Accessibility + Lighthouse pass (#19).
