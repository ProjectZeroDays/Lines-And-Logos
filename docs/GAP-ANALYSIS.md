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
| 11 | P1 | Privacy | `data/db.json` (live data incl. contacts, chats, emails) was committed | ✅ untracked + git-ignored; app seeds a fresh db on first run. ⚠️ **Contacts remain in git history — a manual purge (`git filter-repo`) is required before the repo is shared/public.** The built-in demo prospect list in `server.js` should also be reviewed |
| 12 | P1 | Security | `Access-Control-Allow-Origin: *` on all API responses | ✅ allowlist via `LL_ALLOWED_ORIGINS` (+ Capacitor origins); auth confirmed header-bearer only |
| 13 | P1 | Security | No HSTS/CSRF/session expiry | ✅ HSTS when behind https; CSRF n/a (no cookies, Bearer header); staff tokens expire (`LL_SESSION_DAYS`, default 30) and rotate at login. ⚠️ per-device sessions, 2FA enforcement remain roadmap |
| 14 | P1 | Scalability | Single JSON file DB, in-memory rate limiter, single process | ⚠️ acceptable for one tenant; plan Postgres before multi-instance |
| 15 | P2 | Maintainability | `server.js` was 5.6k lines / 250+ routes in one file | ✅ split into 12 ordered modules in `src/` sharing one `ctx` (generated mechanically with AST analysis; route table of 387 routes and all 172 parameterless GET responses verified identical to the original). ⚠️ modules are still large and coupled via `ctx`; next step is carving per-domain route files |
| 16 | P2 | Docs | README opens with deploy section before the title/overview | ✅ title first; new env vars documented |
| 17 | P2 | Perf | Static files read fully into memory, no caching/ETag/range for mp4 | ✅ streamed, ETag/304, Range, Cache-Control |
| 18 | P2 | Observability | Plain `console.log`; no structured logs/metrics | ✅ structured logs + request log. ⚠️ no metrics endpoint |
| 19 | P2 | Accessibility | Not audited | ✅ static audit + `assets/a11y.js` on all pages (skip link, main landmark, focus ring, reduced motion, control labels), alt text fixed. ⚠️ no axe/Lighthouse or contrast run yet |

## Top improvements (next)
1. Purge contacts from git history (`git filter-repo`) before sharing the repo (#11).
2. Carve `src/*` into smaller per-domain route modules with narrower context (#15).
3. Run axe/Lighthouse and fix contrast issues (#19).
4. Move to Postgres + shared rate limiting before multi-instance deploys (#14).
5. Add a metrics endpoint and per-route tests (#18).

## Update: simulated data removal
- ✅ Server seed now empty (no users, accounts, prospects, invoices, activity…); only settings and reusable templates (checklists, wiki SOPs) remain. `LL_DEMO_USERS` removed.
- ✅ `/api/forgot` no longer returns the reset link (account-takeover risk).
- ⚠️ Open: client-side demo mode in `assets/os.js` (`demoSeed`, `?demo=1`, `portal-views.js`, `affiliate.html`, `login.html` demo tokens) still ships sample data; simulated Stripe/QuickBooks/SMS modes remain labeled "simulated"; metrics endpoint, rate-limit eviction, axe contrast run, `npm audit` not done.


## Update: integrations, demo removal, hardening
Done: real Stripe (checkout/invoice/overview/webhook sig + idempotency), QuickBooks Online OAuth2 (state CSRF, token refresh, tax sync, revoke), Twilio SMS (+2FA, webhook sig); shared retrying HTTP client; secrets redacted from settings API; client-side demo mode/data removed (os.js, login, portal, affiliate, newsletter, golive); `/api/ready`, `/api/metrics`; rate limiter with eviction + public-write limiter; stricter login validation. Tests: 56 passing with mocked HTTP.
Remaining: contacts still exist in git history (manual purge needed); email delivery (outbox only); Postgres/multi-instance (QBO state and rate limits are in-memory); `npm audit` for capacitor/pkg needs lockfiles; axe/Lighthouse run not performed (browser could not reach a local server); frontend comparison with linesnlogos.kimi.page blocked (DNS unresolvable here).
