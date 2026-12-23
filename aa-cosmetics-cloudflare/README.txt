A&A COSMETICS — CLOUDFLARE PAGES SECURITY + D1 ORDERS

This package is for the existing Cloudflare Pages project connected to GitHub.
The storefront design and admin panel layout are retained.

WHAT THIS UPDATE DOES
- Admin password remains a Cloudflare secret and is checked by a Pages Function.
- Successful admin login uses an HttpOnly, Secure, SameSite=Strict session cookie.
- Failed admin logins are counted per client IP using a keyed hash in D1. Five failures in a 15-minute window block further attempts for that window.
- Customer orders are written to Cloudflare D1 before WhatsApp opens.
- Product catalogue, prices, item discounts, variants, stock quantities, promo rules, delivery fees, payment options, and storefront settings are stored in D1.
- Checkout recalculates prices and totals on the server from the D1 catalogue; browser-submitted prices and totals are ignored.
- Stock is decremented atomically with order-item insertion and restored when an order is cancelled.
- Only a signed-in admin can list orders or change order status.
- New orders are no longer saved in browser localStorage. Any orders already present in the old browser-local store are left in that browser as a legacy backup; they are not automatically imported into D1.
- Customer order data is validated and bounded before it is stored.

IMPORTANT LIMITATION
The catalogue/settings are now server-authoritative in D1. The initial migration seeds the catalogue matching the current storefront. Existing browser-local catalogue edits are not automatically imported; before deploying, export or record any custom products, prices, stock, or settings that you changed in the old admin panel, then re-enter them after the new package is deployed. Existing browser-local orders are not automatically imported. Test the full checkout, inventory decrement, cancellation/restock, and admin save workflow before accepting live orders.

FILES TO COPY INTO THE ROOT OF YOUR EXISTING GITHUB REPOSITORY
- index.html (replace the existing file)
- _headers
- functions/api/admin-login.js
- functions/api/admin-session.js
- functions/api/admin-logout.js
- functions/api/_auth.js
- functions/api/orders.js
- functions/api/store.js
- functions/api/order-status.js
- migrations/0001_orders_and_login_limits.sql
- migrations/0002_catalogue_settings_inventory.sql
- migrations/0003_catalogue_archive_flag.sql

Do NOT copy Vercel files. This package has no Vercel configuration.

SETUP A — CREATE THE D1 DATABASE
1. Open Cloudflare Dashboard -> Workers & Pages -> D1 SQL Database (or Storage & databases -> D1).
2. Create a database named: aa-cosmetics-orders
3. Open that database's Console.
4. Run all SQL from migrations/0001_orders_and_login_limits.sql in the D1 Console.
5. Then run all SQL from migrations/0002_catalogue_settings_inventory.sql in the same Console.
6. Then run all SQL from migrations/0003_catalogue_archive_flag.sql in the same Console. This adds the `is_archived` column required by the current catalogue API; without it, catalogue reads and admin saves fail.
7. Confirm that tables named `orders`, `admin_login_attempts`, `store_settings`, `catalog_products`, and `order_items` exist, and that `catalog_products` includes `is_archived`.

SETUP B — BIND D1 TO PAGES
1. Open Workers & Pages -> your A&A Cosmetics Pages project.
2. Go to Settings -> Bindings -> Add -> D1 database.
3. Set Variable name exactly to: DB
4. Select the `aa-cosmetics-orders` database and save.
5. Redeploy the Pages project after adding the binding. The binding is not available to a deployment until it has been redeployed.

SETUP C — ADD CLOUDFLARE SECRETS
In Pages project -> Settings -> Variables and Secrets, add these encrypted secrets for Production:
- ADMIN_PASSWORD: a new, unique password with at least 16 characters.
- ADMIN_SESSION_SECRET: a separate random secret with at least 32 characters (48+ random characters recommended).
Never put these values in GitHub or index.html. Do not send them in chat.
Redeploy after saving the secrets.

SETUP D — CLOUDFLARE EDGE RATE LIMITING
Create two Rate limiting rules in Cloudflare Dashboard -> Security -> Security rules -> Create rule -> Rate limiting rules.

Rule 1: Admin login
- Name: A&A Admin Login Limit
- Expression: (http.request.uri.path eq "/api/admin-login" and http.request.method eq "POST")
- Counting characteristic: IP
- Rate: 5 requests per 10 seconds (Cloudflare Free supports this period)
- Action: Block
- Mitigation timeout: 10 seconds (or the shortest available duration)

Rule 2: Customer order submissions
- Name: A&A Order Submission Limit
- Expression: (http.request.uri.path eq "/api/orders" and http.request.method eq "POST")
- Counting characteristic: IP
- Rate: 10 requests per 10 seconds (if your plan offers this threshold; otherwise use the closest lower threshold available)
- Action: Block
- Mitigation timeout: 10 seconds (or the shortest available duration)

The Pages Function also enforces a longer failed-password cooldown, so the login protection does not depend only on the edge rule. Because login uses an AJAX/API response, use Block rather than an HTML Managed Challenge on this endpoint. Cloudflare documents 5 requests per 10 seconds and a 10-second mitigation duration for Free plans; Pro and above offer longer periods/durations.

SETUP E — DEPLOY FROM GITHUB
1. Copy the files listed above into the root of your repository, preserving the `functions/api` and `migrations` folders.
2. Commit and push to the branch connected to Cloudflare Pages.
3. Wait for the Pages deployment to finish successfully.
4. Check the Pages deployment logs if Functions are not detected. The `functions` directory must be in the Pages project root (not inside a static build output subfolder).

TEST BEFORE TAKING REAL ORDERS
1. Open the storefront and place a clearly labelled test order using your own test details. It should use the server-calculated product price, discount, promo, delivery fee, and total, decrement stock in D1, save the order, and open WhatsApp with the same order reference.
2. Open #/admin and sign in. The order should appear in the Orders section.
3. Change its status. Refresh the admin panel; the status should remain changed. Cancelling an order should return its quantities to stock; reopening it should reserve stock again.
4. Try five incorrect passwords, then confirm further attempts are temporarily blocked. Wait for the cooldown before testing the correct password.
5. Delete test customer data from D1 after testing if you do not want it retained.

PRIVACY / OPERATIONS
Customer names, phone numbers, addresses, notes, and order contents are personal data. Restrict Cloudflare account access, use a strong unique password and MFA on the Cloudflare account, and only retain order data as long as your business needs it. Do not share D1 exports publicly.

CATALOGUE MIGRATION WARNING
The migration seeds the catalogue values visible in the provided index.html. If you made custom product or settings changes in the old browser-only admin panel, those edits are not in D1 and will not be migrated automatically. Record them before replacing your old site, then re-enter them in the admin panel after setup.
