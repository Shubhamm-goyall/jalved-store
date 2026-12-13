# JalVed Admin Studio Acceptance Matrix

Updated: 2026-07-12

The existing `/admin` dashboard remains frozen. Admin Studio's production D1
binding is read-only; owner-only store changes cross one audited allowlisted
proxy and are executed by narrowly scoped storefront admin APIs. Internal notes
and audit events write only to a separate Studio-owned D1.
`Local verified` means the production build was exercised against a local read-only copy of the current D1 source.
It does not mean deployed.

| Capability | Expected behavior | Status | Evidence | Security / permissions | Responsive / accessibility | Deployment / remaining risk |
|---|---|---|---|---|---|---|
| Application isolation | Separate routes, assets, config, sessions and Worker identity; no edits to `/admin` | Local verified | `wrangler.jsonc` names `jalved-admin-studio`; source confined to `admin-studio/`; contract test passes | Existing Worker name is forbidden by test | N/A | Isolated preview deployment pending |
| Production read barrier | All Studio source access is one SELECT/WITH statement; no production D1 run/exec or mutation SQL | Staging verified | `readonly-db.ts`; source-tree scan; contract tests | Store actions are confined to `store-actions.ts`, owner sessions, an endpoint allowlist, and the storefront credential secret | N/A | Keep the contract test as a release gate |
| Authentication | No tokens in URLs; signed 8-hour HttpOnly Strict cookie; production fails closed | Local verified | Valid, invalid, tampered and sign-out browser flows; auth unit tests | Separate Worker secrets; CSP; origin checks enabled | Login inspected at desktop/mobile | Secrets must be provisioned on isolated Worker |
| Roles | Owner, analyst, support and viewer receive least-privilege workspaces | Staging verified | Permission matrix tests plus deployed role-token HTTP checks | Owner: all; analyst/viewer: aggregate/catalog; support: PII operations; denied reads redirect to 403 | Navigation filters by role | Dedicated secrets provisioned on isolated Worker |
| Overview | Real sales, orders, customers, sessions, conversion, AOV, delivery, revenue rhythm, product/state leaders, recent orders | Local verified | `/` reads current D1 snapshot; values cross-checked with source counts | Owner/support only because recent orders contain PII | 1280 desktop and 390 mobile; no page overflow | Production-source comparison pending |
| Orders | Search, payment/fulfillment/Nimbus filters, safe sorting, pagination and immutable detail | Local verified | `/orders`, `/orders/JS00003`; local 200 responses in 3–4 ms | Owner/support only; no mutation controls or endpoints | Semantic table; mobile horizontal table affordance | CSV intentionally absent to reduce PII exfiltration |
| Customers | Search, value/recency/delivery segmentation, profile and linked order history | Local verified | `/customers`, `/customers/1` | Owner/support only; no edits/exports | Semantic table and responsive profile | Tags, consent, notes and address history absent in source |
| Fulfillment | Status/value overview, open-order aging, lifecycle health and Nimbus failure diagnostics | Local verified | `/fulfillment` | Owner/support only; retry is impossible from Studio | Desktop/mobile verified | No durable Nimbus event/job source exists |
| Products | Catalog joined to revenue/payment outcomes; owner can create products with images, descriptions, tags, variants, price/MRP discounts, SKU, weight, availability, and publish/draft state | Local verified; deploy pending | `/products`, product builder, parser/security tests, both production builds | Form is owner-only; image and catalog writes use the audited storefront proxy; customer prices remain server-canonical | Responsive builder rules, labelled controls, image preview, horizontal table containment | Production dry-run and 390/1280 browser QA pending deployment |
| Inventory | Never imply on-hand stock when the catalog only stores availability booleans | Proven unavailable | System and Products show explicit coverage gaps | Product variants can be available/unavailable, but no quantity is invented | Gap state is readable at mobile | Requires a real inventory source for on-hand counts and reservations |
| Analytics | Daily revenue, AOV, session conversion, payment economics, COD/prepaid trend, product outcomes and cohorts | Staging verified | `/analytics?range=all`; production COD order and sales values cross-checked | Owner/analyst/viewer; no PII rows | Accessible SVG charts include hidden data tables; 390/1280 | COGS/profitability absent in source |
| Checkout intelligence | Sessions, funnel trend, exact accepted COD/prepaid mix, devices, sources, IST hour demand, product/state abandonment, recovery and age | Staging verified | `/checkout?range=all`; production showed 31 sessions, 1 accepted COD order, 3 open checkout records | Owner/analyst/viewer; support denied; aggregate-only | 390/1280 no overflow; charts have legends, tooltips and screen-reader tables | Abandoned payment intent and product-level sessions are explicitly unavailable because source does not record them |
| Acquisition | UTM source/campaign orders and sales with explicit attribution coverage | Local verified | `/acquisition` | Aggregate roles; no customer rows | Responsive cards/tables | Spend, clicks and platform reconciliation absent |
| Operations and store actions | Masked Nimbus state, allowlisted Nimbus/logo actions, product create/publish actions, and Studio-owned audit events | Local verified; prior actions staged | `/operations`, `/products`, `/api/actions/[action]`, store-action confinement tests | Owner only; server-to-server credential; no client token exposure; every result is audited | Responsive forms and named controls | Re-run deployed dry-run and browser checks for the new product workflow |
| Studio notes | Internal order notes and audit events are isolated from production | Staging verified | `STUDIO_DB` is `jalved-admin-studio`; production table names blocked by contract test | Owner/support only; separate database binding | Order detail form remains accessible | Studio note deletion/editing is not implemented |
| System | Source counts/freshness, migrations, masked setting presence and honest capability coverage | Staging verified | `/system`; settings values never rendered | Owner only | 3/2/1-column responsive cards | None known for current read coverage |
| Command palette | `/` opens filtered workspace navigation; Escape closes and restores focus | Local verified | Browser keyboard test | Only permitted workspaces appear | Keyboard tested; accessible dialog/name | None known |
| Error states | Authentication error, no-results states, 403, 404 and source-unavailable 500 | Implemented; partial browser | Invalid token and 404 browser tested | 403 route does not expose denied data | One H1 and named controls | Forced D1 outage verification pending |
| Security headers | No framing, no MIME sniffing, restricted permissions, same-origin referrer, strict CSP | Local verified | Local header inspection | Script CSP has no `unsafe-inline`; style inline remains for data-driven geometry | N/A | Recheck isolated preview headers |
| Accessibility | Named controls/links, labels, heading structure, focus, reduced motion and no page overflow | Staging verified | Six affected routes at both 390 and 1280: zero unnamed controls, duplicate IDs, H1 errors, or page overflow | Role denial is explicit | Chart data remains accessible without affecting layout; browser console clean | Automated axe suite not installed |
| Performance | Bounded batched queries and server-rendered navigation | Staging verified | Local built Worker handlers: Checkout 10 ms, Analytics 3 ms, Products/Product 2 ms | Read batching and page limits | No client framework hydration | Edge latency varies; add synthetic monitor later |
| Observability | PII-free read event with request ID, role, resource, status and duration | Staging verified | Cloudflare tail captured `studio_read` on version `e668210c…`; `X-Request-ID` present | Application log omits raw path, tokens, names, phones and query strings | N/A | Platform request metadata remains subject to Cloudflare retention controls |
| Deployment | Isolated workers.dev release without changing existing Worker | Isolated staging deployed | `https://jalved-admin-studio.beyondpages.workers.dev`; version `ef8c9996-ebec-4e31-abf9-6ea1ca985df9` | Existing `jalved-store` Worker unchanged; only five Studio auth/signing secrets remain | Deployed 390/1280 affected-route pass | Custom production hostname/release decision pending |

