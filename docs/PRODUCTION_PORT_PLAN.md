# ZOGBEM — Selective Production Port Plan (`stage-2-3-marketplace-review` -> `charlesmiz/Zogbem`)

> **Repository Boundary Notice**
> No commits, pushes, merges, deployments, or database mutations have been performed against `charlesmiz/Zogbem` or any live Supabase project. This document prepares an exact, reviewable, selective transfer to execute **only after** the staging remediations are reviewed and approved.

---

## 1. Exact Inspected Commit SHAs

| Repository | Branch / Ref | Inspected Commit SHA | Notes |
| --- | --- | --- | --- |
| **Production Reference** (`charlesmiz/Zogbem`) | `main` | `eee7d398daffe512f538218d22ad9914eda08a0e` | Latest inspected commit: `"fix(legal): add governing courts placeholder to legal config"`. Contains migrations `0001`–`0012` (141 tracked files). |
| **Staging Baseline** (`charlesmiz/stage-2-3-marketplace-review`) | `main` | `ddb1085eaaecf7e0e55ab95c531858ade470f774` | Baseline before Stage 2 & Stage 3 security remediation work. |
| **Staging Remediation Commit** (`charlesmiz/stage-2-3-marketplace-review`) | `main` | `92eaaaae6944607ac6e6aac6aa0f0409572bac0f` | Initial Stage 2 & Stage 3 security remediation commit. |
| **Reviewed Staging Correction Base** (`charlesmiz/stage-2-3-marketplace-review`) | `main` | `57a0f4dde63dd95f9ca5444f705d68469e5b00fd` | Trigger-permission and fenced-claim correction commit; final dispatch lock-ordering correction (`ride_requests -> ride_request_stage_dispatches` in `complete_matching_stage_dispatch()`) is applied on top of this commit. |

---

## 2. New Files to Add to `charlesmiz/Zogbem` (44 Files)

### CI & Operational Documentation (2)
- `.github/workflows/ci.yml`
- `docs/MARKETPLACE_SCHEDULER.md`

### Database Migrations (3)
- `supabase/migrations/0013_stage2_stage3_marketplace_schema.sql`
- `supabase/migrations/0014_stage2_stage3_marketplace_rpcs.sql`
- `supabase/migrations/0015_stage2_stage3_security_remediation.sql`

### Server Marketplace, Admin & Realtime Libraries (15)
- `src/lib/admin/fares.ts`
- `src/lib/admin/landmarks.ts`
- `src/lib/admin/monitoring.ts`
- `src/lib/marketplace/config.ts`
- `src/lib/marketplace/cron-auth.ts`
- `src/lib/marketplace/customer-views.ts`
- `src/lib/marketplace/dispatcher.ts`
- `src/lib/marketplace/fares.ts`
- `src/lib/marketplace/geo.ts`
- `src/lib/marketplace/matching.ts`
- `src/lib/marketplace/projections.ts`
- `src/lib/marketplace/rider-availability.ts`
- `src/lib/marketplace/rider-views.ts`
- `src/lib/marketplace/trip-rules.ts`
- `src/lib/realtime/rider-subscriptions.ts`

### API Route Handlers (23)
- `src/app/api/admin/landmarks/route.ts`
- `src/app/api/admin/landmarks/[landmarkId]/route.ts`
- `src/app/api/admin/monitoring/route.ts`
- `src/app/api/admin/monitoring/[requestId]/close/route.ts`
- `src/app/api/admin/monitoring/reports/[reportId]/route.ts`
- `src/app/api/admin/route-fares/route.ts`
- `src/app/api/admin/route-fares/[priceId]/route.ts`
- `src/app/api/admin/zone-fares/route.ts`
- `src/app/api/admin/zone-fares/[priceId]/route.ts`
- `src/app/api/cron/marketplace/route.ts`
- `src/app/api/customer/catalog/route.ts`
- `src/app/api/customer/fare-guidance/route.ts`
- `src/app/api/customer/offers/[offerId]/respond/route.ts`
- `src/app/api/customer/requests/route.ts`
- `src/app/api/customer/requests/[requestId]/route.ts`
- `src/app/api/customer/requests/[requestId]/cancel/route.ts`
- `src/app/api/rider/availability/route.ts`
- `src/app/api/rider/location/route.ts`
- `src/app/api/rider/requests/route.ts`
- `src/app/api/rider/requests/[requestId]/lifecycle/route.ts`
- `src/app/api/rider/requests/[requestId]/respond/route.ts`
- `src/app/api/rides/[requestId]/feedback/route.ts`
- `src/app/api/rides/[requestId]/reports/route.ts`

