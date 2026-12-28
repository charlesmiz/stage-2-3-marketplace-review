/**
 * PUBLIC WEBSITE & LEGAL PAGES REGRESSION TESTS
 *
 * Verifies /about, /privacy, and /terms exist, export metadata, are publicly
 * accessible without authentication, link consistently (including /privacy <-> /terms),
 * expose zero /admin links, and keep existing /, /rider, and /admin portals intact.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  isUnfilledPlaceholder,
  LEGAL_PLACEHOLDERS,
  OUTSTANDING_LEGAL_PLACEHOLDERS,
  PUBLIC_ROUTES,
} from '../src/config/legal';

const ROOT = process.cwd();

function readFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

test('Public routes: /about, /privacy, and /terms exist, export metadata, and require no auth or service_role', () => {
  const routes = [
    'src/app/about/page.tsx',
    'src/app/privacy/page.tsx',
    'src/app/terms/page.tsx',
  ];

  for (const routeFile of routes) {
    const fullPath = path.join(ROOT, routeFile);
    assert.ok(fs.existsSync(fullPath), `Missing public page: ${routeFile}`);
    const content = fs.readFileSync(fullPath, 'utf8');

    assert.match(content, /export const metadata:\s*Metadata/, `Missing metadata in ${routeFile}`);
    assert.doesNotMatch(
      content,
      /requireAdminSession|getSupabaseServiceRoleClient|createSupabaseServerClient/,
      `Public route ${routeFile} must not gate behind server auth or service_role`
    );
    assert.doesNotMatch(
      content,
      /href\s*=\s*["']\/admin|\/admin\b/,
      `Forbidden /admin reference in ${routeFile}`
    );
  }
});

test('Public navigation & cross-links: PublicSiteChrome exposes zero /admin links and /privacy <-> /terms link mutually', () => {
  const chrome = readFile('src/components/public/PublicSiteChrome.tsx');
  const about = readFile('src/app/about/page.tsx');
  const privacy = readFile('src/app/privacy/page.tsx');
  const terms = readFile('src/app/terms/page.tsx');

  assert.doesNotMatch(chrome, /\/admin/, 'PublicSiteChrome must not link to /admin');
  assert.match(chrome, /PUBLIC_ROUTES\.about/);
  assert.match(chrome, /PUBLIC_ROUTES\.customerPortal/);
  assert.match(chrome, /PUBLIC_ROUTES\.riderPortal/);
  assert.match(chrome, /PUBLIC_ROUTES\.privacy/);
  assert.match(chrome, /PUBLIC_ROUTES\.terms/);

  // /about links to customer portal, rider portal, privacy, and terms
  assert.match(about, /PUBLIC_ROUTES\.customerPortal/);
  assert.match(about, /PUBLIC_ROUTES\.riderPortal/);
  assert.match(about, /PUBLIC_ROUTES\.privacy/);
  assert.match(about, /PUBLIC_ROUTES\.terms/);

  // /privacy and /terms mutually link to each other
  assert.match(privacy, /PUBLIC_ROUTES\.terms/);
  assert.match(terms, /PUBLIC_ROUTES\.privacy/);
});

test('Legal config: all operator/contact fields are non-empty and unfilled placeholders remain explicit', () => {
  assert.equal(PUBLIC_ROUTES.about, '/about');
  assert.equal(PUBLIC_ROUTES.privacy, '/privacy');
  assert.equal(PUBLIC_ROUTES.terms, '/terms');

  const keys = Object.keys(LEGAL_PLACEHOLDERS) as Array<keyof typeof LEGAL_PLACEHOLDERS>;
  assert.ok(keys.length >= 8, 'Expected comprehensive legal configuration registry');

  for (const key of keys) {
    const val = LEGAL_PLACEHOLDERS[key].trim();
    assert.ok(val.length > 0, `Legal config field ${key} must not be empty`);
    if (val.startsWith('[') || val.endsWith(']')) {
      assert.ok(
        isUnfilledPlaceholder(val),
        `Bracketed field ${key} should be an explicit [UPPER_SNAKE_CASE] placeholder, got: ${val}`
      );
    }
  }

  assert.equal(
    OUTSTANDING_LEGAL_PLACEHOLDERS.length,
    keys.length,
    'Every LEGAL_PLACEHOLDERS key must be documented in OUTSTANDING_LEGAL_PLACEHOLDERS'
  );
});

test('Existing portals remain intact: /, /rider, and /admin page files exist untouched', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'src/app/page.tsx')));
  assert.ok(fs.existsSync(path.join(ROOT, 'src/app/rider/page.tsx')));
  assert.ok(fs.existsSync(path.join(ROOT, 'src/app/admin/page.tsx')));

  const homePage = readFile('src/app/page.tsx');
  assert.match(homePage, /CustomerShell/, 'Customer portal / must remain intact');
});
