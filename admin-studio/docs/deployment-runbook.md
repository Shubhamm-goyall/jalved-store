# Admin Studio Deployment and Rollback

Admin Studio is a separate Worker. Never pass `--name jalved-store` to any
command in this directory.

## Current staging

- URL: `https://jalved-admin-studio.beyondpages.workers.dev`
- Worker: `jalved-admin-studio`
- Current version: `ef8c9996-ebec-4e31-abf9-6ea1ca985df9`
- Current code upload before the security-only secret change:
  `68078027-621e-41bb-ba45-45684171d02a`
- Safe read-only baseline rollback: `e668210c-6675-4ec9-bcbc-d2734519b3a8`
- D1 pre-deployment Time Travel bookmark:
  `00000061-00000000-000050a5-7924a1d51c3061cf2b304e22882b4325`

The D1 bookmark is a precaution only. Production access has no mutation path.
Internal notes and audit events write only to the separate `jalved-admin-studio`
D1 binding. Pre/post production queries reported `rows_written = 0` and
`changed_db = false`.

## Build and deploy

```sh
cd admin-studio
npm test
npm run build
npx wrangler deploy --env=""
```

Astro emits a redirected configuration at `dist/server/wrangler.json`. In the
current toolchain, this redirect ignores the custom `preview` environment name;
therefore the workers.dev-only `jalved-admin-studio` Worker is the staging
target. Do not attach a production custom domain before the release gate.

## Worker rollback

The dry run for the command below passed on 2026-07-11:

```sh
npx wrangler versions deploy \
  e668210c-6675-4ec9-bcbc-d2734519b3a8@100% \
  --name jalved-admin-studio --yes
```

For an emergency rollback to another known version:

```sh
npx wrangler rollback VERSION_ID \
  --name jalved-admin-studio \
  --message "Admin Studio rollback" --yes
```

After rollback, verify `/login`, authenticate, verify `/`, `/orders`,
`/analytics`, `/system`, security headers, role denials, browser console, and
an error-only Worker tail.

## D1 recovery boundary

Do not restore D1 merely because Admin Studio fails; first roll back or disable
the separate Worker. D1 restoration is destructive and is warranted only if an
independent production-data audit proves source corruption.

If that independent evidence exists, use Cloudflare D1 Time Travel with the
bookmark above following the official restore confirmation workflow. Never run
that restore from an Admin Studio incident alone.
