# Supabase Anonymous Auth & Abuse Prevention (Stage 1.5A)

## Required Supabase Dashboard Configuration

Before enabling customer anonymous sessions in a real Supabase project or public Ilorin pilot:

1. **Enable Anonymous Sign-Ins**
   - Navigate to **Authentication -> Providers -> Anonymous Sign-Ins** in the Supabase Dashboard.
   - Enable **Allow anonymous sign-ins**.

2. **Configure Anonymous Sign-In Rate Limits**
   - Navigate to **Authentication -> Rate Limits**.
   - Review and tighten the **Anonymous sign-ins** rate limit (Supabase defaults to 30 requests/hour per IP; keep this conservative during the Ilorin pilot to limit automated anonymous account creation).
   - The application handles HTTP `429` / `over_request_rate_limit` responses gracefully in `POST /api/customer/session` and displays a clear retry notice in `CustomerShell`.

3. **Enable CAPTCHA Protection Before Public Pilot Launch**
   - Navigate to **Authentication -> Bot and Abuse Protection (Attack Protection)**.
   - Enable **CAPTCHA protection** (Cloudflare Turnstile or hCaptcha) before opening the pilot publicly.
   - `POST /api/customer/session` accepts an optional `captchaToken` field and forwards it to `supabase.auth.signInAnonymously({ options: { captchaToken } })`. When CAPTCHA is required and missing/invalid, the API returns a clean `400` response instructing the client to complete verification.

4. **Apply Database Migrations in Order**
   - Apply `supabase/migrations/0001_enums_and_extensions.sql` through `0007_customer_anonymous_auth_remediation.sql`.
   - Confirm `ride_requests`, `offers`, `request_notifications`, and `events` are included in the `supabase_realtime` publication.

5. **Important Phone Verification Rule**
   - Customer phone numbers submitted during onboarding or ride requests are stored in `public.customers.contact_phone` with `phone_verified = FALSE`.
   - Never treat `contact_phone` as verified identity or use it for account takeover/linking.
