import crypto from 'node:crypto';

/**
 * Constant-time verification of the `Authorization: Bearer <CRON_SECRET>` header.
 * Fails closed when CRON_SECRET is unset or shorter than 16 characters.
 */
export function verifyCronAuthorization(
  authorizationHeader: string | null,
  expectedSecret: string
): boolean {
  const cleanSecret = expectedSecret.trim();
  if (cleanSecret.length < 16 || !authorizationHeader) {
    return false;
  }

  const prefix = 'Bearer ';
  if (!authorizationHeader.startsWith(prefix)) {
    return false;
  }

  const provided = authorizationHeader.slice(prefix.length).trim();
  const expectedBuf = Buffer.from(cleanSecret, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');

  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}
