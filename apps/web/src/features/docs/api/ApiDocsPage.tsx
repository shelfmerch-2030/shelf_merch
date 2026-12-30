import type { ReactNode } from "react";
import { DocsHeading, DocsShell } from "../DocsShell";
import { useDocsMeta } from "../useDocsMeta";
import "./api-docs.css";

const NAV = [
  { to: "#overview", label: "Overview" },
  { to: "#authentication", label: "Authentication" },
  { to: "#test-mode", label: "Test mode" },
  { to: "#idempotency", label: "Idempotency" },
  { to: "#errors", label: "Errors" },
  { to: "#rate-limits", label: "Rate limits" },
  { to: "#pagination", label: "Pagination" },
  { to: "#products", label: "Products & SKUs" },
  { to: "#catalog", label: "Catalog import & sync" },
  { to: "#sku-mappings", label: "SKU mappings" },
  { to: "#quote", label: "Quote first" },
  { to: "#create-order", label: "Create an order" },
  { to: "#bulk-orders", label: "Bulk orders" },
  { to: "#print-placement", label: "Print placement" },
  { to: "#artwork-preview", label: "Artwork preview" },
  { to: "#decoration-pricing", label: "Decoration pricing" },
  { to: "#price-a-design", label: "Price a design" },
  { to: "#files", label: "Files" },
  { to: "#mockup-template", label: "Mockup template" },
  { to: "#read-orders", label: "Read orders" },
  { to: "#update-cancel", label: "Update & cancel" },
  { to: "#issues", label: "Report a problem" },
  { to: "#statuses", label: "Order statuses" },
  { to: "#shipping", label: "Shipping & tracking" },
  { to: "#webhooks", label: "Webhooks" },
  { to: "#verify", label: "Verify signatures" },
  { to: "#events", label: "Events (catch up)" },
  { to: "#simulate", label: "Sandbox simulate" },
  { to: "#data-erasure", label: "Data erasure" },
  { to: "#status", label: "Status" },
  { to: "#debugging", label: "Request logs" },
  { to: "#sdks", label: "Playground & SDKs" },
  { to: "#versioning", label: "Versioning" },
] as const;

function Code({ children, lang }: { children: string; lang?: string }) {
  return (
    <pre className="api-code" data-lang={lang}>
      <code>{children.trim()}</code>
    </pre>
  );
}

