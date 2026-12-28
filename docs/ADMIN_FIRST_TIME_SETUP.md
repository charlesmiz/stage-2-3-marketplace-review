# ZOGBEM — First Administrator Setup Guide

ZOGBEM intentionally has **no public administrator signup** and **no unauthenticated bootstrap API**. The first active administrator account must be provisioned once through the Supabase Dashboard and the manual SQL procedure in `supabase/manual/bootstrap_first_admin.sql`.

---

## Prerequisites

- Migrations `0001` through `0011` are applied in your Supabase project (and `0012_geographic_catalogue_and_zone_ward_links.sql` when ready for the Geographical Reference Catalogue).
- You have owner/admin access to the Supabase Dashboard for your project.
- Use a **dedicated administrator email address** that is NOT already used by a rider or customer profile.

---

## Step 1 — Create the Administrator Auth Account in Supabase

1. Open your Supabase project Dashboard.
2. Go to **Authentication → Users**.
3. Click **Add user → Create new user**.
4. Enter your dedicated administrator email address and a strong password (minimum 12+ characters recommended).
5. Enable **Auto Confirm User** (so the email is immediately verified).
6. Click **Create user** and note the new user's **UUID** (`id`) and **email address**.

---

## Step 2 — Provision the `public.profiles` Administrator Record

1. Open **SQL Editor** in the Supabase Dashboard.
2. Copy the contents of `supabase/manual/bootstrap_first_admin.sql`.
3. Replace the explicit placeholders in the script:
   - `REPLACE_WITH_ADMIN_EMAIL@example.com` → the exact email address you created in Step 1.
   - `REPLACE_WITH_ADMIN_FULL_NAME` → the administrator's full name (2–120 characters).
   - `REPLACE_WITH_OPTIONAL_E164_PHONE` → optional E.164 phone (e.g. `+2348030000000`) or `NULL`.
4. Run the script **once**.

What the script checks automatically before inserting:
- Confirms the Auth user exists in `auth.users`, is **not** anonymous, and has a verified email (`email_confirmed_at IS NOT NULL`).
- Refuses to convert an existing `customer` or `rider` profile into an administrator.
- Inserts `(id, role = 'admin', account_status = 'active', full_name, phone)` into `public.profiles` idempotently.
- Writes a verification audit row into `public.admin_audit_logs` (`action = 'first_admin_bootstrapped'`).

---

## Step 3 — Verify the Provisioned Administrator

Run this read-only verification query in Supabase SQL Editor:

```sql
SELECT
  p.id,
  u.email,
  p.role,
  p.account_status,
  p.full_name,
  u.email_confirmed_at
FROM public.profiles p
INNER JOIN auth.users u ON u.id = p.id
WHERE p.role = 'admin';
```

Confirm that:
- `role` is `admin`
- `account_status` is `active`
- `email_confirmed_at` is non-null

---

## Step 4 — Sign In at `/admin`

1. Open `<your-app-origin>/admin`.
2. Enter your administrator email and password.
3. Click **Sign in to Admin Console**.
4. Verify that the top header displays **Admin verified** and that the **Service Zones** section loads cleanly.

---

## Security Notes

- Never share the Supabase `service_role` key with the browser or commit it to the repository.
- After signing in at `/admin`, all Service Zone and Geographical Reference Catalogue actions run under your ordinary authenticated administrator session with PostgreSQL Row Level Security enforced.
- Do not reuse this admin account to apply as a rider on `/rider`; existing admin accounts are blocked from rider self-registration by database policy.