### Automated Test Suite (1)
- `tests/stage2-stage3-marketplace.test.ts`

---

## 3. Existing Files in `charlesmiz/Zogbem` to Modify (27 Files) & Remove (1 File)

### Configuration & Hygiene (2 modified, 1 removed)
- **Modify** `.env.example` — Documents `CRON_SECRET` (server-only bearer secret for `/api/cron/marketplace`).
- **Modify** `.gitignore` — Ignores `*.tsbuildinfo` and `.vercel/`.
- **Remove from Git tracking** `tsconfig.tsbuildinfo` — Build artifact currently tracked in `charlesmiz/Zogbem`; untrack via `git rm tsconfig.tsbuildinfo`.

### Server Auth, Config, Supabase Admin & Types (4)
- `src/config/server-env.ts` — Adds `getCronSecret()` server-only accessor.
- `src/lib/auth/server-auth.ts` — Adds `isRiderOperationallyVerified()` and enforces completed operational verification in `requireRiderSession({ requireApproved: true })`.
- `src/lib/supabase/admin.ts` — Supports service-role marketplace maintenance/dispatch helper calls.
- `src/types/database.ts` — Adds Stage 2 & Stage 3 table/RPC/enum types (`availability_status`, `free_expires_at`, `requires_fresh_location_for_free`, `ride_requests`, `offers`, `request_notifications`, `trip_feedback`, `trip_problem_reports`, etc.).

### App Router Portal Pages (3)
- `src/app/page.tsx` — Wires customer discovery, active ride, and ride history initial state while preserving the `/` customer portal structure.
- `src/app/rider/page.tsx` — Enforces completed operational verification and hydrates initial availability from `get_my_rider_availability()`.
- `src/app/admin/page.tsx` — Wires fare guidance, landmarks, and marketplace monitoring data loaders while preserving Batch 2C rider review.

### UI Components & Shells (16)
- `src/components/admin/AdminFareSections.tsx`
- `src/components/admin/AdminGeographySections.tsx`
- `src/components/admin/AdminMonitoringAndGovernance.tsx`
- `src/components/admin/types.ts`
- `src/components/customer/CustomerActiveRideFlow.tsx`
- `src/components/customer/CustomerDiscoveryFlow.tsx`
- `src/components/customer/CustomerRidesHistory.tsx`
- `src/components/customer/types.ts`
- `src/components/rider/RiderDashboard.tsx`
- `src/components/rider/RiderHistoryAndProfile.tsx`
- `src/components/rider/RiderRequestNegotiation.tsx`
- `src/components/rider/RiderTripOperations.tsx`
- `src/components/rider/types.ts`
- `src/components/shells/AdminShell.tsx`
- `src/components/shells/CustomerShell.tsx`
- `src/components/shells/RiderShell.tsx`

### Existing Tests Updated for New Columns & Migration 0015 (2)
- `tests/admin-rider-review-batch-2c.test.ts` — Adds new Stage 2 `riders` fixture columns (`availability_status`, `free_expires_at`, `current_latitude`, etc.) to existing typed mock rows.
- `tests/ui-reconciliation-invariants.test.ts` — Extends expected migration sequence check to `0001`–`0015`.

---

## 4. Files to EXCLUDE from Production Transfer

Do **NOT** copy any of the following into `charlesmiz/Zogbem`:

1. `docs/archive/stage-2-3-implementation-prompt.txt` — Archived staging prompt text.
2. `docs/PRODUCTION_PORT_PLAN.md` — Staging-to-production transfer plan (keep in staging/review docs only unless you intentionally want it in production history).
3. `docs/production-port/**` — Transfer manifest and helper README.
4. `.aistudio/**` — Container/platform artifacts.
5. `.next/**`, `.next-dev/**`, `next-env.d.ts`, `tsconfig.tsbuildinfo` — Local build/dev artifacts.
6. `src/config/legal.ts` — **Preserve production verbatim** (see Section 6).
7. `src/components/public/PublicSiteChrome.tsx` — **Preserve production verbatim** (see Section 6).
8. `tests/public-pages-and-legal.test.ts` — **Preserve production verbatim** (see Section 6).
9. `tsconfig.json` — **Preserve production verbatim** (staging copy only differs by `.next-dev/types/**/*.ts` appended during dev runs).

---

## 5. Required Database Migration Order

`charlesmiz/Zogbem` currently contains migrations `0001` through `0012`. After verifying `0001`–`0012` are applied cleanly in the target Supabase environment (testing on an isolated staging Supabase project first!), apply the three forward-only migrations in strict numerical order:

1. `supabase/migrations/0013_stage2_stage3_marketplace_schema.sql`
2. `supabase/migrations/0014_stage2_stage3_marketplace_rpcs.sql`
3. `supabase/migrations/0015_stage2_stage3_security_remediation.sql`

### Mandatory Pre-Flight Check Before Applying `0015` on an Existing Database
Migration `0015` includes a non-destructive `DO $$` pre-check before creating the partial unique index `uq_ride_requests_one_active_per_customer`. If any customer currently has >1 active request (`status IN ('open', 'negotiating', 'agreed', 'rider_en_route', 'in_progress')`), `0015` intentionally aborts with an explicit error rather than silently mutating rows. Run this read-only diagnostic before applying `0015`:

```sql
SELECT customer_id, count(*) AS active_count, array_agg(id ORDER BY created_at) AS request_ids
FROM public.ride_requests
WHERE status IN ('open', 'negotiating', 'agreed', 'rider_en_route', 'in_progress')
GROUP BY customer_id
HAVING count(*) > 1;
```

### Operational Verification Check Before Enabling Live Traffic
Migration `0015` removes the legacy verification exemption in `app_private.is_approved_rider()` without altering existing `public.riders` rows. Run this read-only query to see if any currently approved riders still need admin verification completion before they can go Free:

```sql
SELECT profile_id, approval_status, verification_status, legacy_verification_review_required,
       contact_verified_at, identity_verified_at, eligibility_verified_at
FROM public.riders
WHERE approval_status = 'approved'
  AND NOT (
    verification_status = 'verified'
    AND legacy_verification_review_required = FALSE
    AND contact_verified_at IS NOT NULL
    AND identity_verified_at IS NOT NULL
    AND eligibility_verified_at IS NOT NULL
  );
```

---

## 6. Independent Changes in `charlesmiz/Zogbem` That MUST Be Preserved Verbatim

The following production assets and recent commits in `charlesmiz/Zogbem` (`eee7d398daffe512f538218d22ad9914eda08a0e`) are **independent of Stage 2 & Stage 3** and must remain untouched during the port:

- `src/config/legal.ts` (including commit `eee7d398daffe512f538218d22ad9914eda08a0e` adding the governing courts placeholder and your production legal contact details).
- `src/components/public/PublicSiteChrome.tsx`
- `src/app/about/page.tsx`, `src/app/privacy/page.tsx`, `src/app/terms/page.tsx`
- `tests/public-pages-and-legal.test.ts`
- Brand icons & logos (`public/favicon.ico`, `public/favicon-32x32.png`, `public/apple-touch-icon.png`, `public/logo.png`, `public/logo.svg`, `public/logo-wordmark.svg`, `src/app/icon.svg`)
- `tsconfig.json`, `next.config.mjs`, `package.json`, `bun.lock`, `src/app/layout.tsx`, `src/app/globals.css`, `src/middleware.ts`
- Migrations `0001` through `0012` (all byte-for-byte identical between staging and production; NEVER edit historical migrations).
- Batch 1.5B security hardening, open rider registration (Migration `0011`), geographic catalogue (Batch 2B), and Batch 2C rider application review.