function Endpoint({ method, path }: { method: string; path: string }) {
  return (
    <p className="api-endpoint">
      <span className={`api-method api-method--${method.toLowerCase()}`}>{method}</span>
      <code>/api/public/v1{path}</code>
    </p>
  );
}

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="api-table-wrap">
      <table className="api-table">
        <thead>
          <tr>{head.map((h) => <th key={h}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const BASE = typeof window !== "undefined" ? `${window.location.origin}/api/public/v1` : "https://shelfmerch.io/api/public/v1";

/** Public reference for the ShelfMerch Orders API (v1). */
export function ApiDocsPage() {
  useDocsMeta({
    title: "ShelfMerch Orders API · Documentation",
    description: "Send orders to ShelfMerch for printing and shipping, and receive status webhooks.",
    canonicalPath: "/docs/api",
  });

  return (
    <DocsShell className="api-docs" activePath="/docs/api" nav={NAV} navTitle="Orders API" breadcrumbs={[{ label: "Home", to: "/" }, { label: "Orders API" }]}>
      <h1>ShelfMerch Orders API</h1>
      <p className="api-lead">
        Send your customers' orders to ShelfMerch from your store, ERP or checkout. We print, pack and ship them, and
        tell you when they move through production with signed webhooks.
      </p>

      <DocsHeading id="overview">Overview</DocsHeading>
      <ul>
        <li>Base URL: <code>{BASE}</code></li>
        <li>JSON in, JSON out. Field names are <code>snake_case</code>; times are ISO 8601 UTC; money is INR.</li>
        <li>Machine-readable spec: <a href={`${BASE}/openapi.json`}>openapi.json</a> (import into Postman, Insomnia or an SDK generator).</li>
        <li>Typical flow: <b>create an order</b> → receive <code>order.received</code> → <code>order.in_production</code> → <code>order.shipped</code> (with tracking) → <code>order.delivered</code>.</li>
      </ul>

      <DocsHeading id="authentication">Authentication</DocsHeading>
      <p>
        A company admin creates API keys in <b>Settings → Developers</b>. Send the key as a bearer token on every request.
        Keys are shown once; keep them on your server (never in a browser or mobile app). Revoke a leaked key immediately
        from the same screen.
      </p>
      <Code lang="bash">{`curl ${BASE}/orders \\
  -H "Authorization: Bearer smk_live_…"`}</Code>
      <p>Each key has scopes (all are granted by default; untick any you don't need when creating the key):</p>
      <Table
        head={["Scope", "Allows"]}
        rows={[
          [<code>orders:write</code>, "Create, update and cancel orders"],
          [<code>orders:read</code>, "Read orders"],
          [<code>products:read</code>, <>GET <code>/products</code></>],
          [<code>catalog:read</code>, <>Read the catalog, categories and your imports (<code>/catalog/…</code>)</>],
          [<code>catalog:import</code>, "Import catalog products and remove imported ones"],
          [<code>sku_mappings:read</code>, "List and read your SKU mappings"],
          [<code>sku_mappings:write</code>, "Create, replace and delete SKU mappings"],
        ]}
      />
      <p>
        A request without the needed scope gets <code>403 insufficient_scope</code>. Keys created before a scope existed
        don't have it — create a new key.
      </p>
      <p><b>Keeping keys safe</b> (all in Settings → Developers):</p>
      <ul>
        <li><b>Roll</b> a key to get a new secret with the same access. The old key keeps working for the overlap you
          choose (up to 7 days), so you can deploy the new one without downtime.</li>
        <li><b>Expiry:</b> give a key an end date when you create it.</li>
        <li><b>Allowed IPs:</b> restrict a key to your servers' IPs or CIDR ranges. Calls from anywhere else get{" "}
          <code>403 api_key_ip_not_allowed</code>.</li>
      </ul>

      <DocsHeading id="test-mode">Test mode</DocsHeading>
      <p>
        Keys starting <code>smk_test_</code> create <b>sandbox orders</b>: fully validated and stored, visible only to test
        keys, but never printed, shipped or billed. Webhook endpoints are also test or live, and receive order events only
        for orders of the same mode. Catalog data is the same in both modes: SKU mappings and catalog imports are shared by
        test and live keys, and catalog events go to subscribed endpoints of both modes. Build against a test key, then swap
        in a live key.
      </p>

      <DocsHeading id="idempotency">Idempotency</DocsHeading>
      <p>
        <code>POST /orders</code> requires an <code>Idempotency-Key</code> header (a UUID per logical order is ideal). If a
        request times out, retry with the <b>same key</b>: you get the original response (with
        <code>Idempotent-Replay: true</code>) instead of a duplicate order. Keys are remembered for 24 hours. A key belongs to
        one request: reusing it with a <b>different</b> body returns <code>422 idempotency_key_reused</code> — generate a new
        key for every new order. Independently,
        <code>external_id</code> is unique: a second order with the same <code>external_id</code> returns
        <code>409 order_exists</code> with the existing order id.
      </p>
      <Code lang="bash">{`curl -X POST ${BASE}/orders \\
  -H "Authorization: Bearer smk_test_…" \\
  -H "Idempotency-Key: 7c9f6a1e-2b1d-4d2e-9f00-1a2b3c4d5e6f" \\
  -H "Content-Type: application/json" \\
  -d @order.json`}</Code>

      <DocsHeading id="errors">Errors</DocsHeading>
      <p>Errors use HTTP status codes and one envelope. <code>code</code> is stable — branch on it, not on <code>message</code>.</p>
      <Code lang="json">{`{
  "error": {
    "type": "invalid_request_error",
    "code": "validation_failed",
    "message": "2 problems with this order",
    "param": "items[0].sku",
    "details": [
      { "param": "items[0].sku", "code": "unknown_sku", "message": "SKU TEE-RED is not mapped to a ShelfMerch product" },
      { "param": "shipping_address.pincode", "code": "invalid_pincode", "message": "Indian pincodes have 6 digits" }
    ],
    "request_id": "c0a8012e-…"
  }
}`}</Code>
      <Table
        head={["Status", "type", "Common codes", "What to do"]}
        rows={[
          ["400", "invalid_request_error", <code>validation_failed, idempotency_key_required, invalid_json, invalid_cursor</code>, "Fix the request"],
          ["401", "authentication_error", <code>api_key_missing, api_key_malformed, api_key_invalid, api_key_revoked, api_key_expired</code>, "Check the key"],
          ["403", "permission_error", <code>insufficient_scope, test_mode_only, api_key_ip_not_allowed, tenant_inactive</code>, "Use a key with the scope / a test key / an allowed IP"],
          ["404", "not_found_error", <code>resource_missing, route_not_found</code>, "Wrong id or path, or the order belongs to the other mode"],
          ["409", "conflict_error", <code>order_exists, order_locked, order_not_cancellable, invalid_transition</code>, "Read the order and reconcile"],
          ["413", "invalid_request_error", <code>payload_too_large</code>, "Send a smaller body (1 MB limit)"],
          ["422", "invalid_request_error", <code>validation_failed</code>, "See details[] — unknown_sku, product_unavailable, variant_unavailable, out_of_stock, invalid_pincode, invalid_phone, pincode_not_serviceable, file_not_found and the print placement codes"],
          ["422", "invalid_request_error", <code>idempotency_key_reused</code>, "Use a new Idempotency-Key for a new request"],
          ["429", "rate_limit_error", <code>rate_limited</code>, "Wait Retry-After seconds"],
          ["5xx", "api_error", <code>internal_error</code>, "Retry with the same Idempotency-Key"],
        ]}
      />
      <p>Every response has an <code>X-Request-Id</code> header — include it when contacting support.</p>

      <DocsHeading id="rate-limits">Rate limits</DocsHeading>
      <p>
        120 requests per minute per key. Every response carries <code>X-RateLimit-Limit</code>,{" "}
        <code>X-RateLimit-Remaining</code> and <code>X-RateLimit-Reset</code> (seconds until the window resets); a{" "}
        <code>429</code> also carries <code>Retry-After</code> (seconds). Use webhooks instead of polling for status.
      </p>

      <DocsHeading id="pagination">Pagination</DocsHeading>
      <p>
        Every list endpoint pages the same way. Send <code>limit</code>, and to get the next page pass the previous
        response's <code>next_cursor</code> as <code>cursor</code>. Keep going while <code>has_more</code> is true;
        on the last page <code>next_cursor</code> is <code>null</code>. Cursors are opaque — don't build or parse them.
      </p>
      <Code lang="json">{`GET /orders?limit=50
→ { "object": "list", "data": [ … ], "has_more": true, "next_cursor": "6750c1f2a7c4e2b1d0a9f311" }

GET /orders?limit=50&cursor=6750c1f2a7c4e2b1d0a9f311
→ { "object": "list", "data": [ … ], "has_more": false, "next_cursor": null }`}</Code>
      <p>
        Older names still work but are deprecated: <code>starting_after</code> (same as <code>cursor</code>) and{" "}
        <code>page</code> on <code>GET /products?type=catalog</code>.
      </p>

      <DocsHeading id="products">Products & SKUs</DocsHeading>
      <p>Each line's <code>sku</code> can be any of these, checked in order:</p>
      <ol>
        <li><b>Your own SKU</b>, mapped to a ShelfMerch product with the <a href="#sku-mappings">SKU mappings API</a> or in Settings → Developers.</li>
        <li><b>A branded listing id</b> (<code>collectionId:productId</code>) — a product you designed in ShelfMerch; your artwork and print placement come with it.</li>
        <li><b>A ShelfMerch catalog SKU or variant SKU</b> — a blank; send <code>artwork_url</code> for what to print.</li>
      </ol>
      <p>
        Instead of <code>sku</code>, a line can carry our ids from the <a href="#catalog">Catalog API</a>:{" "}
        <code>variant_id</code> (the exact size/colour) or <code>product_id</code> with <code>size</code>/<code>color</code>.
        Send exactly one of <code>sku</code>, <code>product_id</code> or <code>variant_id</code> per line.
      </p>
      <p>
        <code>size</code> and <code>color</code> pick the variant (<code>2XL</code> and <code>XXL</code> are the same).
        <code>GET /products</code> lists what you can order — your branded listings and mapped SKUs — with{" "}
        <code>product_id</code> and <code>variants[].id</code>. For the full ShelfMerch catalog use{" "}
        <a href="#catalog"><code>GET /catalog/products</code></a>; <code>GET /products?type=catalog</code> still works but is
        deprecated.
      </p>
      <Endpoint method="GET" path="/products" />

      <DocsHeading id="catalog">Catalog import & sync</DocsHeading>
      <p>
        Bring ShelfMerch products into your own store or system, keep them up to date, and order them by our ids — no
        catalog mapping and no SKUs of your own. Needs <code>catalog:read</code> (and <code>catalog:import</code> to import).
      </p>
      <ol>
        <li>
          <b>Read the catalog.</b> <code>GET /catalog/products?limit=250</code>, following <code>next_cursor</code> until{" "}
          <code>has_more</code> is false. Each product has a stable <code>id</code>, SKU, images, category, specifications,
          GST-inclusive price, availability and <code>variants[]</code> with their own stable <code>id</code>, size, colour and price.
          Store our ids next to your records.
        </li>
        <li>
          <b>Import what you carry.</b> <code>POST /catalog/imports</code> with <code>{`{"all": true}`}</code> (optionally{" "}
          <code>category</code>) or <code>{`{"product_ids": [...]}`}</code> (up to 1,000). The summary says how many were
          imported, updated, skipped (unchanged since your last import) or failed; <code>GET /catalog/imports/{"{id}"}/items</code>{" "}
          gives the reason per product. Importing again never creates duplicates — send an <code>Idempotency-Key</code> so a
          retried request returns the same import.
        </li>
        <li>
          <b>Stay in sync.</b> Save the <code>sync_checkpoint</code> from your last full read and call{" "}
          <code>GET /catalog/products?updated_since=&lt;checkpoint&gt;&amp;imported=true</code> on a schedule. That returns
          new and changed products, including ones discontinued since (<code>status: "discontinued"</code> — stop selling them).
          Or subscribe a webhook endpoint to <code>catalog.product.price_changed</code>,{" "}
          <code>catalog.product.availability_changed</code>, <code>catalog.product.updated</code> and{" "}
          <code>catalog.product.discontinued</code> (sent for products you imported, within a few minutes of the change).
        </li>
        <li>
          <b>Order.</b> <code>{`"items": [{ "variant_id": "…", "quantity": 2 }]`}</code>.
        </li>
      </ol>
      <Endpoint method="GET" path="/catalog/products" />
      <Code lang="json">{`{
  "object": "list",
  "data": [{
    "object": "catalog_product",
    "id": "6a1f…c201",
    "sku": "APRN-1007",
    "name": "Sustainable Crew Neck",
    "status": "active",
    "category": { "path": ["Apparel", "T-Shirts"], "ids": ["…"], "labels": [] },
    "images": [{ "url": "https://…/front.png", "position": 1, "primary": true }],
    "price": { "amount": 392, "currency": "INR", "tax_inclusive": true, "gst_rate": 5 },
    "availability": { "status": "made_to_order", "quantity": null },
    "specifications": { "material": "Organic Cotton", "hsn_code": "6109", "min_order_quantity": 1, "production_days": 7, … },
    "variants": [
      { "id": "6a1f…d310", "sku": "APRN-1007", "sku_unique": false, "size": "L", "color": "Midnight Navy",
        "price": { "amount": 392, "currency": "INR", "tax_inclusive": true }, "available": true }
    ],
    "updated_at": "2026-11-25T10:00:00.000Z"
  }],
  "has_more": true,
  "next_cursor": "MjAyNi0xMS0yNVQx…",
  "sync_checkpoint": "2026-11-25T10:00:00.000Z"
}`}</Code>
      <p>
        <code>sku_unique: false</code> means several variants share that SKU — order those by <code>variant_id</code>.
        Prices include GST. Availability is <code>in_stock</code>, <code>out_of_stock</code>, <code>made_to_order</code> or{" "}
        <code>discontinued</code>.
      </p>
      <Endpoint method="GET" path="/catalog/products/{id or sku}" />
      <Endpoint method="GET" path="/catalog/categories" />
      <Endpoint method="POST" path="/catalog/imports" />
      <Code lang="json">{`// 201
{
  "object": "catalog_import",
  "id": "6a20…",
  "status": "completed",
  "summary": { "requested": 1000, "imported": 980, "updated": 12, "skipped": 5, "failed": 3 },
  "created_at": "…", "finished_at": "…"
}`}</Code>
      <Endpoint method="GET" path="/catalog/imports/{id}/items?result=failed" />
      <Endpoint method="GET" path="/catalog/imported" />
      <Endpoint method="DELETE" path="/catalog/imported/{product_id}" />
      <p>Removing a product from your imported list stops its catalog webhooks; it stays orderable while it is active.</p>

      <DocsHeading id="sku-mappings">SKU mappings</DocsHeading>
      <p>
        Keep your own SKUs and tell us once which ShelfMerch product each one is. After that, send your SKU in{" "}
        <code>items[].sku</code>. Sync from your system whenever products change — writes are safe to repeat. Needs the{" "}
        <code>sku_mappings:write</code> scope (<code>sku_mappings:read</code> to list).
      </p>
      <p>
        <code>catalog_sku</code> is a ShelfMerch product SKU or variant SKU from <code>GET /catalog/products</code>.
        A variant SKU fixes the size and colour — but only if it is unique (<code>sku_unique: true</code> in the Catalog
        API); when variants share the product's SKU, send the product SKU with <code>size</code> / <code>color</code>.
        Leave size/colour out to take them from each order line. Mappings belong to your workspace and are shared by test
        and live keys.
      </p>
      <Endpoint method="PUT" path="/sku-mappings/{sku}" />
      <Code lang="json">{`// PUT /sku-mappings/ACME-TEE-NAVY-L   (URL-encode SKUs containing / or spaces)
{ "catalog_sku": "APRN-1007", "size": "L", "color": "Midnight Navy", "artwork_url": "https://cdn.example.com/logo.png" }

// 201 Created (200 if it already existed — PUT replaces the whole mapping)
{
  "object": "sku_mapping",
  "sku": "ACME-TEE-NAVY-L",
  "catalog_sku": "APRN-1007",
  "product_name": "Sustainable Crew Neck",
  "variant": { "size": "L", "color": "Midnight Navy" },
  "artwork_url": "https://cdn.example.com/logo.png",
  "created_at": "2026-11-25T10:00:00.000Z",
  "updated_at": "2026-11-25T10:00:00.000Z"
}`}</Code>
      <Endpoint method="POST" path="/sku-mappings/bulk" />
      <p>
        Up to 1,000 rows (1 MB) per request. Each row succeeds or fails on its own, so always check{" "}
        <code>summary.failed</code> and each row's <code>error</code>.
      </p>
      <Code lang="json">{`{ "mappings": [
  { "sku": "ACME-MUG", "catalog_sku": "MUG-11OZ" },
  { "sku": "ACME-POLO", "catalog_sku": "SM-POLO-001", "color": "Maroon" },
  { "sku": "ACME-CAP", "catalog_sku": "NOPE" }
] }

// 200
{
  "object": "sku_mapping_bulk_result",
  "summary": { "created": 1, "updated": 0, "unchanged": 1, "failed": 1 },
  "data": [
    { "index": 0, "sku": "ACME-MUG", "result": "created", "mapping": { ... } },
    { "index": 1, "sku": "ACME-POLO", "result": "unchanged", "mapping": { ... } },
    { "index": 2, "sku": "ACME-CAP", "result": "failed",
      "error": { "code": "catalog_sku_not_found", "param": "catalog_sku", "message": "..." } }
  ]
}`}</Code>
      <Table
        head={["Row error code", "Meaning"]}
        rows={[
          [<code>catalog_sku_not_found</code>, "No active ShelfMerch product or variant has that SKU"],
          [<code>variant_not_found</code>, "The product isn't offered in that size / colour"],
          [<code>variant_conflict</code>, "A variant SKU was sent with a different size / colour"],
          [<code>duplicate_sku</code>, "The same sku appears twice in the batch (both rows are rejected)"],
          [<code>invalid_row</code>, "Missing or malformed field — see param"],
        ]}
      />
      <Endpoint method="GET" path="/sku-mappings?limit=50&starting_after={next_cursor}" />
      <Endpoint method="GET" path="/sku-mappings/{sku}" />
      <Endpoint method="DELETE" path="/sku-mappings/{sku}" />

      <DocsHeading id="quote">Quote first</DocsHeading>
      <p>
        <code>POST /orders/quote</code> takes the same body as creating an order (<code>external_id</code> optional) and runs
        every check — products, variants, print placement, address — then returns the priced lines, amounts and
        estimated ship date. Nothing is stored and no stock is taken. Use it at checkout to show the real price and catch
        problems before the customer pays.
      </p>
      <Endpoint method="POST" path="/orders/quote" />

      <DocsHeading id="create-order">Create an order</DocsHeading>
      <Endpoint method="POST" path="/orders" />
      <Code lang="json">{`{
  "external_id": "WEB-10042",
  "customer": { "name": "Asha Rao", "email": "asha@example.com", "phone": "9876543210" },
  "shipping_address": {
    "name": "Asha Rao",
    "phone": "9876543210",
    "line1": "12 MG Road",
    "line2": "Flat 4B",
    "city": "Bengaluru",
    "state": "Karnataka",
    "pincode": "560001",
    "country": "IN"
  },
  "items": [
    { "sku": "TEE-CLASSIC", "quantity": 2, "size": "L", "color": "Black" },
    { "sku": "SM-MUG-001", "quantity": 1, "artwork_url": "https://cdn.example.com/logo.png" }
  ],
  "notes": "Gift wrap",
  "metadata": { "cart_id": "c_981" }
}`}</Code>
      <Table
        head={["Field", "Required", "Notes"]}
        rows={[
          [<code>external_id</code>, "yes", <>Your order id; unique per mode; ≤100 chars of letters, digits and <code>. _ : # / -</code></>],
          [<code>shipping_address</code>, "yes", "name, phone (≥10 digits), line1, city, state, pincode (6 digits when country is IN); line2 and country optional (default IN)"],
          [<code>items[]</code>, "yes", <>1–100 lines. Each has exactly one of <code>sku</code>, <code>product_id</code> or <code>variant_id</code>; <code>quantity</code> 1–10,000; optional <code>size</code>, <code>color</code>, and either <code>artwork_url</code> (https, direct link to a print-ready PNG/PDF) or <a href="#print-placement"><code>print_areas</code></a> for exact size and position</>],
          [<code>items[].reference</code>, "no", "Your own line id (≤100 chars), echoed back on the line"],
          [<code>items[].method</code>, "no", <>Decoration method for the line's artwork — <code>dtf</code>, <code>embroidery</code>, <code>screen_print</code>, <code>engraving</code>, <code>sublimation</code> or <code>uv_print</code>. See <a href="#decoration-pricing">Decoration pricing</a></>],
          [<code>shipping_method</code>, "no", <><code>standard</code> (default) or <code>express</code></>],
          [<code>customer</code>, "no", "name, email, phone; name and phone default to the shipping address, email to empty. We never contact your customer."],
          [<code>notes</code>, "no", "≤1000 chars, shown to production"],
          [<><code>Idempotency-Key</code> header</>, "yes", <>Unique per order; retrying with the same key never creates a second order (see <a href="#idempotency">Idempotency</a>)</>],
          [<code>metadata</code>, "no", "Up to 20 key/values, echoed back on reads and webhooks"],
        ]}
      />
      <p>
        If a product comes in several sizes or colours, the line must identify one: a unique variant SKU, a{" "}
        <code>variant_id</code>, or <code>size</code> and <code>color</code>. Otherwise the order is rejected with{" "}
        <code>variant_unavailable</code> and a message saying what to send — we never pick a variant for you.
      </p>
      <p>
        <b>Missing or invalid fields:</b> the order is all-or-nothing. If anything is wrong, nothing is created and no
        stock is taken; the error lists every problem at once in <code>details[]</code> (each with <code>param</code>,{" "}
        <code>code</code> and <code>message</code>), so you can fix them in one go. Missing or malformed fields return{" "}
        <code>400 validation_failed</code>; fields that are well-formed but can't be fulfilled (unknown SKU, ambiguous
        variant, unserviceable pincode, out of stock, artwork problems) return <code>422</code>. A repeated{" "}
        <code>external_id</code> returns <code>409 order_exists</code> with the existing order's id.
      </p>
      <p>
        <b>Artwork is per line and optional.</b> A line takes its artwork from <code>artwork_url</code>,{" "}
        <code>print_areas</code>, the artwork saved on your SKU mapping, or your branded listing — in that order. A line
        with none of these is accepted as a <b>blank</b> product, so always send artwork for items you want printed.
      </p>
      <p>
        Send <code>mockup_url</code> for the front and <code>mockup_back_url</code> for the back as stable HTTPS image
        URLs. Set them on the SKU mapping for a reusable design or on the order line for the customer’s design.
        Sending either view on the line replaces the mapping’s views for that line. ShelfMerch saves the URLs on the
        order for fulfillment. Send the original print artwork and its placement in <code>print_areas</code>.
      </p>
      <p>Returns <code>201</code> with the order:</p>
      <Code lang="json">{`{
  "object": "order",
  "id": "6750c1f2a7c4e2b1d0a9f311",
  "number": "SM-2026-000123",
  "external_id": "WEB-10042",
  "status": "received",
  "test": false,
  "customer": { "name": "Asha Rao", "email": "asha@example.com", "phone": "9876543210" },
  "shipping_address": { "name": "Asha Rao", "phone": "9876543210", "line1": "12 MG Road", "line2": "Flat 4B",
    "city": "Bengaluru", "state": "Karnataka", "pincode": "560001", "country": "IN" },
  "items": [
    { "id": "6750c1f2a7c4e2b1d0a9f400", "reference": null, "sku": "SM-TEE-CL-BLK-L", "product_id": "6a69a2e928d51c137c8e98bd",
      "name": "Classic Tee", "quantity": 2, "size": "L", "color": "Black", "unit_price": 450,
      "decoration_price": 0, "decoration": [],
      "image_url": "https://…/tee.png", "artwork_url": null, "print_areas": [],
      "requested": { "sku": "TEE-CLASSIC", "product_id": null, "variant_id": null, "size": "L", "color": "Black" } },
    { "id": "6750c1f2a7c4e2b1d0a9f401", "reference": null, "sku": "SM-MUG-001", "product_id": "6a69a2d628d51c137c8e97ba",
      "name": "Ceramic Mug", "quantity": 1, "size": null, "color": null, "unit_price": 199,
      "decoration_price": 0, "decoration": [],
      "image_url": "https://…/mug.png", "artwork_url": "https://cdn.example.com/logo.png", "print_areas": [],
      "requested": { "sku": "SM-MUG-001", "product_id": null, "variant_id": null, "size": null, "color": null } }
  ],
  "cancelled_items": [],
  "amounts": { "currency": "INR", "subtotal": 1099, "decoration": 0, "shipping": 0, "tax": 0, "tax_inclusive": true,
    "tax_included": 112, "taxable_amount": 987, "total": 1099 },
  "estimated_ship_date": "2026-12-01T09:30:00.000Z",
  "shipping_method": "standard",
  "shipping_charge": null,
  "estimated_delivery_date": null,
  "tracking": null,
  "shipments": [],
  "replacement_of": null,
  "notes": "Gift wrap",
  "metadata": { "cart_id": "c_981" },
  "created_at": "2026-11-24T09:30:00.000Z",
  "updated_at": "2026-11-24T09:30:00.000Z"
}`}</Code>
      <p>
        <code>items[].sku</code> is the ShelfMerch SKU that will be produced (your own SKU is resolved to it);{" "}
        <code>items[].requested</code> is what you sent, so any difference is visible. Each line has an <code>id</code>{" "}
        (use it to cancel that line) and echoes your <code>reference</code>.
      </p>
      <p>
        Prices include GST: <code>amounts.tax_included</code> is the GST inside the total and{" "}
        <code>taxable_amount</code> the total without it (apparel 5%, everything else 18%, as on our invoice).{" "}
        <code>amounts.tax</code> (added on top) is always <code>0</code> and shipping is currently included (<code>0</code>),
        so <code>total</code> = <code>subtotal</code>. <code>estimated_ship_date</code> is when we expect to dispatch while
        the order is open; <code>estimated_delivery_date</code> is the courier ETA once known.
      </p>
      <p>
        Products that track physical stock are checked when you order: if there isn't enough, the line fails with{" "}
        <code>out_of_stock</code> and nothing is taken. Cancelling gives the stock back.
      </p>

      <DocsHeading id="bulk-orders">Bulk orders</DocsHeading>
      <Endpoint method="POST" path="/orders/bulk" />
      <p>
        Up to 50 orders in <code>{`{"orders": [...]}`}</code>, each in the create-order format. Each order is created or
        rejected on its own: the response has a <code>summary</code> and one row per order with <code>result</code>{" "}
        <code>created</code> (with the <code>order</code>), <code>failed</code> (with the <code>error</code>) or{" "}
        <code>exists</code> (its <code>external_id</code> was already used — with the existing <code>order_id</code>), so
        re-sending a batch after a timeout is safe.
      </p>

      <DocsHeading id="print-placement">Print placement</DocsHeading>
      <p>
        <code>artwork_url</code> alone tells us <i>what</i> to print. To control <b>how big and where</b>, send{" "}
        <code>print_areas</code> on the line instead — one entry per print area, in inches measured from that area's
        top-left corner. Each product's print areas (key and size) are listed in <code>print_areas</code> on{" "}
        <code>GET /catalog/products</code>.
      </p>
      <Code lang="json">{`"items": [{
  "sku": "ACCA-1022", "color": "White", "quantity": 1,
  "print_areas": [
    { "area": "front", "artwork_url": "https://cdn.example.com/logo.png",
      "width_in": 8.4, "left_in": 1.15, "top_in": 0 }
  ]
}]`}</Code>
      <ul>
        <li><code>width_in</code> is required. <code>height_in</code> is optional for images — we derive it from the file's shape; if you send it, it must match that shape within 3%. PDF artwork needs both.</li>
        <li><code>left_in</code> / <code>top_in</code> default to centred.</li>
        <li>
          If the artwork is larger than the print area, ShelfMerch scales it down proportionally and centres it.
          The quote and order return the final size and position, plus <code>requested_width_in</code> and{" "}
          <code>requested_height_in</code> when scaled. Use the final placement returned by{" "}
          <code>POST /orders/quote</code> to render the customer preview and any mockup you send with the order.
        </li>
        <li>
          An unrotated Back print that fits at its submitted size is centred vertically if its top offset makes it
          extend below the area. Quotes and orders return the applied <code>top_in</code> and the original{" "}
          <code>requested_top_in</code> when adjusted. Use the quote’s placement to render the customer preview.
        </li>
        <li><code>method</code> (optional): how this area is decorated, e.g. <code>dtf</code> or <code>embroidery</code>. It sets the <a href="#decoration-pricing">decoration price</a>.</li>
        <li><code>rotation_deg</code> (optional, −180 to 180) rotates the artwork clockwise about its centre. ShelfMerch fits the rotated outline.</li>
        <li>Instead of <code>artwork_url</code> you can send <code>file_id</code> — a file registered once with <a href="#files"><code>POST /files</code></a>. Send exactly one of the two.</li>
        <li>The artwork must fit inside the area. Resolution is pixels ÷ printed inches: <b>300 DPI is ideal</b>. Under <b>150 DPI</b> the order is still accepted, but the line is flagged <code>low_resolution: true</code> (it will print soft or blurry) and our team may contact you. Under <b>30 DPI</b> it is rejected as unprintable.</li>
        <li>Crop transparent margins from the file so its shape is the printed shape.</li>
        <li><code>artwork_url</code> must be a direct https link to a PNG, JPEG, WebP or PDF — no redirects, no SVG. We read the file's header when the order is placed.</li>
      </ul>
      <p>The order echoes what will be printed in <code>items[].print_areas</code>, including <code>effective_dpi</code> and <code>low_resolution</code>. Problems are returned per entry:</p>
      <Table
        head={["Code", "Meaning"]}
        rows={[
          [<code>print_area_not_found</code>, "The product has no print area with that key — the message lists the available ones"],
          [<code>artwork_out_of_bounds</code>, "Size + position don't fit inside the area"],
          [<code>artwork_aspect_mismatch</code>, "height_in doesn't match the file's shape — crop the file or omit height_in"],
          [<code>artwork_low_resolution</code>, "Under 30 DPI at that size — unprintable; send a larger file or print smaller"],
          [<code>artwork_unsupported_format</code>, "Not a PNG, JPEG, WebP or PDF"],
          [<code>artwork_redirect</code>, <>The URL redirects — send the final file URL</>],
          [<code>artwork_unreachable</code>, "We couldn't download the file"],
          [<code>file_not_found</code>, "No file with that file_id for your account"],
          [<code>height_required</code>, "PDF artwork has no pixel size — send height_in as well as width_in"],
          [<code>decoration_method_unavailable</code>, "That decoration method isn't offered for this product/area — the message lists the ones that are"],
          [<code>shipping_method_unavailable</code>, "Express shipping isn't offered right now — use standard"],
          [<code>duplicate_print_area</code>, "The same print area is listed twice on one line"],
          [<code>print_areas_unavailable</code>, "The product has no print areas — send artwork_url on the line instead"],
        ]}
      />

      <DocsHeading id="artwork-preview">Artwork preview</DocsHeading>
      <Endpoint method="POST" path="/artwork/preview" />
      <p>
        After uploading to <code>POST /files</code>, check the file against the selected SKU, print area, and requested
        size. Call again when the customer changes the print area, size, or rotation. Use the same item fields as an order.
        The preview needs no shipping address and creates no order.
      </p>
      <Code lang="json">{`{
  "items": [{
    "sku": "YOUR-POLO-SKU",
    "quantity": 1,
    "print_areas": [{
      "area": "back",
      "file_id": "6650f11e0000000000001234",
      "width_in": 7
    }]
  }]
}`}</Code>
      <p>
        Show the uploaded image dimensions, the selected print area’s dimensions, and the final print dimensions.
        Display each <code>warnings[].message</code> beside the preview before the customer accepts it. On a{" "}
        <code>422</code>, show the affected field and message so the customer can fix the design or select another file.
      </p>
      <Table
        head={["Response fields", "Use in the editor"]}
        rows={[
          [<code>artwork_width_px / artwork_height_px</code>, "Uploaded image dimensions in pixels. PDFs return null."],
          [<code>print_area.width_in / print_area.height_in</code>, "Available print area in inches for the resolved ShelfMerch product."],
          [<code>width_in / height_in</code>, "Final print size. When scaled, requested_width_in and requested_height_in show the previous size."],
          [<code>left_in / top_in / rotation_deg</code>, "Final position and rotation for the preview."],
          [<code>effective_dpi / warnings</code>, "Resolution at print size and notices for scaling, centring, or low resolution."],
        ]}
      />

      <DocsHeading id="decoration-pricing">Decoration pricing</DocsHeading>
      <p>
        Printing or embroidering your artwork is charged per unit on top of the product price, by <b>method × printed
        size</b> for each decorated print area. Charges for several areas add up. Prices include GST, like product prices.
      </p>
      <Table
        head={["You send", "Priced at"]}
        rows={[
          [<code>print_areas</code>, "Each area at the exact size you send (width_in × height_in)"],
          [<><code>artwork_url</code> only (or artwork saved on your SKU mapping)</>, "The product's primary print area at its full size — we don't know the printed size, so we price the largest it can print. Send print_areas to pay for the size you actually print."],
          ["A branded listing from your dashboard", "Its saved design"],
          ["A SKU mapping with a fixed price", "Nothing extra — the fixed price is all-in"],
          ["No artwork", "Nothing — the product is produced blank"],
        ]}
      />
      <p>
        Choose the method with <code>items[].method</code> or <code>print_areas[].method</code>; otherwise the method
        suggested for that print area is used. A method that isn't offered returns{" "}
        <code>422 decoration_method_unavailable</code> with the methods you can use. Each line shows{" "}
        <code>decoration_price</code> (per unit, already inside <code>unit_price</code>) and <code>decoration[]</code> —
        area, method, size, price and <code>sized_by</code> (<code>placement</code>, <code>full_area</code> or{" "}
        <code>design</code>). <code>amounts.decoration</code> is the order's total decoration. Use{" "}
        <a href="#quote"><code>POST /orders/quote</code></a> to see it before ordering.
      </p>
      <Code lang="json">{`"decoration_price": 96,
"decoration": [{ "area": "front", "method": "dtf", "width_in": 8, "height_in": 6, "price": 96, "sized_by": "placement" }]`}</Code>

      <DocsHeading id="price-a-design">Price a design before you publish</DocsHeading>
      <p>
        When your merchants design a product in your own editor, they need to know what it will cost before they set a
        selling price. <code>POST /pricing/quote</code> returns ShelfMerch's per-unit charge for a catalog product with a
        design: the product (or variant) price plus decoration for every print area. You only send the printed size
        and method per area, with no artwork file and no order. An order with the same <code>print_areas</code> is
        charged the same.
      </p>
      <Endpoint method="POST" path="/pricing/quote" />
      <Code lang="json">{`{
  "product_id": "665f1c…",
  "quantity": 50,
  "print_areas": [
    { "area": "front", "method": "dtf",        "width_in": 4,  "height_in": 4 },
    { "area": "back",  "method": "embroidery", "width_in": 10, "height_in": 12 }
  ]
}`}</Code>
      <Code lang="json">{`{
  "object": "price_quote",
  "base_price": 400,
  "decoration_price": 760,
  "unit_price": 1160,
  "line_total": 58000,
  "decoration": [
    { "area": "front", "method": "dtf", "width_in": 4, "height_in": 4, "sq_in": 16, "size_tier": null, "price": 40, "available_methods": ["dtf", "embroidery"] },
    { "area": "back", "method": "embroidery", "width_in": 10, "height_in": 12, "sq_in": 120, "size_tier": null, "price": 720, "available_methods": ["dtf", "embroidery"] }
  ],
  "variants": [
    { "id": "…", "size": "L",   "base_price": 400, "decoration_price": 760, "unit_price": 1160 },
    { "id": "…", "size": "XXL", "base_price": 450, "decoration_price": 760, "unit_price": 1210 }
  ],
  "decoration_enabled": true,
  "rate_card_updated_at": "2026-12-01T10:00:00.000Z",
  "print_areas": [ { "key": "front", "label": "Front", "width_in": 10, "height_in": 12, "available_methods": ["dtf", "embroidery"] }, … ]
}`}</Code>
      <p>
        How the example is worked out, with DTF at ₹2 per sq in (minimum ₹40) and embroidery at ₹6 per sq in:
      </p>
      <Table
        head={["Print area", "Size", "Charge"]}
        rows={[
          ["Front, DTF", "4 × 4 in = 16 sq in", "16 × ₹2 = ₹32, below the minimum → ₹40"],
          ["Back, embroidery", "10 × 12 in = 120 sq in", "120 × ₹6 = ₹720"],
          ["Decoration per unit", "", "₹40 + ₹720 = ₹760"],
          ["Your cost per unit (L)", "", "₹400 + ₹760 = ₹1,160"],
        ]}
      />
      <ul>
        <li>Omit <code>variant_id</code> to price every variant at once (sizes can have their own price); send it to price one.</li>
        <li>Decoration is per unit. There are no quantity breaks; <code>quantity</code> only sets <code>line_total</code>. Shipping is not included; see <a href="#shipping-charges">shipping charges</a>.</li>
        <li>Oversized prints are scaled proportionally before pricing. Errors include <code>print_area_not_found</code> and{" "}
          <code>decoration_method_unavailable</code> (the message lists the methods you can use).</li>
        <li><code>available_methods</code> lists what a merchant can choose for each area, with the default first.</li>
      </ul>

      <h3>When to call it</h3>
      <Table
        head={["Moment", "What to do"]}
        rows={[
          ["While the merchant edits", "Quote as they resize the artwork or change the method, waiting about 500 ms after the last change. Show the cost next to their price."],
          ["When they publish", "Quote once, store unit_price and rate_card_updated_at with the product, and warn if their selling price is below the cost."],
          ["Later", <>Check <code>GET /decoration-pricing</code> (or our changelog) from time to time. When <code>updated_at</code> is newer than the stored <code>rate_card_updated_at</code>, quote your products again and tell merchants whose margin shrank.</>],
        ]}
      />

      <h3>The rate card</h3>
      <Endpoint method="GET" path="/decoration-pricing" />
      <p>
        The live rates behind every charge. Use it to show a rate table, or to estimate instantly in your editor
        without a call per change. Confirm with <code>POST /pricing/quote</code> before you save a price.
      </p>
      <Code lang="json">{`{
  "object": "decoration_rate_card",
  "enabled": true,
  "pricing_basis": "per_sq_in",
  "default_method": "dtf",
  "size_tiers": [ { "label": "Small", "max_sq_in": 16 }, { "label": "Medium", "max_sq_in": 64 }, { "label": "Large", "max_sq_in": 144 }, { "label": "Oversized", "max_sq_in": null } ],
  "methods": [
    { "method": "dtf", "label": "DTF print", "enabled": true, "rate_per_sq_in": 2, "min_price": 40, "tier_prices": [60, 110, 170, 240] },
    …
  ],
  "currency": "INR", "tax_inclusive": true,
  "updated_at": "2026-12-01T10:00:00.000Z"
}`}</Code>
      <p>Each decorated print area is charged once per unit, and the charges add up:</p>
      <ul>
        <li><code>per_sq_in</code>: <code>max(min_price, rate_per_sq_in × width_in × height_in)</code>.</li>
        <li><code>tiers</code>: <code>tier_prices[i]</code> for the first size tier whose <code>max_sq_in</code> is at least the artwork's square inches. The last tier (<code>max_sq_in: null</code>) takes anything larger.</li>
        <li>Square inches are rounded to one decimal; each charge is rounded to whole rupees and includes GST.</li>
        <li>A method with <code>enabled: false</code> can't be chosen. While the card's <code>enabled</code> is false, nothing is charged for decoration.</li>
      </ul>

      <DocsHeading id="files">Files</DocsHeading>
      <Endpoint method="POST" path="/files" />
      <p>
        Register a print file once and reuse it in any number of orders. Either upload it (multipart, field{" "}
        <code>file</code>, PNG/JPEG/WebP/PDF up to 25 MB) or register a direct https URL with{" "}
        <code>{`{"url": "https://…"}`}</code>. We read its format and pixel size now, so placing an order with{" "}
        <code>file_id</code> never downloads your artwork again — a slow or offline CDN can't delay or fail the order.
        Needs <code>orders:write</code>.
      </p>
      <Code lang="bash">{`curl -X POST https://<api>/api/public/v1/files \\
  -H "Authorization: Bearer $KEY" \\
  -F file=@logo.png`}</Code>
      <Code lang="json">{`{ "object": "file", "id": "6650…", "url": "https://…/logo.png", "filename": "logo.png",
  "format": "png", "width_px": 2400, "height_px": 1800, "size_bytes": 182311,
  "source": "upload", "created_at": "2026-11-28T10:00:00.000Z" }`}</Code>
      <Endpoint method="GET" path="/files/{id}" />

      <DocsHeading id="mockup-template">Mockup template</DocsHeading>
      <p>
        To show customers a preview, each catalog product has <code>mockup.views[]</code>: a blank product image
        per view plus where each print area sits on it, in inches within the view's physical frame
        (<code>frame_in</code>). The image shows that frame scaled to fit and centred, so for an image{" "}
        <code>W×H</code> px: <code>ppi = min(W / frame.width, H / frame.height)</code>, offset{" "}
        <code>((W − frame.width·ppi) / 2, (H − frame.height·ppi) / 2)</code>. Draw your artwork at{" "}
        <code>offset + (x_in + left_in)·ppi</code>, sized <code>width_in·ppi</code>. Previews are for display only —
        production always uses the placement you send in <code>print_areas</code>.
      </p>

      <DocsHeading id="read-orders">Read orders</DocsHeading>
      <Endpoint method="GET" path="/orders/{id}" />
      <p><code>{"{id}"}</code> is the order <code>id</code> or <code>number</code>.</p>
      <Endpoint method="GET" path="/orders?status=shipped&limit=20" />
      <p>
        Newest first. Filters: <code>status</code>, <code>external_id</code>, <code>number</code>,{" "}
        <code>customer_email</code>, <code>sku</code>, <code>created_from</code> / <code>created_to</code>,{" "}
        <code>updated_since</code>. Page with{" "}
        <code>cursor</code> (see <a href="#pagination">Pagination</a>).
      </p>

      <DocsHeading id="update-cancel">Update & cancel</DocsHeading>
      <p>While an order is <code>received</code> (before production starts) you can change it or cancel it. After that, both return <code>409</code> — contact support.</p>
      <Endpoint method="PATCH" path="/orders/{id}" />
      <Code lang="json">{`{ "shipping_address": { "line1": "99 Residency Road" }, "notes": "Call before delivery" }`}</Code>
      <p>
        Sending <code>items</code> replaces all lines and is checked like a new order (line ids change — match on your{" "}
        <code>reference</code>).
      </p>
      <Endpoint method="POST" path="/orders/{id}/cancel" />
      <Code lang="json">{`{ "reason": "Customer cancelled" }`}</Code>
      <Endpoint method="POST" path="/orders/{id}/items/{item_id}/cancel" />
      <p>
        Cancels one line: it moves to <code>cancelled_items</code>, amounts are recalculated, stock is given back and{" "}
        <code>order.updated</code> is sent. Cancelling the last line cancels the order.
      </p>

      <DocsHeading id="issues">Report a problem</DocsHeading>
      <Endpoint method="POST" path="/orders/{id}/issues" />
      <Code lang="json">{`{ "type": "damaged", "description": "Mug arrived cracked", "photo_urls": ["https://…/photo1.jpg"] }`}</Code>
      <p>
        <code>type</code> is <code>damaged</code>, <code>wrong_item</code>, <code>print_quality</code>,{" "}
        <code>missing_item</code>, <code>not_delivered</code> or <code>other</code>. It opens a ticket with our support
        team. If we send a replacement, it appears as a new order with <code>replacement_of</code> set to the original
        order and <code>external_id</code> suffixed <code>-R1</code>, and you receive its webhooks as usual.
      </p>

      <DocsHeading id="statuses">Order statuses</DocsHeading>
      <Table
        head={["status", "Meaning", "Webhook"]}
        rows={[
          [<code>received</code>, "Accepted; can still be changed or cancelled", <code>order.received</code>],
          [<code>in_production</code>, "Being printed, checked and packed", <code>order.in_production</code>],
          [<code>shipped</code>, "With the courier; tracking is set", <code>order.shipped</code>],
          [<code>delivered</code>, "Delivered", <code>order.delivered</code>],
          [<code>on_hold</code>, "Paused for an issue — ShelfMerch will contact you", <code>order.on_hold</code>],
          [<code>cancelled</code>, "Cancelled", <code>order.cancelled</code>],
        ]}
      />
      <p>New statuses may be added in v1; treat unknown values as "in progress".</p>

      <DocsHeading id="shipping">Shipping &amp; tracking</DocsHeading>
      <p>
        Choose <code>shipping_method</code> <code>standard</code> (surface, default) or <code>express</code> (air) on the
        order.
      </p>
      <h3 id="shipping-charges">Shipping charges</h3>
      <p>
        To show your customer the shipping cost at checkout, send the cart to <code>POST /orders/quote</code> (same body as{" "}
        <code>POST /orders</code>; nothing is created). <code>amounts.shipping</code> is the charge, already included in{" "}
        <code>amounts.total</code>. Placing the same order charges the same amount, and the order shows it too.
      </p>
      <ul>
        <li><b>Price source:</b> usually the courier's (Delhivery's) live rate for this parcel, from our dispatch pincode to the
          delivery pincode, plus ShelfMerch's handling. If the courier rate can't be fetched, our zone and weight table is used.{" "}
          <code>shipping_charge.source</code> is <code>delhivery</code> or <code>rate_card</code>. A quote's price is held for 30
          minutes, so an order placed soon after a quote is charged the same.</li>
        <li><b>Zone</b> comes from the delivery pincode: <code>local</code> (same city as our dispatch centre),{" "}
          <code>regional</code> (same state), <code>metro</code>, <code>rest_of_india</code>, or <code>special</code>{" "}
          (North-East, J&amp;K, Ladakh, islands).</li>
        <li><b>Weight</b> = each product's shipping weight × quantity + packaging, rounded up to the next weight slab.</li>
        <li><b>Method:</b> <code>express</code> costs more than <code>standard</code>. If express is not offered, the order fails with{" "}
          <code>shipping_method_unavailable</code> on <code>shipping_method</code>.</li>
        <li>Orders above a set value may ship <b>free</b> (standard only); <code>shipping_charge.free</code> is then <code>true</code>.</li>
        <li>Shipping prices include 18% GST, which is part of <code>tax_included</code>.</li>
        <li>The charge is recalculated if you change the items or the address. Orders placed before shipping was charged keep ₹0 shipping.</li>
        <li><code>shipping_charge</code> is <code>null</code> while ShelfMerch is not charging for shipping.</li>
      </ul>
      <Code lang="json">{`"amounts": { "subtotal": 398, "shipping": 70, "total": 468, ... },
"shipping_charge": { "amount": 70, "zone": "local", "weight_grams": 900, "chargeable_weight_grams": 1000, "free": false, "source": "delhivery" }`}</Code>
      <p>Before ordering you can also check a pincode:</p>
      <Endpoint method="POST" path="/shipping/validate-address" />
      <Code lang="json">{`{ "pincode": "560001", "city": "Bengaluru" }
→ { "object": "address_validation", "pincode": "560001", "checked": true, "serviceable": true,
    "city": "Bengaluru", "state": "KA", "district": "Bangalore", "matches": true }`}</Code>
      <p>
        Orders to a pincode we can't deliver to fail with <code>pincode_not_serviceable</code>.{" "}
        <code>checked: false</code> means the check couldn't be made right now; orders are not blocked then.
      </p>
      <p>
        Once shipped, <code>tracking</code> carries the courier, AWB, link, the shipment <code>status</code>{" "}
        (<code>in_transit</code>, <code>out_for_delivery</code>, <code>delivered</code>, or an exception:{" "}
        <code>delayed</code>, <code>rto</code>, <code>lost</code>, <code>damaged</code>), the courier's{" "}
        <code>estimated_delivery</code> and the scan history in <code>events</code> (newest first).{" "}
        <code>shipments[]</code> has the same per parcel. Courier scans are picked up automatically every few minutes —
        that is what moves an order to <code>shipped</code> and <code>delivered</code>.
      </p>

      <DocsHeading id="webhooks">Webhooks</DocsHeading>
      <p>
        Add an endpoint in <b>Settings → Developers → Webhooks</b>. We <code>POST</code> an event when an order's status
        changes (and <code>order.updated</code> when you PATCH it or cancel a line). These are only sent to endpoints that
        select them explicitly — an endpoint with no events selected receives the order status events only:
      </p>
      <ul>
        <li><code>order.tracking_updated</code> — every new courier scan (see <a href="#shipping">Shipping &amp; tracking</a>).</li>
        <li><code>order.delivery_failed</code> — the parcel hit an exception: delayed, returned to origin (RTO), lost or damaged.</li>
        <li><code>catalog.product.*</code> — see <a href="#catalog">Catalog import &amp; sync</a>.</li>
      </ul>
      <p>
      </p>
      <Code lang="http">{`POST /webhooks/shelfmerch HTTP/1.1
Content-Type: application/json
ShelfMerch-Event-Id: evt_3f9a…
ShelfMerch-Event-Type: order.shipped
ShelfMerch-Delivery-Attempt: 1
ShelfMerch-Signature: t=1764063000,v1=5b2c…

{
  "id": "evt_3f9a…",
  "object": "event",
  "type": "order.shipped",
  "livemode": true,
  "created_at": "2026-11-26T10:30:00.000Z",
  "data": { "object": { "object": "order", "id": "6750…", "status": "shipped",
    "tracking": { "courier": "Delhivery", "awb": "1234567890", "url": "https://…" }, "…": "…" } }
}`}</Code>
      <ul>
        <li>Respond with any <b>2xx within 10 seconds</b>; do slow work after responding.</li>
        <li>Failures are retried after 1m, 5m, 30m, 2h, 5h, then every 10h — about 3 days. An endpoint failing for 3 days is disabled and your admins are emailed.</li>
        <li>Delivery is <b>at least once</b> and <b>not ordered</b>: dedupe by <code>ShelfMerch-Event-Id</code>, and use <code>data.object.status</code> / <code>updated_at</code> as the truth.</li>
        <li>Use <b>Send test</b> and the <b>Deliveries</b> log (with Resend) in Settings to debug.</li>
      </ul>

      <DocsHeading id="verify">Verify signatures</DocsHeading>
      <p>
        Compute <code>HMAC-SHA256(secret, "&lt;t&gt;.&lt;raw body&gt;")</code> with your endpoint's signing secret
        (<code>whsec_…</code>) and compare it to <code>v1</code>. Use the <b>raw</b> request body, not re-serialized JSON,
        and reject timestamps older than 5 minutes.
      </p>
      <Code lang="javascript">{`// Node.js (Express)
import crypto from "node:crypto";

app.post("/webhooks/shelfmerch", express.raw({ type: "application/json" }), (req, res) => {
  const { t, v1 } = Object.fromEntries(req.get("ShelfMerch-Signature").split(",").map((p) => p.split("=")));
  const expected = crypto.createHmac("sha256", process.env.SHELFMERCH_WEBHOOK_SECRET)
    .update(\`\${t}.\${req.body}\`).digest("hex");
  const valid = v1 && expected.length === v1.length &&
    crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(v1)) &&
    Math.abs(Date.now() / 1000 - Number(t)) < 300;
  if (!valid) return res.sendStatus(400);

  const event = JSON.parse(req.body);
  // dedupe on event.id, then handle event.type …
  res.sendStatus(200);
});`}</Code>
      <Code lang="python">{`# Python (Flask)
import hmac, hashlib, time, os
from flask import request, abort

@app.post("/webhooks/shelfmerch")
def shelfmerch_webhook():
    parts = dict(p.split("=", 1) for p in request.headers["ShelfMerch-Signature"].split(","))
    body = request.get_data()  # raw bytes
    expected = hmac.new(os.environ["SHELFMERCH_WEBHOOK_SECRET"].encode(),
                        f"{parts['t']}.".encode() + body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, parts.get("v1", "")) or abs(time.time() - int(parts["t"])) > 300:
        abort(400)
    event = request.get_json()
    return "", 200`}</Code>

      <DocsHeading id="events">Events (catch up)</DocsHeading>
      <Endpoint method="GET" path="/events?type=order.shipped&created_from=2026-11-01T00:00:00Z" />
      <Endpoint method="GET" path="/events/{id}" />
      <p>
        Every event sent to your webhook endpoints is kept for 30 days. If your endpoint was down, page through{" "}
        <code>GET /events</code> (newest first, <code>cursor</code> + <code>limit</code>) and process what you missed.
        Event ids are the same as the webhooks', so dedupe on <code>id</code> and processing both is safe. Order events
        need <code>orders:read</code>, catalog events <code>catalog:read</code>; a key sees only its own mode (test or live).
        Events are recorded only when at least one endpoint was subscribed.
      </p>

      <DocsHeading id="simulate">Sandbox simulate</DocsHeading>
      <Endpoint method="POST" path="/orders/{id}/simulate" />
      <p>
        Test keys only. Moves a test order to <code>in_production</code>, <code>shipped</code> (with a test AWB) or
        <code>delivered</code>, firing the same webhooks a real order would.
      </p>
      <Code lang="json">{`{ "status": "shipped" }`}</Code>

      <DocsHeading id="data-erasure">Data erasure</DocsHeading>
      <Endpoint method="POST" path="/customers/redact" />
      <Code lang="json">{`{ "email": "asha@example.com" }`}</Code>
      <p>
        When one of your customers asks to be forgotten, send their email. We remove their name, email, phone and street
        address from your delivered and cancelled orders and from the stored events about them; city, state and pincode
        stay for tax records. Orders still in progress are counted in <code>open_orders</code> and left intact so they can
        be delivered — send the request again once they close. Needs <code>orders:write</code>.
      </p>
      <Code lang="json">{`{ "object": "customer_redaction", "redacted_orders": 3, "open_orders": 1, "redacted_at": "2026-11-28T10:00:00.000Z" }`}</Code>

      <DocsHeading id="status">Status</DocsHeading>
      <Endpoint method="GET" path="/status" />
      <p>
        No key needed. <code>status</code> is <code>operational</code> or <code>degraded</code>; when{" "}
        <code>components.webhooks</code> is <code>degraded</code>, webhook deliveries are delayed — use{" "}
        <a href="#events"><code>GET /events</code></a> to catch up.
      </p>

      <DocsHeading id="debugging">Request logs</DocsHeading>
      <p>
        <b>Settings → Developers → Request logs</b> lists every call from the last 30 days with its status, error code,
        time taken and <code>request_id</code>. Request bodies are never stored. Quote the <code>request_id</code> (also in
        every error response) when you contact support.
      </p>

      <DocsHeading id="sdks">Playground, Postman &amp; SDKs</DocsHeading>
      <ul>
        <li><b>API playground:</b> in your dashboard, go to Settings → Developers → <b>Open API playground</b>. Pick a key and an
          endpoint, and send real requests from the browser. Your key secret never reaches the browser: ShelfMerch signs each
          call on its servers. Calls go through the same authentication, scopes, validation, idempotency and rate limits as
          your integration, and appear in Request logs marked <i>playground</i>. Test keys can call every endpoint. Live keys
          can only send <code>GET</code> requests there. Each request comes with cURL, Node.js and Python code to copy. Only
          workspace admins can use it, and the key's IP allowlist does not apply to playground calls.</li>
        <li><b>Postman / Insomnia:</b> Import → Link → <code>{BASE}/openapi.json</code>. Set a collection variable for your key
          and use Bearer auth.</li>
        <li><b>Typed clients:</b> generate one from the same file, e.g.{" "}
          <code>npx @openapitools/openapi-generator-cli generate -i {BASE}/openapi.json -g typescript-fetch -o shelfmerch-client</code>{" "}
          (Python: <code>-g python</code>).</li>
      </ul>

      <DocsHeading id="versioning">Versioning</DocsHeading>
      <p>
        This is v1 (<code>/api/public/v1</code>, header <code>ShelfMerch-Api-Version: 1</code>). Within v1 we only make
        additive changes — new fields, endpoints, event types or status values. Breaking changes ship as v2 with notice.
        Every response also carries <code>ShelfMerch-Version</code>, the dated version your key was created on
        (currently <code>2026-11-28</code>). See the <a href="/docs/api/changelog">changelog</a>.
      </p>
    </DocsShell>
  );
}
