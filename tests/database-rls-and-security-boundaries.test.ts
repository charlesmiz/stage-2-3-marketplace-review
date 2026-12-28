/**
 * STATIC MIGRATION & SOURCE SECURITY BOUNDARY CHECKS
 *
 * Scope: Inspects SQL migration files and TypeScript source files statically.
 * NOTE: These checks verify SQL definitions and source-code isolation, NOT live
 * PostgreSQL execution. Live RLS enforcement tests must still be executed against
 * an actual PostgreSQL / Supabase instance.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const MIGRATIONS_DIR = path.join(ROOT, 'supabase', 'migrations');

const ACTIVE_TABLES = [
  'profiles',
  'invitations',
  'riders',
  'customers',
  'zones',
  'landmarks',
  'directional_route_prices',
  'directional_zone_prices',
  'ride_requests',
  'offers',
  'request_notifications',
  'events',
  'feedback',
  'admin_audit_logs',
  'app_config',
];

function readAllMigrations(): string {
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  return files
    .map((file) => fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'))
    .join('\n\n');
}

function readMigration(filename: string): string {
  return fs.readFileSync(path.join(MIGRATIONS_DIR, filename), 'utf8');
}

function collectFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(full, acc);
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      acc.push(full);
    }
  }
  return acc;
}

test('Static SQL: migrations define all 15 active tables with forced Row Level Security and policies', () => {
  const sql = readAllMigrations();

  for (const table of ACTIVE_TABLES) {
    assert.match(
      sql,
      new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}\\b`),
      `Missing table definition for public.${table}`
    );
    assert.match(
      sql,
      new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY;`),
      `Missing ENABLE ROW LEVEL SECURITY for public.${table}`
    );
    assert.match(
      sql,
      new RegExp(`ALTER TABLE public\\.${table} FORCE ROW LEVEL SECURITY;`),
      `Missing FORCE ROW LEVEL SECURITY for public.${table}`
    );
    assert.match(
      sql,
      new RegExp(`ON public\\.${table} FOR\\b`),
      `Missing RLS policy for public.${table}`
    );
  }
});

test('Static SQL: migration 0007 replaces HMAC guest sessions with Supabase Anonymous Auth and auth.uid()-derived RLS', () => {
  const m0007 = readMigration('0007_customer_anonymous_auth_remediation.sql');

  // Private schema and auth.uid()-derived customer ownership helper
  assert.match(m0007, /CREATE SCHEMA IF NOT EXISTS app_private;/);
  assert.match(m0007, /CREATE OR REPLACE FUNCTION app_private\.current_customer_id\(\)/);
  assert.match(m0007, /SET search_path = ''/);
  assert.match(m0007, /p\.role = 'customer'/);
  assert.match(m0007, /c\.profile_id = auth\.uid\(\)/);
  assert.match(m0007, /REVOKE ALL ON FUNCTION app_private\.current_customer_id\(\) FROM PUBLIC, anon;/);

  // Server-controlled idempotent customer provisioning RPC
  assert.match(m0007, /CREATE OR REPLACE FUNCTION public\.ensure_customer_profile\(/);
  assert.match(m0007, /phone_verified BOOLEAN NOT NULL DEFAULT FALSE/);
  assert.match(m0007, /ON CONFLICT \(id\) DO NOTHING/);
  assert.match(m0007, /ON CONFLICT \(profile_id\) DO UPDATE/);
  assert.match(m0007, /REVOKE ALL ON FUNCTION public\.ensure_customer_profile\(TEXT, TEXT\) FROM PUBLIC, anon;/);

  // Customer policies on all customer-accessible tables use app_private.current_customer_id()
  for (const table of ['customers', 'ride_requests', 'offers', 'events', 'feedback']) {
    assert.match(
      m0007,
      new RegExp(`ON public\\.${table} FOR [A-Z]+\\s+TO authenticated[\\s\\S]*?app_private\\.current_customer_id\\(\\)`),
      `Missing auth.uid()-derived authenticated policy on public.${table} in 0007`
    );
  }

  // Drops obsolete custom HMAC guest-session table and helper functions additively
  assert.match(m0007, /DROP FUNCTION IF EXISTS public\.resolve_customer_guest_session\(TEXT\);/);
  assert.match(m0007, /DROP FUNCTION IF EXISTS public\.current_guest_customer_id\(\);/);
  assert.match(m0007, /DROP TABLE IF EXISTS public\.customer_guest_sessions;/);
  const m0007NoComments = m0007.replace(/--.*$/gm, '');
  assert.doesNotMatch(m0007NoComments, /app\.customer_id/);
});

test('Static SQL: migration 0008 enforces B1-B11 hardening without CASCADE or rewriting 0001-0007', () => {
  const m0008 = readMigration('0008_database_security_hardening.sql');
  const m0008NoComments = m0008.replace(/--.*$/gm, '');

  // Never uses CASCADE on DROP statements
  assert.doesNotMatch(m0008NoComments, /\bDROP\s+[A-Z]+\s+[^;]*\bCASCADE\b/i);

  // B8: hardened SECURITY DEFINER helpers with search_path = '' & anonymous rejection
  assert.match(m0008, /CREATE OR REPLACE FUNCTION app_private\.is_non_anonymous_authenticated\(\)/);
  assert.match(m0008, /CREATE OR REPLACE FUNCTION app_private\.is_active_admin\(\)/);
  assert.match(m0008, /CREATE OR REPLACE FUNCTION app_private\.is_approved_rider\(\)/);
  assert.match(m0008, /CREATE OR REPLACE FUNCTION app_private\.rider_has_request_access\(p_ride_request_id UUID\)/);
  assert.match(m0008, /REVOKE ALL ON FUNCTION public\.is_active_admin\(\) FROM PUBLIC, anon;/);
  assert.match(m0008, /REVOKE ALL ON FUNCTION public\.is_approved_rider\(\) FROM PUBLIC, anon;/);
  assert.match(m0008, /DROP FUNCTION IF EXISTS public\.rider_has_request_access\(UUID\);/);
  assert.match(m0008, /DROP FUNCTION IF EXISTS public\.current_user_role\(\);/);

  // B7: safe profiles.role default
  assert.match(m0008, /ALTER TABLE public\.profiles\s+ALTER COLUMN role SET DEFAULT 'customer'::public\.app_role;/);

  // B4: explicit REVOKE ALL from PUBLIC, anon, authenticated across all 15 active tables
  assert.match(m0008, /REVOKE ALL ON TABLE[\s\S]*?FROM PUBLIC, anon, authenticated;/);
  for (const table of ACTIVE_TABLES) {
    assert.match(
      m0008,
      new RegExp(`public\\.${table}`),
      `Migration 0008 must explicitly manage privileges for public.${table}`
    );
  }
  // Never grant TRUNCATE to anon or authenticated
  assert.doesNotMatch(m0008NoComments, /GRANT\s+[^;]*TRUNCATE[^;]*TO\s+(PUBLIC|anon|authenticated)/i);

  // B1, B2, B3, B5, B6, B9, B10, B11: required triggers, constraints, indexes, and atomic RPC
  assert.match(m0008, /CREATE UNIQUE INDEX IF NOT EXISTS uq_offers_one_accepted_per_request/);
  assert.match(m0008, /CREATE UNIQUE INDEX IF NOT EXISTS uq_feedback_one_per_request_author/);
  assert.match(m0008, /ADD CONSTRAINT chk_ride_cancellation_consistency/);
  assert.match(m0008, /ADD CONSTRAINT chk_ride_guidance_fare_bounds/);
  assert.match(m0008, /ADD CONSTRAINT chk_offer_response_consistency/);

  assert.match(m0008, /CREATE TRIGGER trg_profiles_protect_columns/);
  assert.match(m0008, /CREATE TRIGGER trg_customers_protect_columns/);
  assert.match(m0008, /CREATE TRIGGER trg_riders_protect_columns/);
  assert.match(m0008, /CREATE TRIGGER trg_request_notifications_protect_columns/);
  assert.match(m0008, /CREATE TRIGGER trg_ride_requests_validate_insert/);
  assert.match(m0008, /CREATE TRIGGER trg_ride_requests_lifecycle_guard/);
  assert.match(m0008, /CREATE TRIGGER trg_offers_validate_insert/);
  assert.match(m0008, /CREATE TRIGGER trg_offers_lifecycle_guard/);
  assert.match(m0008, /CREATE TRIGGER trg_feedback_validate_insert/);
  assert.match(m0008, /CREATE TRIGGER trg_events_immutable[\s\S]*?BEFORE UPDATE OR DELETE ON public\.events/);
  assert.match(m0008, /CREATE TRIGGER trg_admin_audit_logs_immutable[\s\S]*?BEFORE UPDATE OR DELETE ON public\.admin_audit_logs/);
  assert.match(m0008, /CREATE TRIGGER trg_feedback_immutable[\s\S]*?BEFORE UPDATE OR DELETE ON public\.feedback/);

  // B3: atomic mutual-agreement RPC with FOR UPDATE row locking
  assert.match(m0008, /CREATE OR REPLACE FUNCTION public\.accept_ride_offer\(p_offer_id UUID\)/);
  assert.match(m0008, /FROM public\.ride_requests rr[\s\S]*?FOR UPDATE;/);
  assert.match(m0008, /REVOKE ALL ON FUNCTION public\.accept_ride_offer\(UUID\) FROM PUBLIC, anon;/);
  assert.match(m0008, /GRANT EXECUTE ON FUNCTION public\.accept_ride_offer\(UUID\) TO authenticated;/);

  // B9: customers_update_own no longer blocks verified customers with phone_verified = FALSE
  const customersUpdatePolicyMatch = m0008.match(
    /CREATE POLICY "customers_update_own"[\s\S]*?;/
  );
  assert.ok(customersUpdatePolicyMatch, 'Missing updated customers_update_own policy in 0008');
  assert.doesNotMatch(customersUpdatePolicyMatch[0], /phone_verified\s*=\s*FALSE/i);
});

test('Static SQL: migration 0009 applies Batch 1.5B corrective security pass (A, B, C, E) additively without CASCADE', () => {
  const m0009 = readMigration('0009_batch_1_5b_security_corrections.sql');
  const m0009NoComments = m0009.replace(/--.*$/gm, '');

  // Never uses CASCADE on DROP statements
  assert.doesNotMatch(m0009NoComments, /\bDROP\s+[A-Z]+\s+[^;]*\bCASCADE\b/i);

  // Correction A: Offer insertion locks parent ride_requests row with FOR UPDATE before validation
  assert.match(
    m0009NoComments,
    /CREATE OR REPLACE FUNCTION app_private\.lock_and_get_ride_request_for_offer[\s\S]*?pg_catalog\.pg_trigger_depth\(\)\s*=\s*0[\s\S]*?FROM public\.ride_requests rr[\s\S]*?FOR UPDATE;/
  );
  assert.match(
    m0009NoComments,
    /CREATE OR REPLACE FUNCTION app_private\.validate_offer_insert\(\)[\s\S]*?SECURITY INVOKER[\s\S]*?FROM app_private\.lock_and_get_ride_request_for_offer\(NEW\.ride_request_id\)/
  );
  // Pre-lock authorization check must precede FOR UPDATE helper invocation
  const preLockIdx = m0009NoComments.indexOf('Only the owning customer may create customer offers');
  const lockCallIdx = m0009NoComments.indexOf('FROM app_private.lock_and_get_ride_request_for_offer(NEW.ride_request_id)');
  assert.ok(preLockIdx > 0 && lockCallIdx > preLockIdx, 'Pre-lock authorization check must occur before acquiring FOR UPDATE lock');

  // Correction B: Privileged-context hardening
  const privCtxMatch = m0009NoComments.match(
    /CREATE OR REPLACE FUNCTION app_private\.is_privileged_db_context\(\)[\s\S]*?\$\$;/
  );
  assert.ok(privCtxMatch, 'Missing hardened app_private.is_privileged_db_context() in 0009');
  assert.match(privCtxMatch[0], /\bSECURITY INVOKER\b/);
  assert.match(privCtxMatch[0], /current_user NOT IN \('anon', 'authenticated', 'authenticator'\)/);
  assert.doesNotMatch(privCtxMatch[0], /current_setting\s*\(/i);

  // Trigger-only helpers reject direct calls via pg_trigger_depth()
  for (const fnName of [
    'lock_and_get_ride_request_for_offer',
    'has_accepted_offer',
    'is_rider_notified_and_approved',
  ]) {
    assert.match(
      m0009NoComments,
      new RegExp(`CREATE OR REPLACE FUNCTION app_private\\.${fnName}\\([\\s\\S]*?pg_catalog\\.pg_trigger_depth\\(\\)\\s*=\\s*0`),
      `app_private.${fnName} must enforce pg_trigger_depth() > 0`
    );
  }

  // Trigger functions revoke EXECUTE from PUBLIC, anon, authenticated
  for (const trgFn of [
    'guard_profiles_update',
    'guard_customers_update',
    'guard_riders_update',
    'guard_request_notifications_update',
    'validate_ride_request_insert',
    'guard_ride_requests_update',
    'validate_offer_insert',
    'guard_offers_update',
    'validate_feedback_insert',
    'prevent_immutable_row_mutation',
  ]) {
    assert.match(
      m0009NoComments,
      new RegExp(`REVOKE ALL ON FUNCTION app_private\\.${trgFn}\\(\\) FROM PUBLIC, anon, authenticated;`),
      `Missing REVOKE ALL on trigger function app_private.${trgFn}()`
    );
  }

  // ensure_customer_profile checks existing customer row status before updating
  assert.match(
    m0009NoComments,
    /CREATE OR REPLACE FUNCTION public\.ensure_customer_profile[\s\S]*?v_existing_customer_status IS DISTINCT FROM 'active'::public\.account_status/
  );

  // Correction C: Schema CREATE, sequence privileges, anon catalog read fix, and FOR ALL policy cleanup
  assert.match(m0009NoComments, /REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;/);
  assert.match(m0009NoComments, /REVOKE ALL ON SCHEMA app_private FROM PUBLIC, anon;/);
  assert.match(m0009NoComments, /REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;/);
  assert.match(m0009NoComments, /REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM PUBLIC, anon, authenticated;/);

  for (const policyName of [
    'zones_read_active',
    'landmarks_read_verified_active',
    'route_prices_read_active',
    'zone_prices_read_active',
    'app_config_read_public',
  ]) {
    const policyMatch = m0009NoComments.match(
      new RegExp(`CREATE POLICY "${policyName}"[\\s\\S]*?;`)
    );
    assert.ok(policyMatch, `Missing updated ${policyName} policy in 0009`);
    assert.doesNotMatch(
      policyMatch[0],
      /is_active_admin/,
      `Anon-accessible policy ${policyName} must not call is_active_admin()`
    );
  }

  for (const droppedPolicy of [
    'profiles_admin_manage_all',
    'customers_admin_manage_all',
    'riders_admin_manage_all',
    'ride_requests_admin_all',
    'offers_admin_all',
    'request_notifications_admin_all',
  ]) {
    assert.match(
      m0009NoComments,
      new RegExp(`DROP POLICY IF EXISTS "${droppedPolicy}" ON public\\.`),
      `Overly broad FOR ALL policy ${droppedPolicy} must be replaced in 0009`
    );
  }

  // Correction E: Null-safe location comparisons and INTO STRICT fare guidance lookup
  const validateReqMatch = m0009NoComments.match(
    /CREATE OR REPLACE FUNCTION app_private\.validate_ride_request_insert\(\)[\s\S]*?\$\$;/
  );
  assert.ok(validateReqMatch, 'Missing hardened app_private.validate_ride_request_insert() in 0009');
  assert.match(validateReqMatch[0], /\bSECURITY INVOKER\b/);
  assert.match(validateReqMatch[0], /NEW\.pickup_zone_id IS DISTINCT FROM v_pickup_zone_id/);
  assert.match(validateReqMatch[0], /NEW\.dropoff_zone_id IS DISTINCT FROM v_dropoff_zone_id/);
  assert.match(validateReqMatch[0], /NEW\.pilot_area_code IS DISTINCT FROM v_pickup_pilot_area/);
  assert.match(validateReqMatch[0], /v_pickup_pilot_area IS DISTINCT FROM v_dropoff_pilot_area/);
  assert.match(validateReqMatch[0], /NEW\.expires_at IS NULL/);
  assert.match(validateReqMatch[0], /INTO STRICT v_min_fare, v_rec_fare, v_max_fare/);
  assert.match(validateReqMatch[0], /WHEN TOO_MANY_ROWS THEN/);
  assert.doesNotMatch(validateReqMatch[0], /\bLIMIT 1\b/i);

  // Correction D: security-guards.ts avoids unsafe TypeScript type assertion on RPC payload
  const guardsSource = fs.readFileSync(
    path.join(ROOT, 'src', 'lib', 'marketplace', 'security-guards.ts'),
    'utf8'
  );
  assert.doesNotMatch(guardsSource, /as\s+AcceptedRideOfferResult/);
  assert.match(guardsSource, /parseAcceptedRideOfferResult/);
  assert.match(guardsSource, /isValidUuid/);
});

test('Static SQL: migration 0009 applies Batch 1.5B corrective security pass (A, B, C, E) additively without CASCADE', () => {
  const m0009 = readMigration('0009_batch_1_5b_security_corrections.sql');
  const m0009NoComments = m0009.replace(/--.*$/gm, '');

  // Never uses CASCADE on DROP statements
  assert.doesNotMatch(m0009NoComments, /\bDROP\s+[A-Z]+\s+[^;]*\bCASCADE\b/i);

  // Correction A: Offer insertion locks parent ride_requests row with FOR UPDATE before validation
  assert.match(
    m0009NoComments,
    /CREATE OR REPLACE FUNCTION app_private\.lock_and_get_ride_request_for_offer[\s\S]*?pg_catalog\.pg_trigger_depth\(\)\s*=\s*0[\s\S]*?FROM public\.ride_requests rr[\s\S]*?FOR UPDATE;/
  );
  assert.match(
    m0009NoComments,
    /CREATE OR REPLACE FUNCTION app_private\.validate_offer_insert\(\)[\s\S]*?SECURITY INVOKER[\s\S]*?FROM app_private\.lock_and_get_ride_request_for_offer\(NEW\.ride_request_id\)/
  );
  // Pre-lock authorization check must precede FOR UPDATE helper invocation
  const preLockIdx = m0009NoComments.indexOf('Only the owning customer may create customer offers');
  const lockCallIdx = m0009NoComments.indexOf('FROM app_private.lock_and_get_ride_request_for_offer(NEW.ride_request_id)');
  assert.ok(preLockIdx > 0 && lockCallIdx > preLockIdx, 'Pre-lock authorization check must occur before acquiring FOR UPDATE lock');

  // Correction B: Privileged-context hardening
  const privCtxMatch = m0009NoComments.match(
    /CREATE OR REPLACE FUNCTION app_private\.is_privileged_db_context\(\)[\s\S]*?\$\$;/
  );
  assert.ok(privCtxMatch, 'Missing hardened app_private.is_privileged_db_context() in 0009');
  assert.match(privCtxMatch[0], /\bSECURITY INVOKER\b/);
  assert.match(privCtxMatch[0], /current_user NOT IN \('anon', 'authenticated', 'authenticator'\)/);
  assert.doesNotMatch(privCtxMatch[0], /current_setting\s*\(/i);

  // Trigger-only helpers reject direct calls via pg_trigger_depth()
  for (const fnName of [
    'lock_and_get_ride_request_for_offer',
    'has_accepted_offer',
    'is_rider_notified_and_approved',
  ]) {
    assert.match(
      m0009NoComments,
      new RegExp(`CREATE OR REPLACE FUNCTION app_private\\.${fnName}\\([\\s\\S]*?pg_catalog\\.pg_trigger_depth\\(\\)\\s*=\\s*0`),
      `app_private.${fnName} must enforce pg_trigger_depth() > 0`
    );
  }

  // Trigger functions revoke EXECUTE from PUBLIC, anon, authenticated
  for (const trgFn of [
    'guard_profiles_update',
    'guard_customers_update',
    'guard_riders_update',
    'guard_request_notifications_update',
    'validate_ride_request_insert',
    'guard_ride_requests_update',
    'validate_offer_insert',
    'guard_offers_update',
    'validate_feedback_insert',
    'prevent_immutable_row_mutation',
  ]) {
    assert.match(
      m0009NoComments,
      new RegExp(`REVOKE ALL ON FUNCTION app_private\\.${trgFn}\\(\\) FROM PUBLIC, anon, authenticated;`),
      `Missing REVOKE ALL on trigger function app_private.${trgFn}()`
    );
  }

  // ensure_customer_profile checks existing customer row status before updating
  assert.match(
    m0009NoComments,
    /CREATE OR REPLACE FUNCTION public\.ensure_customer_profile[\s\S]*?v_existing_customer_status IS DISTINCT FROM 'active'::public\.account_status/
  );

  // Correction C: Schema CREATE, sequence privileges, anon catalog read fix, and FOR ALL policy cleanup
  assert.match(m0009NoComments, /REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;/);
  assert.match(m0009NoComments, /REVOKE ALL ON SCHEMA app_private FROM PUBLIC, anon;/);
  assert.match(m0009NoComments, /REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;/);
  assert.match(m0009NoComments, /REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM PUBLIC, anon, authenticated;/);

  for (const policyName of [
    'zones_read_active',
    'landmarks_read_verified_active',
    'route_prices_read_active',
    'zone_prices_read_active',
    'app_config_read_public',
  ]) {
    const policyMatch = m0009NoComments.match(
      new RegExp(`CREATE POLICY "${policyName}"[\\s\\S]*?;`)
    );
    assert.ok(policyMatch, `Missing updated ${policyName} policy in 0009`);
    assert.doesNotMatch(
      policyMatch[0],
      /is_active_admin/,
      `Anon-accessible policy ${policyName} must not call is_active_admin()`
    );
  }

  for (const droppedPolicy of [
    'profiles_admin_manage_all',
    'customers_admin_manage_all',
    'riders_admin_manage_all',
    'ride_requests_admin_all',
    'offers_admin_all',
    'request_notifications_admin_all',
  ]) {
    assert.match(
      m0009NoComments,
      new RegExp(`DROP POLICY IF EXISTS "${droppedPolicy}" ON public\\.`),
      `Overly broad FOR ALL policy ${droppedPolicy} must be replaced in 0009`
    );
  }

  // Correction E: Null-safe location comparisons and INTO STRICT fare guidance lookup
  const validateReqMatch = m0009NoComments.match(
    /CREATE OR REPLACE FUNCTION app_private\.validate_ride_request_insert\(\)[\s\S]*?\$\$;/
  );
  assert.ok(validateReqMatch, 'Missing hardened app_private.validate_ride_request_insert() in 0009');
  assert.match(validateReqMatch[0], /\bSECURITY INVOKER\b/);
  assert.match(validateReqMatch[0], /NEW\.pickup_zone_id IS DISTINCT FROM v_pickup_zone_id/);
  assert.match(validateReqMatch[0], /NEW\.dropoff_zone_id IS DISTINCT FROM v_dropoff_zone_id/);
  assert.match(validateReqMatch[0], /NEW\.pilot_area_code IS DISTINCT FROM v_pickup_pilot_area/);
  assert.match(validateReqMatch[0], /v_pickup_pilot_area IS DISTINCT FROM v_dropoff_pilot_area/);
  assert.match(validateReqMatch[0], /NEW\.expires_at IS NULL/);
  assert.match(validateReqMatch[0], /INTO STRICT v_min_fare, v_rec_fare, v_max_fare/);
  assert.match(validateReqMatch[0], /WHEN TOO_MANY_ROWS THEN/);
  assert.doesNotMatch(validateReqMatch[0], /\bLIMIT 1\b/i);

  // Correction D: security-guards.ts avoids unsafe TypeScript type assertion on RPC payload
  const guardsSource = fs.readFileSync(
    path.join(ROOT, 'src', 'lib', 'marketplace', 'security-guards.ts'),
    'utf8'
  );
  assert.doesNotMatch(guardsSource, /as\s+AcceptedRideOfferResult/);
  assert.match(guardsSource, /parseAcceptedRideOfferResult/);
  assert.match(guardsSource, /isValidUuid/);
});

test('Static SQL: migrations enforce okada-only, directional pricing, mutual agreement, and append-only audit logs', () => {
  const sql = readAllMigrations();

  assert.match(sql, /CHECK\s*\(\s*vehicle_type\s*=\s*'okada'\s*\)/i);
  assert.match(
    sql,
    /UNIQUE\s*\(\s*origin_landmark_id,\s*destination_landmark_id\s*\)/i
  );
  assert.match(sql, /UNIQUE\s*\(\s*origin_zone_id,\s*destination_zone_id\s*\)/i);
  assert.match(sql, /chk_ride_mutual_agreement_before_trip/i);

  // admin_audit_logs must never have UPDATE, DELETE, or ALL policies
  assert.doesNotMatch(
    sql,
    /ON public\.admin_audit_logs FOR (UPDATE|DELETE|ALL)\b/i
  );

  // Zero fabricated landmarks, zones, or directional fare seed INSERT statements anywhere
  assert.doesNotMatch(
    sql,
    /INSERT INTO public\.(landmarks|zones|directional_route_prices|directional_zone_prices)\b/i
  );

  // INSERT INTO public.riders is permitted ONLY inside the authorized SECURITY DEFINER
  // public.submit_rider_application() provisioning RPC (never as top-level seed SQL or
  // direct table writes).
  const submitRiderRpcPattern =
    /CREATE OR REPLACE FUNCTION public\.submit_rider_application\([\s\S]*?\)\s*RETURNS TABLE \([\s\S]*?\)\s*LANGUAGE plpgsql\s+SECURITY DEFINER\s+SET search_path = ''\s+AS \$\$[\s\S]*?\$\$;/i;
  const submitRiderRpcMatch = sql.match(submitRiderRpcPattern);
  assert.ok(
    submitRiderRpcMatch,
    'Expected SECURITY DEFINER public.submit_rider_application() with empty search_path in Migration 0011'
  );
  assert.match(submitRiderRpcMatch[0], /app_private\.is_non_anonymous_authenticated\(\)/);
  assert.match(submitRiderRpcMatch[0], /'pending_approval'::public\.rider_approval_status/);
  assert.match(submitRiderRpcMatch[0], /ON CONFLICT \(id\) DO NOTHING/);

  const sqlOutsideSubmitRiderRpc = sql.replace(submitRiderRpcPattern, '');
  assert.doesNotMatch(
    sqlOutsideSubmitRiderRpc,
    /INSERT INTO public\.riders\b/i,
    'Unexpected INSERT INTO public.riders found outside public.submit_rider_application()'
  );
});

test('Static Source: obsolete HMAC guest-session mechanism and app.customer_id are completely removed from src/', () => {
  const srcFiles = collectFiles(path.join(ROOT, 'src'));
  for (const filePath of srcFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    assert.doesNotMatch(
      content,
      /GUEST_SESSION_SECRET|customer_guest_sessions|resolve_customer_guest_session|current_guest_customer_id|app\.customer_id|\/api\/guest-session|guest-session/,
      `Obsolete guest-session reference found in ${filePath}`
    );
  }
});

test('Static Source: customer auth, marketplace RPC wrapper, and Realtime modules never use service_role credentials', () => {
  const customerFiles = [
    path.join(ROOT, 'src', 'lib', 'auth', 'customer-session.ts'),
    path.join(ROOT, 'src', 'app', 'api', 'customer', 'session', 'route.ts'),
    path.join(ROOT, 'src', 'app', 'page.tsx'),
    path.join(ROOT, 'src', 'components', 'shells', 'CustomerShell.tsx'),
    path.join(ROOT, 'src', 'lib', 'realtime', 'customer-subscriptions.ts'),
    path.join(ROOT, 'src', 'lib', 'marketplace', 'security-guards.ts'),
  ];

  for (const filePath of customerFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    assert.doesNotMatch(
      content,
      /getSupabaseServiceRoleClient|SUPABASE_SERVICE_ROLE_KEY|requireServerServiceRoleEnv/,
      `Customer/marketplace module ${filePath} must never reference service-role credentials`
    );
  }
});

test('Static Source: service-role key is never referenced in client components or NEXT_PUBLIC env vars', () => {
  const srcFiles = collectFiles(path.join(ROOT, 'src'));
  for (const filePath of srcFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    if (content.includes("'use client'") || content.includes('"use client"')) {
      assert.doesNotMatch(
        content,
        /SUPABASE_SERVICE_ROLE_KEY|getSupabaseServiceRoleClient/,
        `Client component ${filePath} must never reference service-role credentials`
      );
    }
    assert.doesNotMatch(
      content,
      /NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY/,
      `Service role key must never use NEXT_PUBLIC_ prefix in ${filePath}`
    );
  }
});

test('Static Source: HTTP API routes never leak internal environment variable names in error responses', () => {
  const apiFiles = collectFiles(path.join(ROOT, 'src', 'app', 'api'));
  for (const filePath of apiFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    assert.doesNotMatch(
      content,
      /SUPABASE_SERVICE_ROLE_KEY|NEXT_PUBLIC_SUPABASE_URL|NEXT_PUBLIC_SUPABASE_ANON_KEY|GUEST_SESSION_SECRET|\.env\.local/,
      `API route ${filePath} must not expose internal env variable names`
    );
  }
});

test('Static Source: admin route is never linked from customer or rider UI shells', () => {
  const customerShell = fs.readFileSync(
    path.join(ROOT, 'src', 'components', 'shells', 'CustomerShell.tsx'),
    'utf8'
  );
  const riderShell = fs.readFileSync(
    path.join(ROOT, 'src', 'components', 'shells', 'RiderShell.tsx'),
    'utf8'
  );

  assert.doesNotMatch(
    customerShell,
    /href\s*=\s*["']\/admin/,
    'CustomerShell must never link to /admin'
  );
  assert.doesNotMatch(
    riderShell,
    /href\s*=\s*["']\/admin/,
    'RiderShell must never link to /admin'
  );
});