---

## 7. Potential Conflicts & Resolution Steps

| Area | Potential Conflict | Exact Resolution |
| --- | --- | --- |
| `src/config/legal.ts`, `src/components/public/PublicSiteChrome.tsx`, `tests/public-pages-and-legal.test.ts` | Staging had earlier formatting/helper differences vs production commit `eee7d398`. | **Excluded from manifest.** Do not copy these 3 files from staging; keep `charlesmiz/Zogbem`'s versions verbatim. |
| `tsconfig.json` | Next.js dev run added `.next-dev/types/**/*.ts` in staging. | **Excluded from manifest.** Keep `charlesmiz/Zogbem`'s `tsconfig.json` verbatim. |
| `tsconfig.tsbuildinfo` | Tracked in `charlesmiz/Zogbem` (`eee7d398`), deleted and gitignored in staging. | Run `git rm tsconfig.tsbuildinfo` on the production port branch alongside updating `.gitignore`. |
| `tests/admin-rider-review-batch-2c.test.ts` | TypeScript strict mode requires the new `riders` columns from `src/types/database.ts` in test fixture objects. | Included in `modifyFiles`; verify `npm test` passes all Batch 2C tests unchanged in behavior. |
| `src/app/rider/page.tsx` & `src/components/shells/RiderShell.tsx` | Stage 2 & 3 remove legacy verification exemption in live dashboard gating while keeping pending/rejected/suspended application status flows intact. | Verify Batch 2C admin review and `rider-registration-migration-0011.test.ts` both pass after port. |

---

## 8. Required Environment Variables & Scheduler Setup

Configure these variables in Vercel (Production & Preview as appropriate) before deploying the ported branch. **Do NOT commit any secret values to Git.**

| Variable | Scope | Required? | Purpose |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Public / Build-time | Yes (existing) | Supabase project URL. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public / Build-time | Yes (existing) | Supabase public anon key (subject to RLS). |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only | Yes (existing) | Service-role key for server-side matching dispatcher & cron maintenance. Never prefix with `NEXT_PUBLIC_`. |
| `CRON_SECRET` | Server-only | **Yes (NEW)** | Minimum 24-character cryptographically random secret authorizing `POST`/`GET /api/cron/marketplace` via `Authorization: Bearer <CRON_SECRET>`. Generate via `openssl rand -hex 32`. |
| `NEXT_PUBLIC_PILOT_AREA_CODE` | Public / Build-time | Optional (existing) | Pilot area default (e.g. `ilorin_pilot` / `ilorin-pilot-1`). |

### 1-Minute Marketplace Scheduler Setup
Configure a 1-minute scheduler hitting `POST https://<your-production-domain>/api/cron/marketplace` with header `Authorization: Bearer <CRON_SECRET>` using one of the options documented in `docs/MARKETPLACE_SCHEDULER.md` (Vercel Pro Cron, Vercel Hobby + GitHub Actions / Cron-Job.org / Upstash QStash, or Supabase `pg_cron` + `pg_net`). Note: `vercel.json` intentionally omits a sub-daily cron entry so Hobby deployments never fail validation.

---

## 9. Exact Selective Transfer Commands (Execute ONLY After Approval)

Run the following on a clean workstation once the staging workspace has been committed to `charlesmiz/stage-2-3-marketplace-review` and approved for production integration:

```bash
# 1. Clone both repos cleanly (side by side)
git clone https://github.com/charlesmiz/Zogbem.git zogbem-prod
git clone https://github.com/charlesmiz/stage-2-3-marketplace-review.git zogbem-staging

# 2. Verify production base commit and create a dedicated integration branch
cd zogbem-prod
git checkout main
git rev-parse HEAD   # Confirm eee7d398daffe512f538218d22ad9914eda08a0e (or latest reviewed main)
git checkout -b feat/stage2-stage3-marketplace-remediated

# 3. Copy ONLY the manifest-approved addFiles and modifyFiles from staging
node -e "
const fs = require('fs');
const path = require('path');
const manifest = JSON.parse(fs.readFileSync('../zogbem-staging/docs/production-port/MANIFEST.json', 'utf8'));
for (const rel of [...manifest.addFiles, ...manifest.modifyFiles]) {
  const src = path.join('../zogbem-staging', rel);
  const dst = path.join('.', rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}
console.log('Copied', manifest.addFiles.length, 'new files and', manifest.modifyFiles.length, 'modified files.');
"

# 4. Untrack legacy build artifact
git rm --ignore-unmatch tsconfig.tsbuildinfo

# 5. Inspect exact diff to confirm zero excluded files leaked in
git status --short
git diff --stat -- src/config/legal.ts src/components/public/PublicSiteChrome.tsx tests/public-pages-and-legal.test.ts tsconfig.json
# (Expected: empty output — all 4 files preserved verbatim from production)
```