## Production source safety checkpoint

- D1: `jalved-store` (`b25f1001-5cc5-4107-989f-bb38091fac26`), APAC, 10 tables, 2.36 MB.
- Time Travel bookmark before preview deployment: `00000061-00000000-000050a5-7924a1d51c3061cf2b304e22882b4325`.
- Migration inspection: no unapplied migrations.
- Pre/post read-only count query: 1 order, 1 customer, 31 sessions, 3 abandoned checkouts; `meta.rows_written = 0` and `changed_db = false` both times.
- The local UI verification snapshot contains historical/sample orders and is not presented as current production evidence.

## Isolated staging deployment

- URL: `https://jalved-admin-studio.beyondpages.workers.dev`
- Worker: `jalved-admin-studio` (not `jalved-store`). Astro's redirected deploy configuration ignored the intended `preview` environment suffix, so this new workers.dev-only Worker is treated as staging.
- Current version: `ef8c9996-ebec-4e31-abf9-6ea1ca985df9` (code version `68078027-621e-41bb-ba45-45684171d02a` plus removal of the unused storefront mutation secret).
- Resources: production D1 read binding `DB`; Studio-owned D1 `STUDIO_DB`; isolated session KV `58efad388db5468cab8fce03540a86ff`; `ASSETS`; `IMAGES`; observability.
- Secrets provisioned without printing values: owner, analyst, support, viewer and session-signing secrets.
- Deployed browser: affected routes at 390 and 1280, real production data, mobile and desktop chart layouts, no page overflow, unnamed controls, duplicate IDs, H1 issues, or console warnings/errors.
- Deployed permission checks: analyst/viewer Checkout 200 and PII routes denied; support Orders 200 and Checkout denied.
- Error tail: no error invocations during a nine-route smoke pass.
- PII-free application log sample: resource `orders`, role `owner`, HTTP 200, duration and request ID only.

## Current verification commands

```sh
cd admin-studio
npm test
npm run build
```

Current result: 22 Admin Studio tests and 6 storefront catalog tests passed; both production builds completed.

## Deliberate source gaps

The current production schema has no truthful source for on-hand inventory,
locations, transfers, purchasing, automatic discount campaigns, gift cards, returns,
exchanges, refunds, staff accounts, mutation audit events, durable integration
jobs, COGS, advertising spend, or consent history. Admin Studio exposes these
as readiness gaps instead of generating fake modules or values. Variant MRP
discounts and availability are catalog fields; they are not inventory counts or
campaign rules. Adding the remaining capabilities requires explicit operational
sources and integration contracts.
