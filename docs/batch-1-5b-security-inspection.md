# ZOGBEM — Batch 1.5B Pre-Implementation Security Inspection Report

**Date**: 2026-12-20
**Mode**: Read-Only Inspection (Pre-Implementation for Batch 1.5B)

---

## 1. Exact Files and Migrations Inspected

**SQL Migrations (`supabase/migrations/`)**
- `0001_enums_and_extensions.sql`
- `0002_core_identities_and_sessions.sql`
- `0003_geography_and_fare_guidance.sql`
- `0004_marketplace_and_governance.sql`
- `0005_rls_and_security_policies.sql`
- `0006_realtime_publications.sql`
- `0007_customer_anonymous_auth_remediation.sql`

**Application Files Inspected for Compatibility**
- `src/lib/auth/customer-session.ts`
- `src/lib/auth/server-auth.ts`
- `src/app/api/customer/session/route.ts`
- `src/app/api/auth/rider-register/route.ts`
- `src/app/api/admin/overview/route.ts`

---

## 2. Confirmed Security Weaknesses vs. Live-PostgreSQL Assumptions

### A. Confirmed Weaknesses (Proven Directly from SQL Migrations `0001`–`0007`)

| ID | Severity | Affected Table(s) / Function(s) | Exact Columns / Objects | Finding |
|---|---|---|---|---|
| **B1** | **CRITICAL** | `public.ride_requests` (`ride_requests_customer_update_own` in `0007`) | `status`, `matched_rider_id`, `agreed_fare_ngn`, `customer_agreed_at`, `rider_agreed_at`, `cancelled_by_role`, `cancellation_reason`, `guidance_min_fare_ngn`, `guidance_recommended_fare_ngn`, `guidance_max_fare_ngn`, `pilot_area_code`, `pickup_landmark_id`, `dropoff_landmark_id`, `pickup_zone_id`, `dropoff_zone_id`, `proposed_fare_ngn`, `expires_at`, `created_at` | The `UPDATE` policy only checks `customer_id = app_private.current_customer_id() AND vehicle_type = 'okada'`. An anonymous customer can directly `UPDATE` their own row to set `status = 'agreed'`, `'rider_en_route'`, `'in_progress'`, or `'completed'`, supply any `matched_rider_id`, set `agreed_fare_ngn = 1`, and forge **both** `customer_agreed_at` and `rider_agreed_at` (completely bypassing `chk_ride_mutual_agreement_before_trip`). They can also forge `cancelled_by_role = 'rider'`, reopen terminal trips (`completed`/`cancelled`/`expired`), or overwrite admin fare guidance. |
| **B2** | **CRITICAL** | `public.request_notifications` (`request_notifications_rider_update_own` + `public.rider_has_request_access` in `0005`) | `ride_request_id`, `rider_id`, `status`, `sent_at`, `responded_at`, `expires_at`, `created_at` | `request_notifications_rider_update_own` only checks `is_approved_rider() AND rider_id = auth.uid()`. An approved rider who holds **any** single notification row can `UPDATE public.request_notifications SET ride_request_id = '<any_victim_request_id>', expires_at = '2099-01-01'`. Because `rider_has_request_access()` grants access whenever a matching `(ride_request_id, rider_id)` exists in `request_notifications`, the rider immediately gains unauthorized read/offer access to **any** customer's ride request and events. `rider_has_request_access()` also fails to check notification expiry (`expires_at > NOW()` / `status <> 'expired'`). |
| **B3** | **CRITICAL** | `public.offers` (`offers_customer_insert_own_requests` in `0007`, `offers_rider_insert_own` in `0005`) | `status`, `responded_at`, `rider_id`, `parent_offer_id`, `expires_at`, `created_at` | Neither customer nor rider `INSERT` policy enforces `status = 'pending'` or `responded_at IS NULL`. Either party can directly `INSERT` a forged offer with `status = 'accepted'` and `responded_at = NOW()` at any fare. Neither policy verifies that the parent `ride_request` is in `('open', 'negotiating')` and unexpired, nor that `parent_offer_id` belongs to the same `ride_request_id` and `rider_id`. Customer `INSERT` also does not verify `rider_id` is an approved, notified rider on that request. Additionally, there is no partial unique index preventing multiple `'accepted'` offers on the same `ride_request_id`. |
| **B4** | **HIGH** | All 15 active `public.*` tables (`0005`, `0007`) | Table privileges for `PUBLIC`, `anon`, `authenticated` | Migrations never execute `REVOKE ALL ON TABLE ... FROM PUBLIC, anon, authenticated` before granting minimal privileges. Specifically: (1) `PUBLIC` is never revoked on any table; (2) `0007` only revokes `INSERT, UPDATE, DELETE` from `anon` on `customers`, `ride_requests`, `offers`, `events`, `feedback` — leaving `SELECT`, `TRUNCATE`, `REFERENCES`, `TRIGGER` untouched; (3) `authenticated` is never revoked on `profiles`, `riders`, `customers`, `ride_requests`, `offers`, `events`, `feedback`, `request_notifications`, `admin_audit_logs`, `zones`, `landmarks`, `directional_route_prices`, `directional_zone_prices`, `app_config`; (4) `0005` line 21 runs `GRANT SELECT, INSERT ON public.admin_audit_logs TO authenticated` without first revoking `UPDATE, DELETE, TRUNCATE` from `authenticated`. |
| **B5** | **HIGH** | `public.ride_requests` (`ride_requests_customer_insert_own` in `0007`) | `guidance_min_fare_ngn`, `guidance_recommended_fare_ngn`, `guidance_max_fare_ngn`, `pilot_area_code`, `pickup_landmark_id`, `dropoff_landmark_id`, `pickup_zone_id`, `dropoff_zone_id`, `cancelled_by_role`, `cancellation_reason`, `expires_at`, `created_at` | On `INSERT`, a customer can reference unverified/inactive landmarks, mismatch `pickup_zone_id`/`dropoff_zone_id` against the landmarks' true `zone_id`, forge fare guidance columns, set `cancelled_by_role`/`cancellation_reason` on a new open request, or set an unbounded `expires_at`. |
| **B6** | **HIGH** | `public.profiles` & `public.riders` (`profiles_update_own_non_privileged`, `riders_update_own_operational` in `0005`) | `profiles`: `role`, `account_status`, `created_at`, `full_name`, `phone`; `riders`: `rejection_reason`, `pilot_area_code`, `created_at`, `approval_status`, `invitation_id`, `approved_by_admin_id`, `approved_at` | (1) Role/status/approval immutability rely solely on self-referencing `WITH CHECK` subqueries without `BEFORE UPDATE` triggers. (2) Suspended/deactivated accounts can still `UPDATE` `profiles` (`full_name`, `phone`, `created_at`). (3) Riders can directly modify `rejection_reason`, `pilot_area_code`, and `created_at` without an active-profile check. |
| **B7** | **HIGH** | `public.profiles` (`0002` line 8) | `role` column default | `public.profiles.role` defaults to `'rider'` instead of least-privilege `'customer'`. |
| **B8** | **HIGH** | `0005` `SECURITY DEFINER` helpers & `0001` trigger function | `public.current_user_role()`, `public.is_active_admin()`, `public.is_approved_rider()`, `public.rider_has_request_access(UUID)`, `public.set_updated_at()` | (1) All four `0005` helpers use `SET search_path = public` instead of `SET search_path = ''`, and `set_updated_at()` sets no `search_path`. (2) None of the four `0005` helpers revoke `EXECUTE` from `PUBLIC` or `anon`, exposing them on the Supabase PostgREST RPC API (`rider_has_request_access(uuid)` can be called directly to probe request UUIDs). (3) `is_active_admin()` and `is_approved_rider()` do not enforce `COALESCE((auth.jwt() ->> 'is_anonymous')::BOOLEAN, FALSE) = FALSE` in SQL. (4) `current_user_role()` is unused by any policy and unnecessarily exposed in `public`. |
| **B9** | **MEDIUM** | `public.customers` (`customers_update_own` in `0007`) | `phone_verified`, `is_guest`, `created_at` | (1) `WITH CHECK (... AND phone_verified = FALSE)` breaks legitimate profile updates (e.g., changing `display_name`) for any future customer whose `phone_verified = TRUE` unless `phone_verified` is downgraded to `FALSE`. (2) Customer can directly forge `is_guest = FALSE` and overwrite `created_at`. |
| **B10** | **MEDIUM** | `public.feedback` (`0004`, `0005`, `0007`) | `ride_request_id`, `author_role`, `subject_type`, `rating` | Customers and matched riders can insert feedback before a ride is `completed`, can spam unlimited duplicate feedback rows for the same `ride_request_id`, and are not prevented from self-subject feedback (e.g., customer rating `subject_type = 'customer'`). |
| **B11** | **MEDIUM** | `public.admin_audit_logs` & `public.events` (`0004`, `0005`) | All rows | Append-only immutability relies only on omitting `UPDATE`/`DELETE` RLS policies — there is no `BEFORE UPDATE OR DELETE` immutability trigger protecting these audit/timeline logs from accidental `service_role` writes or misconfigured grants. |

