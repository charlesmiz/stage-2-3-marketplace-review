# ZOGBEM — Batch 1.5B Corrective Security Review & Remediation Report

**Date**: 2026-12-20  
**Scope**: Batch 1.5B Corrective Security Pass (Findings A–E)  
**Mode**: Additive SQL migration (`0009`) + TypeScript RPC wrapper hardening + regression tests (no live DB execution, no deployment, no Stage 2 features)

---

## 1. Executive Summary & Root-Cause Findings (A–E)

Following the independent security review of Batch 1.5B (`0008_database_security_hardening.sql` and `src/lib/marketplace/security-guards.ts`), five concrete root causes were confirmed across migrations `0001`–`0008` and the application RPC wrapper:

| Area | Root Cause Identified Before `0009` | Risk / Impact |
|---|---|---|
| **A. Offer insertion race** | `app_private.validate_offer_insert()` read `public.ride_requests` using an unlocked `SELECT`. Under PostgreSQL `READ COMMITTED`, a concurrent `INSERT INTO public.offers` could read `status = 'negotiating'`, `matched_rider_id IS NULL`, and `has_accepted_offer = FALSE` while `public.accept_ride_offer()` was committing an acceptance, allowing a stale `pending` offer to be inserted after the ride was already agreed. Additionally, running `SELECT ... FOR UPDATE` directly inside a `SECURITY INVOKER` trigger would fail RLS for riders (who have `SELECT` but no `UPDATE` policy on `public.ride_requests`). | Concurrent offer insertion could slip past mutual-agreement locking and attach new pending offers to an already-agreed ride request. |
| **B. Privileged-context security** | 1. `app_private.is_privileged_db_context()` consulted the GUC `pg_catalog.current_setting('role', true) = 'service_role'` instead of relying solely on `current_user`, did not explicitly deny `'anon'`, `'authenticated'`, `'authenticator'`, and relied on default `SECURITY INVOKER` rather than declaring it explicitly.<br>2. Trigger-only `SECURITY DEFINER` helpers (`app_private.has_accepted_offer`, `app_private.is_rider_notified_and_approved`) were granted `EXECUTE` to `authenticated` without a `pg_trigger_depth() > 0` check, allowing direct SQL probing.<br>3. The 10 trigger functions in `app_private` omitted explicit `REVOKE ALL ... FROM PUBLIC, anon, authenticated`.<br>4. `public.ensure_customer_profile()` (`SECURITY DEFINER`, `0007`) checked `profiles.account_status = 'active'` but did not verify `customers.status = 'active'` before updating an existing customer row, bypassing `guard_customers_update()` when `customers.status` alone was suspended.<br>5. `app_private.guard_riders_update()` relied on RLS for the non-anonymous check rather than also enforcing `app_private.is_non_anonymous_authenticated()` inside the trigger. | Unnecessary GUC trust, probeable internal helpers, and a suspended-customer RPC edge case. |
| **C. RLS policy completeness, schema, function & sequence privileges** | 1. **Critical `anon` regression**: Five `anon, authenticated` catalog/config `SELECT` policies from `0005` (`zones_read_active`, `landmarks_read_verified_active`, `route_prices_read_active`, `zone_prices_read_active`, `app_config_read_public`) still contained `OR public.is_active_admin()`. Because `0008` revoked `EXECUTE` on `public.is_active_admin()` from `anon`, any `anon` `SELECT` against those 5 public tables would fail with `permission denied for function is_active_admin`.<br>2. Six legacy `FOR ALL` admin policies from `0005` (`profiles_admin_manage_all`, `customers_admin_manage_all`, `riders_admin_manage_all`, `ride_requests_admin_all`, `offers_admin_all`, `request_notifications_admin_all`) remained broader than `0008`'s minimal `authenticated` table grants (which revoked `DELETE` on all tables and `INSERT` on `profiles`, `customers`, `riders`, `offers`, `request_notifications`).<br>3. `events_admin_insert_only` did not constrain `actor_role = 'admin'`, `actor_user_id = auth.uid()`, and `actor_customer_id IS NULL`.<br>4. `ride_requests_customer_insert_own` did not mirror `cancelled_by_role IS NULL AND cancellation_reason IS NULL` in RLS.<br>5. `CREATE` on `public`/`app_private` and default template sequence grants (`ALL ON ALL SEQUENCES`) had not been explicitly revoked from `PUBLIC, anon, authenticated`. | Broken anonymous public-catalog reads after `0008`; overly broad dormant `FOR ALL` / `DELETE` RLS policies; unhardened default schema/sequence privileges. |
| **D. RPC wrapper (`acceptRideOfferWithClient`)** | `acceptRideOfferWithClient()` in `src/lib/marketplace/security-guards.ts` did not validate `offerId` as a UUID before calling `supabase.rpc()`, cast `data[0] as AcceptedRideOfferResult` without runtime validation of field types/fare/status/timestamps/offer match, and did not wrap `supabase.rpc()` in `try/catch` to handle thrown network/client exceptions safely. | Invalid inputs hit the database unnecessarily; malformed RPC payloads could pass unchecked into application state; unexpected rejections could bubble unhandled or leak internal details. |
| **E. Location & fare-guidance validation** | In `app_private.validate_ride_request_insert()` (`BEFORE INSERT`, which runs *before* `NOT NULL` and `CHECK` constraints in PostgreSQL), nullable comparisons using `<>`, `<=`, `>` (`NEW.pickup_zone_id <> v_pickup_zone_id`, `NEW.dropoff_zone_id <> v_dropoff_zone_id`, `NEW.pilot_area_code <> v_pickup_pilot_area`, `v_pickup_pilot_area <> v_dropoff_pilot_area`, `NEW.expires_at <= ...`) evaluate to `UNKNOWN` when `NULL`, allowing `NULL` values to skip trigger guards. Furthermore, fare-guidance lookup used `LIMIT 1`, which would silently hide duplicate active pricing rows if a uniqueness constraint were ever bypassed or altered. | Null-comparison bypasses inside `BEFORE INSERT` validation and silent masking of anomalous duplicate pricing records. |

