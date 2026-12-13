# JalVed Store

The custom storefront and admin console behind JalVed, an Ayurvedic wellness D2C brand I co-founded in 2026. I built it with Claude Code and Codex: I wrote the requirements, reviewed the output, tested it with the team and ran it in production.

The store replaced a hosted Shopify setup. Almost all traffic came from Meta ads on Android phones, so the site is mobile first and built to load fast on 4G. At its peak it handled 10,000 to 12,000 visits a day.

## What it does

**Storefront** (`src/`)
- Product pages, cart and a short checkout form tuned for cash on delivery and UPI.
- Online payments through Cashfree and PayU, with recovery for payments that drop midway.
- Orders go straight to fulfilment: courier booking and tracking through the NimbusPost API.
- An LLM step (Gemini) turns addresses typed in Hindi into courier-ready text before handoff, so the team fixes fewer addresses by hand.
- PIN code checks before an order is placed, and a public order tracker at `/track`.
- Meta Conversions API events, plus a checkout funnel log to see where people drop off.

**Admin Studio** (`admin-studio/`)
- A separate, read-only console for the team with four roles.
- Views for orders, customers, products, fulfilment, acquisition and analytics.
- Audit logging, search, and checks that block any query that would change data.

## Stack

Astro, TypeScript and Tailwind on Cloudflare Workers, with Cloudflare D1 (SQLite) for orders and KV for caching. Database changes live in `migrations/`.

## Run it locally

```bash
npm install
npx wrangler d1 migrations apply jalved-store --local
npm run dev
```

Keys for payments, couriers, Meta and Gemini are read from environment variables (`.dev.vars` locally, Worker secrets in production). None are stored in this repository.

Tests: `npm test`, plus the admin console tests in `admin-studio/tests/`.

## Note

This is a cleaned copy of the working repository, published to show the code. Customer data, order exports, local databases and business documents were left out.
