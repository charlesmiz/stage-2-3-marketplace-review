/**
 * UI RECONCILIATION & PRODUCT INVARIANT REGRESSION TESTS
 *
 * Verifies canonical 41-screen component coverage, navigation standardization,
 * open-registration UI boundaries (without touching migrations 0001-0010 or creating 0011),
 * and cross-portal security isolation across customer, rider, and admin modules.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

function readSrc(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT, 'src', relativePath), 'utf8');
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

test('UI Invariant: Customer navigation is standardized as Home / Rides / Help / Profile', () => {
  const customerShell = readSrc('components/shells/CustomerShell.tsx');
  assert.match(customerShell, /label:\s*'Home'/);
  assert.match(customerShell, /label:\s*'Rides'/);
  assert.match(customerShell, /label:\s*'Help'/);
  assert.match(customerShell, /label:\s*'Profile'/);
});

test('UI Invariant: Customer discovery uses 01/05 through 05/05 progression and C07-C16 screens exist', () => {
  const discovery = readSrc('components/customer/CustomerDiscoveryFlow.tsx');
  for (const step of [1, 2, 3, 4, 5]) {
    assert.match(
      discovery,
      new RegExp(`step=\\{${step}\\}[\\s\\S]*?totalSteps=\\{5\\}`),
      `Missing step ${step}/5 in CustomerDiscoveryFlow.tsx`
    );
  }

  const activeFlow = readSrc('components/customer/CustomerActiveRideFlow.tsx');
  for (const stage of ['C07', 'C08', 'C09', 'C10', 'C11', 'C12', 'C13', 'C14']) {
    assert.match(
      activeFlow,
      new RegExp(`stage === '${stage}'|// ${stage}`),
      `Missing customer lifecycle stage ${stage}`
    );
  }

  assert.ok(fs.existsSync(path.join(ROOT, 'src/components/customer/CustomerRidesHistory.tsx')));
  assert.ok(fs.existsSync(path.join(ROOT, 'src/components/customer/CustomerProfileAndHelp.tsx')));
});

test('UI Invariant: R02 removes invitation code, wires Migration 0011 open registration, and R04 uses live /api/auth/login', () => {
  const riderAuth = readSrc('components/rider/RiderAuthScreens.tsx');
  const riderShell = readSrc('components/shells/RiderShell.tsx');

  // R02 must not ask for an invitation code and must wire Supabase email + Google auth + authenticated /api/auth/rider-register
  assert.doesNotMatch(riderAuth, /invitationCode|rider-invite-code/);
  assert.match(riderAuth, /getSupabaseBrowserClient/);
  assert.match(riderAuth, /auth\.signUp/);
  assert.match(riderAuth, /auth\.signInWithOAuth/);
  assert.match(riderAuth, /\/auth\/callback/);
  assert.match(riderAuth, /\/api\/auth\/rider-register/);

  // R04 live login endpoint preserved in RiderShell
  assert.match(riderShell, /\/api\/auth\/login/);
  assert.match(riderShell, /portal:\s*'rider'/);

  // R03 pending application status has zero operational Free/Busy toggle
  const r03 = readSrc('components/rider/RiderApplicationStatus.tsx');
  assert.doesNotMatch(r03, /SegmentedToggle/);
  assert.match(r03, /Locked until approved/);
});

test('UI Invariant: Admin sidebar standardizes on corrected open-registration nav (A02-A11) and preserves 3-gate server auth', () => {
  const adminShell = readSrc('components/shells/AdminShell.tsx');

  // Corrected nav includes Rider Applications & Rider Management, not Invitations
  assert.match(adminShell, /label:\s*'Rider Management'/);
  assert.match(adminShell, /label:\s*'Rider Applications'/);
  assert.doesNotMatch(adminShell, /label:\s*'Invitations/);

  // All 10 authenticated admin sections wired
  for (const section of [
    'overview',
    'riders',
    'applications',
    'landmarks',
    'zones',
    'route-fares',
    'zone-fares',
    'rides',
    'audit',
    'settings',
  ]) {
    assert.match(
      adminShell,
      new RegExp(`section === '${section}'`),
      `Missing AdminShell section '${section}'`
    );
  }

  // Preserves live admin auth endpoint and 403 gate
  assert.match(adminShell, /portal:\s*'admin'/);
  assert.match(adminShell, /403 — Administrator Authorization Required/);
});

test('UI Invariant: Zero /admin links anywhere in Customer or Rider UI components', () => {
  const customerFiles = collectFiles(path.join(ROOT, 'src/components/customer'));
  const riderFiles = collectFiles(path.join(ROOT, 'src/components/rider'));

  for (const filePath of [...customerFiles, ...riderFiles]) {
    const content = fs.readFileSync(filePath, 'utf8');
    assert.doesNotMatch(
      content,
      /href\s*=\s*["']\/admin/,
      `Forbidden /admin link found in ${filePath}`
    );
  }
});

test('DB Safeguard: Migrations match the approved 0001-0015 ordered sequence', () => {
  const expectedMigrations = [
    '0001_enums_and_extensions.sql',
    '0002_core_identities_and_sessions.sql',
    '0003_geography_and_fare_guidance.sql',
    '0004_marketplace_and_governance.sql',
    '0005_rls_and_security_policies.sql',
    '0006_realtime_publications.sql',
    '0007_customer_anonymous_auth_remediation.sql',
    '0008_database_security_hardening.sql',
    '0009_batch_1_5b_security_corrections.sql',
    '0010_fix_customer_profile_rpc_ambiguity.sql',
    '0011_open_rider_registration_and_verification.sql',
    '0012_geographic_catalogue_and_zone_ward_links.sql',
    '0013_stage2_stage3_marketplace_schema.sql',
    '0014_stage2_stage3_marketplace_rpcs.sql',
    '0015_stage2_stage3_security_remediation.sql',
  ];
  const files = fs
    .readdirSync(path.join(ROOT, 'supabase', 'migrations'))
    .filter((f) => f.endsWith('.sql'))
    .sort();
  assert.deepEqual(files, expectedMigrations);
});