---

## 2. Corrections Applied

### A. Offer Insertion Race (`supabase/migrations/0009_batch_1_5b_security_corrections.sql`)
- Added narrow trigger-only `SECURITY DEFINER` helper `app_private.lock_and_get_ride_request_for_offer(p_ride_request_id UUID)` (`SET search_path = ''`):
  - Enforces `IF pg_catalog.pg_trigger_depth() = 0 THEN RAISE EXCEPTION ... USING ERRCODE = '42501';` so it cannot be called directly outside a trigger.
  - Locks the parent `public.ride_requests` row using `SELECT ... FROM public.ride_requests rr WHERE rr.id = p_ride_request_id FOR UPDATE;` (matching `public.accept_ride_offer()`'s parent-before-child lock order to avoid deadlocks).
  - Evaluates `has_accepted_offer` under that `FOR UPDATE` row lock.
- Updated `app_private.validate_offer_insert()` (`SECURITY INVOKER`):
  - Performs pre-lock caller authorization for non-privileged callers so unauthorized users cannot acquire `FOR UPDATE` locks on unrelated ride requests.
  - Calls `app_private.lock_and_get_ride_request_for_offer(NEW.ride_request_id)` before checking request existence, `status IN ('open', 'negotiating')`, `matched_rider_id IS NULL`, `expires_at > now()`, `NOT has_accepted_offer`, approved+notified target rider, null-safe counteroffer parent checks, and null-safe `NEW.expires_at` checks.

### B. Privileged-Context Security (`supabase/migrations/0009_batch_1_5b_security_corrections.sql`)
- Hardened `app_private.is_privileged_db_context()`:
  - Explicitly declared `SECURITY INVOKER` with `SET search_path = ''`.
  - Removed `pg_catalog.current_setting('role', true) = 'service_role'`.
  - Explicitly denies `current_user NOT IN ('anon', 'authenticated', 'authenticator')` before allowing `current_user IN ('service_role', 'postgres', 'supabase_admin')` or `pg_roles` (`rolsuper OR rolbypassrls`).
- Explicitly declared `SECURITY INVOKER` on `app_private.is_non_anonymous_authenticated()`, `app_private.is_privileged_or_admin()`, `app_private.guard_riders_update()`, `app_private.validate_offer_insert()`, and `app_private.validate_ride_request_insert()`.
- Added `pg_catalog.pg_trigger_depth() = 0` guards to `app_private.has_accepted_offer(UUID)` and `app_private.is_rider_notified_and_approved(UUID, UUID)` so they cannot be invoked directly as probing oracles.
- Explicitly executed `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated;` across all 10 `app_private` trigger functions.
- Added `app_private.is_non_anonymous_authenticated()` inside `app_private.guard_riders_update()`.
- Hardened `public.ensure_customer_profile(TEXT, TEXT)` to check existing `public.customers.status = 'active'` (and gate `ON CONFLICT DO UPDATE` with `WHERE public.customers.status = 'active'`) so suspended customer records cannot be updated via the `SECURITY DEFINER` RPC.

### C. RLS Policy Completeness, Schema & Sequence Hardening (`supabase/migrations/0009_batch_1_5b_security_corrections.sql`)
- **Fixed `anon` catalog/config reads**: Replaced `zones_read_active`, `landmarks_read_verified_active`, `route_prices_read_active`, `zone_prices_read_active`, and `app_config_read_public` to remove `OR public.is_active_admin()`. Admins retain full visibility via their `TO authenticated` admin policies.
- **Replaced 6 overly broad `FOR ALL` admin policies (no `CASCADE`)**:
  - `profiles_admin_manage_all` -> `profiles_admin_update` (`FOR UPDATE`; admin `SELECT` covered by `profiles_select_own_or_admin`).
  - `customers_admin_manage_all` -> `customers_admin_update` (`FOR UPDATE`; admin `SELECT` covered by `customers_select_own_or_admin`).
  - `riders_admin_manage_all` -> `riders_admin_update` (`FOR UPDATE`; admin `SELECT` covered by `riders_select_own_or_admin`).
  - `ride_requests_admin_all` -> `ride_requests_admin_select`, `ride_requests_admin_insert`, `ride_requests_admin_update` (no `DELETE`).
  - `offers_admin_all` -> `offers_admin_select` (`FOR SELECT` only).
  - `request_notifications_admin_all` -> `request_notifications_admin_select`, `request_notifications_admin_update` (no `INSERT`/`DELETE`).
- **Tightened insert policies**:
  - `events_admin_insert_only` now enforces `app_private.is_active_admin() AND actor_role = 'admin' AND actor_user_id = auth.uid() AND actor_customer_id IS NULL`.
  - `ride_requests_customer_insert_own` now explicitly enforces `cancelled_by_role IS NULL AND cancellation_reason IS NULL`.
- **Schema & sequence grants**:
  - `REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;`
  - `REVOKE ALL ON SCHEMA app_private FROM PUBLIC, anon;` and `REVOKE CREATE ON SCHEMA app_private FROM authenticated;` (preserving `USAGE` for `authenticated, service_role`).
  - `REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;` and `REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM PUBLIC, anon, authenticated;` (all 15 active tables use UUID or TEXT primary keys, so zero sequences are needed by `anon`/`authenticated`).

### D. RPC Wrapper Hardening (`src/lib/marketplace/security-guards.ts`)
- Added `isValidUuid(value)` and reject any non-UUID `offerId` (including empty, whitespace-padded, or malformed strings) with `{ ok: false, status: 400, code: 'invalid_offer_id' }` **before** invoking `supabase.rpc()`.
- Added `parseAcceptedRideOfferResult(data, expectedOfferId)` with zero TypeScript `as` assertions:
  - Requires a 1-element array containing a plain object.
  - Validates `ride_request_id`, `offer_id` (matching `expectedOfferId` case-insensitively), and `matched_rider_id` as valid UUIDs.
  - Validates `agreed_fare_ngn` as a positive finite safe integer (`> 0`).
  - Validates `status === 'agreed'`.
  - Validates `customer_agreed_at` and `rider_agreed_at` as parseable non-empty timestamp strings.
  - Strips any unexpected properties by returning a freshly constructed `AcceptedRideOfferResult`.
- Wrapped `supabase.rpc('accept_ride_offer', ...)` in `try/catch` and validated the returned object shape so thrown exceptions or malformed payloads return safe generic errors (`500`, `offer_acceptance_unexpected_error` / `offer_acceptance_invalid_response`) without leaking internals.
- Mapped PostgreSQL error codes cleanly (`40001`/`23505` -> `409`, `42501` -> `403`, `P0002` -> `404`, `22023`/`22P02` -> `400`, fallback -> `400`).
- Preserved ordinary RLS Supabase client usage (`service_role` is never referenced).

### E. Location & Fare-Guidance Validation (`supabase/migrations/0009_batch_1_5b_security_corrections.sql`)
- Updated `app_private.validate_ride_request_insert()` (`SECURITY INVOKER`):
  - Added explicit null-safe checks for `vehicle_type IS DISTINCT FROM 'okada'`, `pickup_landmark_id IS NULL OR dropoff_landmark_id IS NULL`, `pickup_landmark_id IS NOT DISTINCT FROM dropoff_landmark_id`, and `proposed_fare_ngn IS NULL OR proposed_fare_ngn <= 0`.
  - Replaced all nullable `<>` comparisons with `IS DISTINCT FROM` (`v_pickup_pilot_area IS DISTINCT FROM v_dropoff_pilot_area`, `NEW.pickup_zone_id IS DISTINCT FROM v_pickup_zone_id`, `NEW.dropoff_zone_id IS DISTINCT FROM v_dropoff_zone_id`, `NEW.pilot_area_code IS DISTINCT FROM v_pickup_pilot_area`).
  - Added explicit `NEW.status IS NULL` and `NEW.expires_at IS NULL` guards for non-privileged callers.
  - Replaced `LIMIT 1` fare-guidance lookups with `SELECT ... INTO STRICT` blocks handling `NO_DATA_FOUND` (clean fallback from route price -> zone price -> all-`NULL` guidance) and `TOO_MANY_ROWS` (`RAISE EXCEPTION ... USING ERRCODE = '21000'`) so duplicate active fare records can never be silently masked. Schema-level uniqueness remains enforced by `uq_directional_route_pair` and `uq_directional_zone_pair` in `0003`.

---

## 3. Files Changed

| File | Action | Notes |
|---|---|---|
| `supabase/migrations/0009_batch_1_5b_security_corrections.sql` | **Created** | Additive SQL remediation for A, B, C, E (no `CASCADE`). |
| `src/lib/marketplace/security-guards.ts` | **Modified** | Hardened `acceptRideOfferWithClient()` + added `isValidUuid()` and `parseAcceptedRideOfferResult()` (Correction D). |
| `tests/batch-1-5b-security-hardening.test.ts` | **Modified** | Added 3 focused unit regression test blocks for Correction D. |
| `tests/database-rls-and-security-boundaries.test.ts` | **Modified** | Added focused static SQL & source regression test block for migration `0009` (Corrections A–E). |
| `docs/batch-1-5b-corrective-security-review.md` | **Created** | This review and remediation report. |

**Historical migrations `0001`–`0008` were preserved completely untouched.**

---

## 4. Verification Results (Unit & Static Checks vs. Live PostgreSQL)

### Executed Locally (Container Environment — No PostgreSQL Installed)

| Check | Command | Scope | Result |
|---|---|---|---|
| Unit & static regression tests | `npm test` (`tsx --test tests/*.test.ts`) | Pure TypeScript guard logic, mocked ordinary-RLS RPC tests, and static SQL/source assertions across `0001`–`0009` | **PASS — 32 / 32 tests passed** (0 failed, 0 skipped) |
| TypeScript & lint check | `npm run lint` (`tsc --noEmit`) | Strict TypeScript type-checking across `src/` and `tests/` | **PASS — 0 errors** |
| Production build | `npm run build` (`tsc --noEmit && next build`) | Full Next.js 15 App Router production compilation | **PASS — Build succeeded** |

> **Verification Boundary Notice**: PostgreSQL and Supabase CLI are not installed in this container, and no remote database was touched. The passing checks above prove TypeScript correctness, RPC wrapper runtime validation, and static SQL structure — they do **not** prove live PostgreSQL execution, concurrent row-locking under load, or runtime RLS evaluation.

---

## 5. Remaining Live PostgreSQL / Supabase Verification Checklist

Before closing Stage 1.5 / beginning Stage 2 against a staging Supabase PostgreSQL instance, execute the following real database tests with migrations `0001`–`0009` applied:

1. **Migration Apply & Zero-Error Replay**: Apply `0001` through `0009` cleanly on a fresh Supabase PostgreSQL instance and verify zero errors and zero `CASCADE` side effects.
2. **Concurrent Offer Insertion vs. Offer Acceptance (Correction A)**:
   - Open two real PostgreSQL transactions (`T1` calling `public.accept_ride_offer(offer_1)` and `T2` executing `INSERT INTO public.offers (...)` for the same `ride_request_id`).
   - Verify `T2` blocks on `ride_requests FOR UPDATE` while `T1` holds the lock, and upon `T1` commit, `T2` fails (`22023` or `40001`) and zero post-agreement pending offers are created.
   - Verify a rider executing `INSERT INTO public.offers` succeeds normally under `authenticated` role (confirming `lock_and_get_ride_request_for_offer` avoids rider `UPDATE` RLS failure on `ride_requests`).
3. **Privileged-Context & Trigger Helper Isolation (Correction B)**:
   - As `authenticated` (both anonymous customer and non-anonymous rider), verify `SELECT app_private.is_privileged_db_context()` returns `FALSE` and direct updates to protected columns on `profiles`, `customers`, `riders`, `ride_requests`, `offers`, and `request_notifications` fail with `42501`.
   - As `authenticated`, verify direct calls to `app_private.lock_and_get_ride_request_for_offer(uuid)`, `app_private.has_accepted_offer(uuid)`, and `app_private.is_rider_notified_and_approved(uuid, uuid)` fail with `42501` (`pg_trigger_depth() = 0`).
   - Suspend `public.customers.status = 'suspended'` while keeping `profiles.account_status = 'active'` and verify `public.ensure_customer_profile(...)` raises `42501`.
4. **RLS, `anon` Catalog Reads, Grants & Sequences (Correction C)**:
   - As `anon`, run `SELECT` on `zones`, `landmarks`, `directional_route_prices`, `directional_zone_prices`, and `app_config` and verify active/verified/public rows return cleanly without `permission denied for function is_active_admin`.
   - As `anon`, verify `SELECT`/`INSERT`/`UPDATE`/`DELETE`/`TRUNCATE` on all private tables (`profiles`, `customers`, `riders`, `invitations`, `ride_requests`, `offers`, `request_notifications`, `events`, `feedback`, `admin_audit_logs`) fail.
   - Query `information_schema.role_table_grants`, `information_schema.role_usage_grants`, and `pg_policies` to confirm zero `TRUNCATE`/`DELETE` grants for `anon`/`authenticated`, zero `CREATE` grants on `public`/`app_private`, zero sequence grants for `anon`/`authenticated`, and zero legacy `FOR ALL` admin policies on user/marketplace tables.
5. **Location & Fare-Guidance Edge Cases (Correction E)**:
   - As an anonymous `authenticated` customer, attempt `INSERT INTO public.ride_requests` with `pickup_zone_id = NULL`, mismatched `pilot_area_code`, unverified landmark, `expires_at = NULL`, or spoofed `guidance_recommended_fare_ngn`, and verify trigger rejection or authoritative overwrite.
   - Verify route-price precedence over zone-price, and clean all-`NULL` guidance when no active fare-guidance record exists.
6. **Supabase Realtime RLS Scoping**: Verify two anonymous customer sessions subscribed to `ride_requests` / `offers` / `events` only receive events belonging to their own `auth.uid()`-derived `customer_id`.

---

## 6. Final Security Verdict

**Status: CONDITIONALLY READY FOR STAGING POSTGRESQL VERIFICATION (HOLD FOR LIVE DB TESTS BEFORE STAGE 2)**

- **Code & Static SQL Assessment**: All five Batch 1.5B corrective review items (**A** offer-insert `FOR UPDATE` serialization, **B** privileged-context & trigger-only helper hardening, **C** `anon` catalog-read fix + `FOR ALL` RLS cleanup + schema/sequence privilege revocation, **D** UUID & runtime-validated `acceptRideOfferWithClient()` wrapper, and **E** null-safe location validation & `INTO STRICT` fare-guidance lookups) are implemented cleanly in additive migration `0009_batch_1_5b_security_corrections.sql` and `src/lib/marketplace/security-guards.ts`, with 32/32 unit & static tests, TypeScript check, and production build passing.
- **Blocking Gate Before Production / Stage 2**: Live PostgreSQL execution tests (Section 5) must be run against a real Supabase/PostgreSQL instance with migrations `0001`–`0009` applied to empirically confirm concurrency locking, RLS evaluation across roles, and Realtime filtering.