### B. Assumptions Requiring Verification in an Actual PostgreSQL / Supabase Environment

1. **Default Schema Privileges (`TRUNCATE` / `ALL`)**: Supabase's default `ALTER DEFAULT PRIVILEGES IN SCHEMA public` typically grants `ALL` (including `TRUNCATE`, which bypasses RLS) to `anon` and `authenticated`. Must verify `information_schema.role_table_grants` / `pg_class.relacl` on the live DB.
2. **Table Owner & `FORCE ROW LEVEL SECURITY` Interaction**: All 15 active tables have `FORCE ROW LEVEL SECURITY`. On Supabase, `postgres`-owned `SECURITY DEFINER` functions bypass `FORCE RLS` via `BYPASSRLS`; if run as a non-`BYPASSRLS` role, self-referencing RLS subqueries could recurse.
3. **PostgREST Exposed Schemas**: Assumes `app_private` is not exposed in Supabase PostgREST `db_schemas`.
4. **External Dependencies on Dropped Guest-Session Objects**: Confirmed zero dependencies remain within migrations `0001`–`0007`; verify no out-of-band views/policies exist on the live DB.
5. **Realtime Publication & RLS Enforcement**: Live Supabase Realtime JWT-scoped event filtering under `app_private.current_customer_id()` requires a live Supabase Realtime server.