---

## 10. Final Integration Verification Checklist

Execute every check in order before merging the PR into `charlesmiz/Zogbem` `main`:

1. **Isolated Staging Supabase Migration Test (Live PostgreSQL)**
   - Apply `0013`, `0014`, and `0015` in order on a clean or cloned staging Supabase project (with `0001`–`0012` already applied).
   - Verify with live SQL/RPC tests:
     - `set_rider_availability()` and `refresh_rider_location()` reject spoofed `p_zone_id` / `p_in_service_area = TRUE` when coordinates fall outside active `zones.boundary_geojson` polygons, and auto-set Free riders Offline when moving outside active coverage.
     - `validate_ride_request_insert()` succeeds for an authenticated customer without helper-function permission errors, rejects invalid or out-of-zone pickup coordinates, rejects missing directional fare guidance when `require_fare_guidance_for_request = true`, and allows it when toggled to `false`.
     - `guard_riders_update()` allows verified rider updates without helper-function permission errors while preserving `SECURITY INVOKER` protected-field checks and keeping `is_rider_verified_and_approved(UUID)` revoked from `authenticated`.
     - Partial unique index `uq_ride_requests_one_active_per_customer` rejects concurrent duplicate active customer requests with SQLSTATE `23505`.
     - Direct `SELECT` on `public.ride_requests` by an un-matched notified rider returns 0 rows; `public.get_rider_incoming_requests()` returns ONLY masked pre-agreement fields without `pickup_latitude`, `pickup_longitude`, `pickup_note`, `pickup_landmark_id`, or customer PII.
     - Direct `SELECT` of `admin_notes`, `resolved_by_admin_id`, `resolved_at` or `UPDATE` on `public.trip_problem_reports` by `authenticated` raises a permission error; `admin_list_trip_problem_reports()` and `admin_update_trip_problem_report()` succeed for admins and atomically insert an `admin_audit_logs` row.
     - Legacy-unverified riders (`legacy_verification_review_required = true` or missing any verification timestamp) are blocked by `is_approved_rider()`, `set_rider_availability()`, and acceptance RPCs.
     - `claim_matching_stage_dispatch()` issues a unique `claim_token` per claim/reclamation, `write_matching_stage_notifications()` rejects stale tokens with zero rows written and enforces the max-5-per-stage batch cap, and `complete_matching_stage_dispatch()` only completes/releases matching `claim_token` ownership.
2. **Automated Code & Build Gates on Port Branch**
   - `bun install --frozen-lockfile`
   - `npm run lint`
   - `npx tsc --noEmit`
   - `npm test` (all test suites, including `public-pages-and-legal.test.ts`, `admin-rider-review-batch-2c.test.ts`, `rider-registration-migration-0011.test.ts`, `ui-reconciliation-invariants.test.ts`, and `stage2-stage3-marketplace.test.ts`)
   - `npm run build`
3. **Production Deployment Smoke Checks**
   - Configure `CRON_SECRET` in Vercel and deploy preview/production.
   - Verify HTTP 200 on `/`, `/rider`, `/admin`, `/about`, `/privacy`, `/terms`.
   - Verify `POST /api/cron/marketplace` returns `401` without `Authorization: Bearer <CRON_SECRET>` and `200` with the valid secret.
   - Enable the 1-minute external or Vercel Pro scheduler and confirm maintenance heartbeats succeed cleanly.
