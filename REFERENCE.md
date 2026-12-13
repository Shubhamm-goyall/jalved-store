# JalVed Store — Design Reference (ground truth for implementation)

Goal: 1:1 mobile-first recreation of jalvedstore.in (Shopify) product pages.
~100% of traffic is Meta ads on phones (Android majority, 4G). Speed = money.
Design for a ~380–430px viewport first; on desktop, center content in a
max-w-lg column. Everything below is transcribed from real screenshots.

## Brand
- Name: "JalVed" with "STORE" underneath in small letters (green leaf/droplet
  logo mark above the wordmark). Green: approx #5b8a35. Use text + a small
  inline SVG leaf/droplet; do NOT hotlink Shopify assets.
- Body font: bold, rounded, friendly sans — use Poppins (Google Fonts,
  weights 400/600/700, `display=swap`, preconnect). Prices/CTAs are heavy (700).
- Palette: red CTA/price #e02424 (bright warm red), green CTA #6a8f3f
  (olive/leaf green), black text #111, soft cream/white background #fff,
  light grey cards #f6f6f6, footer band deep red #d92b2b (white text).

## Header (sticky, white, subtle bottom border)
- Left: hamburger menu icon. Center: JalVed logo (link home). Right: search
  icon + cart icon with a small black circular count badge.
- A thin red underline accent sits under the centered logo (like a tab
  indicator) on product pages.
- Cart = client-side (localStorage), badge shows item count.

## Product page (src/pages/products/[slug].astro) — order of sections
1. Image carousel: square product images, swipeable (CSS scroll-snap, no JS
   lib), rounded corners, dots or 1/4 counter. First image eager +
   fetchpriority high; rest lazy.
2. Title: very large, extrabold, black, tight leading. e.g. "Sugar Balance
   Nabhi Oil".
3. Price row: "Rs. 689.00 INR" big bold red + "Rs. 1,199.00 INR" grey
   strikethrough beside it. Below: red pill badge "🏷 42% Discount" (white
   text, tag icon, computed from mrp vs price, rounded-md).
4. "Select Pack" label (bold black) + variant pills: selected = solid black
   bg, white text, rounded-full; unselected = white bg, black border. Pills
   update price/discount + selected variant for order buttons.
5. CTA buttons, full-width, stacked, both large (py-4, rounded-lg, text-lg
   bold):
   - Red: "🛍 Order Now - Cash on Delivery" (bag icon)
   - Green below it: "Pay Online & Get ₹100 Extra Discount"
6. Delivery timeline card (light grey rounded card): three columns —
   "Ordered" (shopping bag icon) » "Shipped" (airplane icon) » "Delivered"
   (open box icon) with `»` chevrons between; under each a date: Ordered =
   today, Shipped = tomorrow, Delivered = today+4 days, formatted like
   "Jul 8" (IST, computed at request/render time — pages are prerendered
   daily-agnostic, so compute dates client-side with a tiny inline script).
7. Trust badges row: 5 circular black-and-white "rubber stamp" style badges
   in a row (small, ~64px): EASY RETURNS / MONEY BACK GUARANTEE / FREE
   DELIVERY / CUSTOMER SUPPORT 24/7 / 100% GUARANTEED QUALITY. Recreate with
   pure CSS/SVG (circle border, ribbon band, small icon, tiny caps text).
8. Description content: the remaining product images stacked full-width
   (rounded-xl, small gap) — these are designed infographic banners
   (Benefits, Who Can Use, 3-Step Method, Ingredient Spotlight). Render
   `descriptionHtml` from data if it has meaningful text, but the images are
   the primary content.
9. Related products carousel: horizontal scroll-snap cards ("From Rs. 699.00"
   red + strikethrough grey), arrows + "1/4" counter, "Free shipping" style
   feature cards mixed in are OK to skip.
10. FAQ accordion (native <details>) — generic store FAQs (delivery time,
    COD availability, returns).