---

## 3. Complete RLS Policy Inventory After `0007`

- `profiles`: `profiles_select_own_or_admin` (SELECT), `profiles_update_own_non_privileged` (UPDATE), `profiles_admin_manage_all` (ALL)
- `customers`: `customers_select_own_or_admin` (SELECT), `customers_update_own` (UPDATE), `customers_admin_manage_all` (ALL)
- `riders`: `riders_select_own_or_admin` (SELECT), `riders_update_own_operational` (UPDATE), `riders_admin_manage_all` (ALL)
- `ride_requests`: `ride_requests_customer_select_own` (SELECT), `ride_requests_customer_insert_own` (INSERT), `ride_requests_customer_update_own` (UPDATE), `ride_requests_rider_select_authorized` (SELECT), `ride_requests_admin_all` (ALL)
- `offers`: `offers_customer_select_own_requests` (SELECT), `offers_customer_insert_own_requests` (INSERT), `offers_rider_select_own` (SELECT), `offers_rider_insert_own` (INSERT), `offers_admin_all` (ALL)
- `request_notifications`: `request_notifications_rider_select_own` (SELECT), `request_notifications_rider_update_own` (UPDATE), `request_notifications_admin_all` (ALL)
- `events`: `events_customer_select_own_requests` (SELECT), `events_rider_select_authorized` (SELECT), `events_admin_select_and_insert` (SELECT), `events_admin_insert_only` (INSERT)
- `feedback`: `feedback_customer_select_own` (SELECT), `feedback_customer_insert_own` (INSERT), `feedback_rider_select_own` (SELECT), `feedback_rider_insert_own` (INSERT), `feedback_admin_select_all` (SELECT)
- `invitations`: `invitations_admin_all` (ALL)
- `admin_audit_logs`: `admin_audit_logs_admin_select` (SELECT), `admin_audit_logs_admin_insert_only` (INSERT)
- `zones`, `landmarks`, `directional_route_prices`, `directional_zone_prices`, `app_config`: `*_read_*` (SELECT `anon, authenticated`), `*_admin_write` (ALL `authenticated`)

> Confirmed: `0007` dropped all 10 legacy `anon`/`current_guest_customer_id()` policies and `guest_sessions_admin_read_only`. No orphaned legacy guest-session policies remain.

---

## 4. Recommended Remediation Strategy (`0008_database_security_hardening.sql`)

1. Harden all `SECURITY DEFINER` helpers (`SET search_path = ''`, schema-qualified references, `REVOKE ALL FROM PUBLIC, anon`, reject `is_anonymous = true` for rider/admin, check expiry in `rider_has_request_access`, move private helpers to `app_private`, drop unused `public.current_user_role()`).
2. Alter `public.profiles.role` default from `'rider'` to `'customer'`.
3. Explicitly revoke `ALL` from `PUBLIC, anon, authenticated` across all 15 active tables, then re-grant minimal required privileges (zero `TRUNCATE`, zero `anon` access to private tables, zero `UPDATE`/`DELETE` on append-only tables).
4. Add constraints and partial unique indexes (`uq_offers_one_accepted_per_request`, `uq_feedback_one_per_request_author`, `chk_ride_cancellation_consistency`, `chk_ride_guidance_fare_bounds`, `chk_offer_response_consistency`).
5. Add `BEFORE INSERT` / `BEFORE UPDATE` / `BEFORE DELETE` protection & lifecycle triggers across `profiles`, `customers`, `riders`, `request_notifications`, `ride_requests`, `offers`, `events`, `admin_audit_logs`, and `feedback`.
6. Introduce atomic `SECURITY DEFINER` offer-acceptance RPC (`public.accept_ride_offer(UUID)`) with `SELECT ... FOR UPDATE` row locking to prevent competing acceptances and enforce mutual agreement.
7. Tighten RLS policies on `profiles`, `customers`, `riders`, `ride_requests`, `offers`, and `feedback`, removing the broken `phone_verified = FALSE` RLS check in favor of conditional reset inside `trg_customers_protect_columns`.
