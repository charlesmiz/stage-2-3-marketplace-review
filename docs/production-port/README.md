# Selective Production Port Package (`docs/production-port/`)

This directory holds the exact transfer manifest (`MANIFEST.json`) paired with `docs/PRODUCTION_PORT_PLAN.md` for selectively applying the approved Stage 2 & Stage 3 marketplace implementation and security remediations onto `charlesmiz/Zogbem` (base commit `eee7d398daffe512f538218d22ad9914eda08a0e`).

## Guardrails

- **Do NOT run against `charlesmiz/Zogbem` until staging changes have been reviewed and approved.**
- Always apply onto a dedicated feature branch (e.g. `feat/stage2-stage3-marketplace-remediated`), never directly onto `main`.
- Always verify `src/config/legal.ts`, `src/components/public/PublicSiteChrome.tsx`, `tests/public-pages-and-legal.test.ts`, and `tsconfig.json` remain untouched in `git diff`.
- Always test migrations `0013` -> `0014` -> `0015` on an isolated Supabase staging database before running them on production.

## Quick Verification After Copying From Manifest

```bash
# Inside your clean charlesmiz/Zogbem clone on the feature branch:
bun install --frozen-lockfile
npm run lint
npx tsc --noEmit
npm test
npm run build
```

See `docs/PRODUCTION_PORT_PLAN.md` for full pre-flight SQL checks, environment variable setup, and rollout verification steps.
