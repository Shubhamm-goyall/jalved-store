# JalVed Admin Studio

This is a standalone administration application with a hard read-only production
database boundary. It does not share
routes, styles, middleware, endpoints, deployment name, or sessions with the
existing JalVed storefront Worker or `/admin` dashboard.

## Safety boundary

- Worker: `jalved-admin-studio` (never `jalved-store`).
- Production source: existing `jalved-store` D1 binding, queried through
  `src/lib/readonly-db.ts` only.
- Allowed SQL: one `SELECT` or `WITH` statement.
- Forbidden inside Studio: production D1 `run`/`exec`, mutation SQL, payment
  actions, and direct production database writes.
- Explicit store actions: owners may invoke a small allowlist of storefront
  admin APIs through `src/lib/store-actions.ts`. Product creation, draft
  publishing, Nimbus configuration/retry, and logo upload use this audited
  server-to-server proxy; the storefront remains the single write authority.
- Studio-owned writes: internal order notes and audit events may write only to
  the separate `jalved-admin-studio` D1 database. They never change storefront
  orders, customers, fulfillment, payments, assets, or the old dashboard.
- Authentication: dedicated username/password secret pairs for owner, analyst,
  support, and viewer, plus `ADMIN_STUDIO_SESSION_SECRET` for signed cookies.
  “Remember me” stores only a 30-day HttpOnly, Secure, SameSite=Strict session
  cookie; the password is never written to local storage or browser-readable data.

Local development uses `admin` / `studio-dev-password` only on localhost when
the secrets are absent. Production fails closed when the owner credential pair
or signing secret is missing.

## Commands

```sh
npm test
npm run build
npm run dev
```
