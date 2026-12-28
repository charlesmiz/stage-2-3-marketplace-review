/**
 * Verifies request origin for cookie-authenticated state-changing endpoints.
 * If an Origin header is supplied, it MUST match the target host (preventing cross-origin
 * spoofing even when a custom header is present). Same-origin requests or explicit
 * custom-header XHR calls without a mismatched Origin are permitted.
 */
export function verifyMutationOrigin(request: Pick<Request, 'headers'>): boolean {
  const origin = request.headers.get('origin');
  const host =
    request.headers.get('x-forwarded-host') ?? request.headers.get('host');

  if (origin) {
    if (!host) {
      return false;
    }
    try {
      const parsedOrigin = new URL(origin);
      if (parsedOrigin.host !== host) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  const xRequestedWith = request.headers.get('x-requested-with');
  return xRequestedWith === 'XMLHttpRequest' || xRequestedWith === 'ZOGBEM';
}
