import { DocsHeading, DocsShell } from "../DocsShell";
import { useDocsMeta } from "../useDocsMeta";
import "./api-docs.css";

const NAV = [
  { to: "#2026-12-11", label: "2026-12-11" },
  { to: "#2026-12-10", label: "2026-12-10" },
  { to: "#2026-12-07", label: "2026-12-07" },
  { to: "#2026-11-28", label: "2026-11-28" },
] as const;

/** Public changelog for the Orders API. Every v1 change is additive; newest first. */
export function ApiChangelogPage() {
  useDocsMeta({
    title: "ShelfMerch Orders API · Changelog",
    description: "What changed in the ShelfMerch Orders API, newest first.",
    canonicalPath: "/docs/api/changelog",
  });

  return (
    <DocsShell
      className="api-docs"
      activePath="/docs/api"
      nav={NAV}
      navTitle="Changelog"
      breadcrumbs={[{ label: "Home", to: "/" }, { label: "Orders API", to: "/docs/api" }, { label: "Changelog" }]}
    >
      <h1>Orders API changelog</h1>
      <p className="api-lead">
        Every change within v1 is additive: existing fields and endpoints keep working. Behaviour changes are marked
        below.
      </p>

      <DocsHeading id="2026-12-11">2026-12-11</DocsHeading>
      <ul>
        <li><b>Price a design before you publish:</b> <code>POST /pricing/quote</code> returns your cost per unit for a catalog
          product with a design (product or variant price + decoration per print area, by method × printed size), without
          an artwork file or an order. Same charge as an order with the same <code>print_areas</code>.</li>
        <li><b>Decoration rate card:</b> <code>GET /decoration-pricing</code> returns the live rates (per sq in or size
          tiers, per method) and <code>updated_at</code>, so you can estimate in your own editor and re-check margins when
          rates change. Both need the <code>catalog:read</code> scope. See{" "}
          <a href="/docs/api#price-a-design">Price a design</a>.</li>
      </ul>

      <DocsHeading id="2026-12-10">2026-12-10</DocsHeading>
      <ul>
        <li><b>API playground</b> in the dashboard (Settings → Developers): try every endpoint with your own keys, with no key
          secret in the browser. Test keys can call everything; live keys are read-only there. Each request comes with cURL,
          Node.js and Python code. Playground calls appear in Request logs marked <i>playground</i>. No API changes. See{" "}
          <a href="/docs/api#sdks">Playground, Postman &amp; SDKs</a>.</li>
        <li><b>Behaviour change — shipping charges</b> (from when ShelfMerch switches them on; we will tell you first):{" "}
          <code>amounts.shipping</code> is charged from the courier's live rate for the parcel (or a zone × weight table) and included in{" "}
          <code>total</code>. New: <code>shipping_charge</code> on orders and quotes (zone, weight, free, source), and the{" "}
          <code>shipping_method_unavailable</code> error. Use <code>POST /orders/quote</code> to show the shipping cost at
          checkout. See <a href="/docs/api#shipping-charges">Shipping charges</a>.</li>
      </ul>

      <DocsHeading id="2026-12-07">2026-12-07</DocsHeading>
      <ul>
        <li><b>Behaviour change — decoration pricing:</b> lines with artwork are charged for printing/embroidery by method × printed size,
          on top of the product price. <code>print_areas</code> are priced at their exact size; <code>artwork_url</code>{" "}
          alone at the full print area. New: <code>items[].method</code>, <code>print_areas[].method</code>,{" "}
          <code>items[].decoration_price</code>, <code>items[].decoration[]</code>, <code>amounts.decoration</code> and
          the <code>decoration_method_unavailable</code> error. Prices of lines with artwork go up by the decoration charge; check them with <code>POST /orders/quote</code>. See <a href="/docs/api#decoration-pricing">Decoration pricing</a>.</li>
      </ul>

      <DocsHeading id="2026-11-28">2026-11-28</DocsHeading>
      <h3>Contract</h3>
      <ul>
        <li>All lists page the same way: <code>cursor</code> + <code>limit</code>, returning <code>has_more</code> and <code>next_cursor</code>. <code>starting_after</code> and <code>page</code> still work but are deprecated.</li>
        <li><b>Behaviour change:</b> <code>GET /catalog/products</code> now returns <code>next_cursor: null</code> on the last page (<code>sync_checkpoint</code> is unchanged).</li>
        <li><code>/products?type=catalog</code> is deprecated in favour of <code>/catalog/products</code> (<code>Deprecation</code> and <code>Link</code> headers).</li>
        <li><code>X-RateLimit-Limit</code> and <code>X-RateLimit-Reset</code> headers on every response; <code>ShelfMerch-Version</code> shows your key's API version.</li>
      </ul>
      <h3>Orders</h3>
      <ul>
        <li>Line ids (<code>items[].id</code>), your own <code>reference</code>, and <code>requested</code> (what you sent).</li>
        <li><code>POST /orders/quote</code>, <code>POST /orders/bulk</code> (up to 50), editing items while <code>received</code>, cancelling single lines, and <code>POST /orders/{"{id}"}/issues</code>.</li>
        <li><code>amounts.tax_included</code> and <code>taxable_amount</code> (prices are GST-inclusive); <code>estimated_ship_date</code>; <code>replacement_of</code>; more list filters.</li>
        <li>Stock-tracked products are reserved when the order is placed (<code>out_of_stock</code> otherwise) and released on cancel.</li>
      </ul>
      <h3>Shipping</h3>
      <ul>
        <li>Courier tracking events, <code>shipments[]</code>, <code>estimated_delivery_date</code>, and opt-in <code>order.tracking_updated</code> / <code>order.delivery_failed</code> webhooks.</li>
        <li><code>POST /shipping/validate-address</code> and <code>shipping_method: standard | express</code>.</li>
      </ul>
      <h3>Artwork</h3>
      <ul>
        <li><code>POST /files</code>: register print files once, then use <code>print_areas[].file_id</code>.</li>
        <li><code>print_areas[].rotation_deg</code>.</li>
        <li>Catalog products include a <code>mockup</code> template for drawing your own previews.</li>
      </ul>
      <h3>Developer tools</h3>
      <ul>
        <li><code>GET /events</code> to catch up on webhooks; <code>GET /status</code>; <code>POST /customers/redact</code>.</li>
        <li>Request logs, key rolling with overlap, key expiry and IP allowlists in Settings → Developers.</li>
      </ul>
    </DocsShell>
  );
}