11. Sticky bottom bar (UPDATED from new screenshot — TWO buttons side by
    side, fixed at bottom, appears after scrolling past the hero CTAs via
    IntersectionObserver):
    - Left button: burnt orange (#bf4722, rounded-2xl), two lines centered:
      "Order Now" (bold, white, text-xl) / "Cash on Delivery" (lighter
      peach-white subtitle).
    - Right button: very dark forest green (#1d2e24, rounded-2xl), three
      lines centered: "Pay Online" (bold white text-xl) / "Rs. {price-100}
      · Save ₹100" / "Secured by ⚡ PayU" (small, white).
    - Both ~equal width with a small gap, sit above safe-area inset.
12. Footer: deep red band, white text: "Welcome to Mithila Enterprises",
    "GSTIN: 03GQGPM3831R1ZC", short marketing paragraph, links (Privacy,
    Terms, Shipping, Refund, Contact — pages can be stubs).

## Home page
- Hero: simple brand banner + featured product grid (cards: image, title,
  red "From Rs. X" + grey strikethrough MRP, tap → product page).
- Products from src/data/products.json. Health products first (tags/order
  as in data), misc items after.

## Checkout (separate task — do not build in the UI task, but wire hooks)
- CTA buttons call `window.jvCheckout({ slug, variantId, qty })` when
  defined. If undefined, fall back to `location.href = '/checkout?slug=…&variant=…'`.
- The modal (from screenshots, full detail): bottom-sheet style overlay,
  white, rounded top corners, scrollable. "Enter delivery details" title
  (bold, left) + X close (right); thin divider; product row (square
  thumbnail with a small dark circular qty badge on its corner, title bold,
  variant subtitle grey, price right "Rs. 649.00" bold); light-bordered
  rounded box with "Subtotal … Rs. X" row and bold "Total … Rs. X" row;
  labelled fields, each label bold black with red asterisk, input = a
  rounded-xl light-bordered group with a left icon cell (person/phone/pin/
  hash icons, pale blue-grey) separated by a vertical divider from the text
  input: Name*, Mobile Number* ("10-digit mobile number", tel, 10 digits),
  Address*, Landmark ("any nearby place", optional), PIN code* ("6-digit
  PIN code", numeric 6), City*, State* (plain text input with pin icon,
  placeholder "State").
- Bottom of modal — TWO stacked full-width buttons:
  1. Dark forest green (#1d2e24) rounded-xl: left "Pay Online · Save ₹100"
     bold white, right "Rs. {total-100} · UPI / Card" white.
  2. Burnt orange (#bf4722) rounded-xl: left "Place Order · Cash on
     Delivery" bold white, right "Rs. {total}" white.
- Payment: PayU is the gateway. Pay Online = total − ₹100. If PAYU_KEY /
  PAYU_SALT env vars are configured, Pay Online posts the PayU hosted-
  checkout form (hash server-side in the Worker); until then it records the
  order with payment_method='online_requested' and shows the thank-you page
  with a "we'll share a payment link on WhatsApp/call" note. COD always
  records payment_method='cod'.
- On success: thank-you page with order number, Purchase event hook
  (window.jvTrack), and the customer's address saved (phone-keyed) for
  prefill next time (localStorage + customers table upsert).

## Engineering rules
- Astro static output; every page prerendered. API routes (later) opt out.
- Tailwind v4 (already configured via @tailwindcss/vite).
- JS budget: only tiny inline vanilla scripts (variant selector, sticky bar,
  cart badge, delivery dates, carousel counter). No React/heavy islands.
- All images from /products/… (local, already optimized ~1000px JPEG). Always
  set width/height (1000×1000 for product shots) + loading=lazy below fold.
- data source: src/data/products.json — shape:
  { slug, title, descriptionHtml, vendor, tags[], images[/products/x.jpg],
    variants[{ id, title, price, mrp, available, grams, sku }] }
- SEO: title/description per product, OG image = first product image,
  canonical. Meta Pixel hook: `window.jvTrack(event, data)` stub called on
  ViewContent (product page load) and AddToCart/InitiateCheckout (CTA click)
  — define a no-op stub in the layout; real pixel wiring comes later.
- Currency format: "Rs. 1,199.00" (Indian grouping not required; two
  decimals, prefix "Rs. ").
- Do not touch nimbuspost/BPO code; this repo is standalone.
