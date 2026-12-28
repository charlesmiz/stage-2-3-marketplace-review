# ZOGBEM — Marketplace Maintenance Scheduler Operations Guide

## Overview

ZOGBEM enforces server-clock expiry and staged matching radius expansion via two server-side primitives:

1. **PostgreSQL RPC `public.process_marketplace_maintenance()`** (`service_role` only):
   - Marks Free riders whose server `free_expires_at` has elapsed (or whose operational verification is no longer valid) `offline`.
   - Marks Free riders whose foreground GPS exceeds `app_config.rider_location_stale_minutes` (default `10` min) or falls outside active `public.zones.boundary_geojson` polygons `offline`.
   - Expires overdue `pending` offers and unmatched `open`/`negotiating` ride requests + notifications, writing immutable audit records into `public.events`.
2. **HTTP Endpoint `GET|POST /api/cron/marketplace`**:
   - Protected by `Authorization: Bearer <CRON_SECRET>` using timing-safe comparison (`crypto.timingSafeEqual`).
   - Invokes `public.process_marketplace_maintenance()` and advances matching stages (`1.0 km -> 1.5 km -> 2.0 km` per `public.app_config`) using atomic one-batch-per-stage PostgreSQL dispatch locks (`public.claim_matching_stage_dispatch`).

**Important:** Even if the scheduler is delayed, PostgreSQL acceptance and availability RPCs (`rider_accept_ride_request`, `submit_rider_counteroffer`, `accept_ride_offer`, `get_my_rider_availability`) independently revalidate expiry, GPS freshness, and active zone membership at transaction time. Scheduled maintenance is required so unmatched requests expire cleanly and advance stages even when no customer or rider browser tab is open.

---

## Required Environment Variables (Vercel / Host)

Configure the following server-only variables in your deployment environment (never expose them as `NEXT_PUBLIC_*` and never commit actual values to Git):

| Variable | Scope | Purpose |
| --- | --- | --- |
| `CRON_SECRET` | Server-only | High-entropy shared secret (at least 32 random bytes, e.g. `openssl rand -hex 32`) required in `Authorization: Bearer <CRON_SECRET>` for `/api/cron/marketplace`. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only | Used strictly inside server-side marketplace dispatch and maintenance (`src/lib/supabase/admin.ts`). |
| `NEXT_PUBLIC_SUPABASE_URL` | Public / Server | Supabase project URL. |

---

## Scheduling Options (1-Minute Cadence)

> **Vercel Hobby Plan Warning:** Vercel Hobby plans only permit daily cron jobs (`0 0 * * *`) and reject per-minute cron schedules (`* * * * *`) during deployment. For that reason, this repository intentionally does **not** hardcode a per-minute `crons` entry inside `vercel.json`.

Choose the option that matches your deployment plan:

### Option A — Vercel Pro Plan Cron (Native)

If deploying on **Vercel Pro**, add the following to `vercel.json` in your production deployment:

```json
{
  "crons": [
    {
      "path": "/api/cron/marketplace",
      "schedule": "* * * * *"
    }
  ]
}
```

Vercel automatically sends `Authorization: Bearer ${CRON_SECRET}` when `CRON_SECRET` is configured in the Vercel project environment variables.

### Option B — External Free Scheduler (Vercel Hobby Compatible)

Use any free HTTPS cron service (e.g., cron-job.org, Cloudflare Workers Cron Trigger, or UptimeRobot / Better Stack heartbeat) configured on a **1-minute interval**:

- **Method:** `POST` (or `GET`)
- **URL:** `https://<your-zogbem-domain>/api/cron/marketplace`
- **Header:** `Authorization: Bearer <CRON_SECRET>`
- **Timeout:** `15 seconds`

### Option C — Supabase `pg_cron` + `pg_net` (Optional In-Database Schedule)

If `pg_cron` and `pg_net` are enabled on your Supabase project, you can schedule `public.process_marketplace_maintenance()` directly every minute for expiry cleanup, and optionally invoke `/api/cron/marketplace` via `pg_net` for staged matching expansion.

---

## Verification Check

Test against your staging deployment (never paste real secrets into logs or chat):

```bash
curl -i -X POST \
  -H "Authorization: Bearer $CRON_SECRET" \
  https://<your-staging-domain>/api/cron/marketplace
```

Expected response:
- **Without / invalid secret:** `401 Unauthorized`
- **With valid `CRON_SECRET`:** `200 OK` JSON summary containing `expiredFreeRiders`, `expiredStaleRiders`, `expiredOffers`, `expiredRequests`, `expandedRequests`, `newNotificationsSent`, and `ranAt`.
