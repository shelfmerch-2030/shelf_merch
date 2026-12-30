import { PUBLIC_ORDER_STATUSES } from '../orders/publicStatus.js';
import { WEBHOOK_EVENT_TYPES } from '../webhooks/webhooks.constants.js';
import { DECORATION_METHODS } from '../decorationPricing/decorationPricing.js';

/**
 * OpenAPI 3.1 description of the public API — the machine-readable contract.
 * Served at GET /api/public/v1/openapi.json (no auth). Keep in step with
 * publicApi.routes.js; tests assert every route here exists.
 */
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const errorResponses = (...codes) =>
  Object.fromEntries(codes.map((c) => [String(c), { $ref: `#/components/responses/E${c}` }]));
const param = (name) => ({ $ref: `#/components/parameters/${name}` });
/** Every list endpoint shares one envelope and one pagination style (cursor + limit). */
const listOf = (item, extra = {}) => ({
  type: 'object',
  required: ['object', 'data', 'has_more', 'next_cursor'],
  properties: {
    object: { const: 'list' },
    data: { type: 'array', items: item },
    has_more: { type: 'boolean' },
    next_cursor: { type: ['string', 'null'], description: 'Pass as `cursor` to get the next page; null on the last page.' },
    ...extra,
  },
});
const json = (schema, description) => ({ description, content: { 'application/json': { schema } } });
const paging = (max, dflt) => [
  { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: max, default: dflt } },
  param('Cursor'),
  param('StartingAfter'),
];

const Address = {
  type: 'object',
  required: ['name', 'phone', 'line1', 'city', 'state', 'pincode'],
  properties: {
    name: { type: 'string', maxLength: 120 },
    phone: { type: 'string', maxLength: 20, description: 'At least 10 digits; couriers call this number.' },
    line1: { type: 'string', maxLength: 200 },
    line2: { type: 'string', maxLength: 200 },
    city: { type: 'string', maxLength: 80 },
    state: { type: 'string', maxLength: 80 },
    pincode: { type: 'string', description: '6 digits for India.' },
    country: { type: 'string', default: 'IN', description: 'ISO-2 code; "India" is accepted.' },
  },
};

const Customer = {
  type: 'object',
  description: 'Optional. Name and phone default to the shipping address, email to empty. ShelfMerch never contacts your customer.',
  properties: { name: { type: 'string' }, email: { type: 'string', format: 'email' }, phone: { type: 'string' } },
};

export function buildOpenApi(serverUrl) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'ShelfMerch Orders API',
      version: '1.0.0',
      description:
        'Send orders to ShelfMerch for production and shipping, and track them. ' +
        'Authenticate with `Authorization: Bearer <API key>`. Test keys (`smk_test_…`) create sandbox orders that are never produced. ' +
        'Every authenticated response carries `ShelfMerch-Version`, the API version your key was created on.',
    },
    servers: [{ url: serverUrl }],
    security: [{ apiKey: [] }],
    tags: [
      { name: 'Orders' },
      { name: 'Products' },
      { name: 'SKU mappings', description: 'Map your own SKUs to ShelfMerch products, then send your SKUs in `items[].sku`. Mappings belong to the workspace and are shared by test and live keys.' },
      { name: 'Events', description: 'The events sent to your webhook endpoints in the last 30 days — catch up after downtime. Same ids as the webhooks, so dedupe on `id`.' },
      { name: 'Account', description: 'Service status and data protection.' },
      { name: 'Pricing', description: 'What ShelfMerch charges for a product decorated with your design — base price plus decoration (method × printed size per print area). Quote before you publish a product, so you know your cost and margin. Same rules as orders.' },
      { name: 'Catalog', description: 'Import the ShelfMerch catalog into your platform and keep it in sync. Order imported products by `variant_id` (or `product_id` + size/color) — no SKUs of your own needed.' },
    ],
    paths: {
      '/catalog/products': {
        get: {
          tags: ['Catalog'],
          summary: 'List catalog products',
          description:
            'Ordered by `updated_at`, then id, so paging is stable. For incremental sync pass `updated_since` (your last `sync_checkpoint`); ' +
            'the response then also includes products discontinued since then (`status: "discontinued"`). Requires `catalog:read`.',
          parameters: [
            ...paging(250, 100),
            { name: 'updated_since', in: 'query', schema: { type: 'string', format: 'date-time' } },
            { name: 'status', in: 'query', description: 'Default `active`; `all` when `updated_since` is set.', schema: { type: 'string', enum: ['active', 'discontinued', 'all'] } },
            { name: 'category', in: 'query', description: 'Category name, label or id.', schema: { type: 'string' } },
            { name: 'ids', in: 'query', description: 'Up to 100 comma-separated product ids.', schema: { type: 'string' } },
            { name: 'imported', in: 'query', description: '`true`: only products you imported.', schema: { type: 'string', enum: ['true', 'false'] } },
          ],
          responses: {
            200: json(listOf(ref('CatalogProduct'), { sync_checkpoint: { type: ['string', 'null'], format: 'date-time', description: 'Pass as `updated_since` on your next sync run (once `has_more` is false).' } }), 'Products'),
            ...errorResponses(400, 401, 403, 429),
          },
        },
      },
      '/catalog/products/{id}': {
        parameters: [{ name: 'id', in: 'path', required: true, description: 'Product id or product SKU.', schema: { type: 'string' } }],
        get: { tags: ['Catalog'], summary: 'Retrieve a catalog product', responses: { 200: { description: 'Product', content: { 'application/json': { schema: ref('CatalogProduct') } } }, ...errorResponses(401, 403, 404) } },
      },
      '/catalog/categories': {
        get: { tags: ['Catalog'], summary: 'List categories', responses: { 200: json(listOf(ref('Category')), 'Flat category tree (parent_id links)'), ...errorResponses(401, 403) } },
      },
      '/catalog/imports': {
        post: {
          tags: ['Catalog'],
          summary: 'Import products',
          description:
            'Record which products you carry: `{"all": true}` (optionally with `category`) or `{"product_ids": [...]}` (up to 1,000). ' +
            'Re-importing never duplicates: unchanged products are `skipped`, changed ones `updated`. Imported products get catalog webhooks. Requires `catalog:import`.',
          parameters: [{ $ref: '#/components/parameters/IdempotencyKeyOptional' }],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { all: { const: true }, product_ids: { type: 'array', maxItems: 1000, items: { type: 'string' } }, category: { type: 'string' } } } } } },
          responses: { 201: { description: 'Completed import with summary', content: { 'application/json': { schema: ref('CatalogImport') } } }, ...errorResponses(400, 401, 403, 429) },
        },
        get: {
          tags: ['Catalog'],
          summary: 'List recent imports',
          parameters: paging(100, 20),
          responses: { 200: json(listOf(ref('CatalogImport')), 'Imports, newest first'), ...errorResponses(400, 401, 403) },
        },
      },
      '/catalog/imports/{id}': {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        get: { tags: ['Catalog'], summary: 'Retrieve an import', responses: { 200: { description: 'Import', content: { 'application/json': { schema: ref('CatalogImport') } } }, ...errorResponses(401, 403, 404) } },
      },
      '/catalog/imports/{id}/items': {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        get: {
          tags: ['Catalog'],
          summary: 'Per-product results of an import',
          parameters: [
            { name: 'result', in: 'query', description: 'Comma list of imported, updated, skipped, failed.', schema: { type: 'string' } },
            ...paging(1000, 100),
          ],
          responses: { 200: json(listOf(ref('CatalogImportItem')), 'Per-product results'), ...errorResponses(400, 401, 403, 404) },
        },
      },
      '/catalog/imported': {
        get: {
          tags: ['Catalog'],
          summary: 'List products you imported',
          parameters: paging(1000, 100),
          responses: { 200: json(listOf(ref('ImportedProduct')), 'Products you imported'), ...errorResponses(400, 401, 403) },
        },
      },
      '/catalog/imported/{product_id}': {
        parameters: [{ name: 'product_id', in: 'path', required: true, schema: { type: 'string' } }],
        delete: { tags: ['Catalog'], summary: 'Stop syncing a product (no more catalog webhooks for it)', responses: { 200: json(ref('ImportedProductRemoved'), 'Removed'), ...errorResponses(401, 403, 404) } },
      },
      '/products': {
        get: {
          tags: ['Products'],
          summary: 'List products you can order',
          description:
            'What this key can order: your branded listings (artwork included) and your mapped SKUs. ' +
            'For the ShelfMerch catalog use `GET /catalog/products`; `type=catalog` here is deprecated (it returns `Deprecation` and `Link` headers).',
          parameters: [
            { name: 'type', in: 'query', description: '`catalog` is deprecated — use GET /catalog/products.', schema: { type: 'string', enum: ['listing', 'mapped', 'catalog'] } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
            param('Cursor'),
            { name: 'page', in: 'query', deprecated: true, description: 'Deprecated: use `cursor`. Only applies to `type=catalog`.', schema: { type: 'integer', minimum: 1 } },
          ],
          responses: {
            200: json(listOf(ref('Product'), { page: { type: 'integer', deprecated: true }, total: { type: 'integer', deprecated: true } }), 'Products'),
            ...errorResponses(401, 403, 429),
          },
        },
      },
      '/orders': {
        post: {
          tags: ['Orders'],
          summary: 'Create an order',
          parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: ref('CreateOrder'),
                example: {
                  external_id: 'WEB-10293',
                  customer: { name: 'Asha Rao', email: 'asha@example.com', phone: '9876543210' },
                  shipping_address: { name: 'Asha Rao', phone: '9876543210', line1: '12 MG Road', city: 'Bengaluru', state: 'KA', pincode: '560001' },
                  items: [
                    { variant_id: '6650c0ffee0000000000abcd', quantity: 2, reference: 'cart-line-1', print_areas: [{ area: 'front', file_id: '6650f11e0000000000001234', width_in: 8, top_in: 1 }] },
                    { sku: 'MY-MUG-WHITE', quantity: 1 },
                  ],
                  metadata: { cart_id: 'c_81f' },
                },
              },
            },
          },
          responses: {
            201: { description: 'Created', content: { 'application/json': { schema: ref('Order') } } },
            ...errorResponses(400, 401, 403, 409, 422, 429),
          },
        },
        get: {
          tags: ['Orders'],
          summary: 'List orders (newest first)',
          parameters: [
            { name: 'status', in: 'query', schema: { type: 'string', enum: PUBLIC_ORDER_STATUSES } },
            { name: 'external_id', in: 'query', schema: { type: 'string' } },
            { name: 'number', in: 'query', description: 'Order number, e.g. SM-2026-000123.', schema: { type: 'string' } },
            { name: 'customer_email', in: 'query', description: 'Exact match, case-insensitive.', schema: { type: 'string' } },
            { name: 'sku', in: 'query', description: 'Orders with a line for this SKU (yours or ours).', schema: { type: 'string' } },
            { name: 'created_from', in: 'query', schema: { type: 'string', format: 'date-time' } },
            { name: 'created_to', in: 'query', schema: { type: 'string', format: 'date-time' } },
            { name: 'updated_since', in: 'query', schema: { type: 'string', format: 'date-time' } },
            ...paging(100, 20),
          ],
          responses: {
            200: json(listOf(ref('Order')), 'A page of orders'),
            ...errorResponses(400, 401, 403, 429),
          },
        },
      },
      '/orders/{id}': {
        parameters: [{ $ref: '#/components/parameters/OrderId' }],
        get: {
          tags: ['Orders'],
          summary: 'Retrieve an order',
          responses: { 200: { description: 'Order', content: { 'application/json': { schema: ref('Order') } } }, ...errorResponses(401, 404, 429) },
        },
        patch: {
          tags: ['Orders'],
          summary: 'Update address, customer, notes, metadata or items (only while `received`)',
          description: '`items` replaces all lines and is validated like a new order (stock, variants, print_areas). Line ids change; use `reference` to match lines.',
          parameters: [{ $ref: '#/components/parameters/IdempotencyKeyOptional' }],
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { type: 'object', properties: { customer: Customer, shipping_address: { ...Address, required: [] }, notes: { type: ['string', 'null'] }, metadata: ref('Metadata'), items: { type: 'array', minItems: 1, maxItems: 100, items: ref('OrderLineInput') } } } } },
          },
          responses: { 200: { description: 'Updated order', content: { 'application/json': { schema: ref('Order') } } }, ...errorResponses(400, 401, 404, 409, 422) },
        },
      },
      '/files': {
        post: {
          tags: ['Orders'],
          summary: 'Register a print file',
          description: 'Upload a PNG, JPEG, WebP or PDF (multipart field `file`, max 25 MB), or register a remote one with `{"url": "https://…"}`. We record its format and pixel size once; reference it as `print_areas[].file_id` so placing an order never has to download your artwork.',
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': { schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } },
              'application/json': { schema: { type: 'object', required: ['url'], properties: { url: { type: 'string', format: 'uri' }, filename: { type: 'string' } } } },
            },
          },
          responses: { 201: json(ref('File'), 'Registered file'), ...errorResponses(400, 401, 403, 422, 429) },
        },
      },
      '/files/{id}': {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        get: { tags: ['Orders'], summary: 'Retrieve a file', responses: { 200: json(ref('File'), 'File'), ...errorResponses(401, 403, 404) } },
      },
      '/artwork/preview': {
        post: {
          tags: ['Orders'],
          summary: 'Check artwork and print size before checkout',
          description: 'Call after the customer uploads a file and selects a print area and size. Uses the same SKU resolution and placement rules as an order. Returns the print area dimensions, file pixel dimensions, effective placement and any fitting or resolution warnings. Requires orders:write. No shipping address is needed.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['items'],
                  additionalProperties: false,
                  properties: {
                    items: {
                      type: 'array',
                      minItems: 1,
                      maxItems: 100,
                      items: { allOf: [ref('OrderLineInput'), { required: ['print_areas'] }] },
                    },
                  },
                },
              },
            },
          },
          responses: { 200: json(ref('ArtworkPreview'), 'Artwork preview'), ...errorResponses(400, 401, 403, 422, 429) },
        },
      },
      '/pricing/quote': {
        post: {
          tags: ['Pricing'],
          summary: 'Price a design without ordering',
          description:
            'Your cost per unit for a catalog product decorated with a design: variant price + decoration for each print area (method × printed width × height, from the live rate card). ' +
            'Send the printed artwork size per area — no artwork file needed, so you can call it while a merchant edits a design (debounce it) and again when they publish. ' +
            'Oversized prints are scaled proportionally before pricing. Send the same dimensions and rotation to the order quote to confirm the price with the actual artwork. Unknown areas and unavailable decoration methods return validation errors. ' +
            'Store `rate_card_updated_at` with the product: when GET /decoration-pricing reports a newer `updated_at`, quote again to re-check your margin.',
          requestBody: { required: true, content: { 'application/json': { schema: ref('PriceQuoteRequest') } } },
          responses: { 200: json(ref('PriceQuote'), 'Quote'), ...errorResponses(400, 401, 403, 404, 422, 429) },
        },
      },
      '/decoration-pricing': {
        get: {
          tags: ['Pricing'],
          summary: 'The decoration rate card',
          description:
            'The live rates behind every decoration charge, for showing a rate table or estimating instantly in your own editor. ' +
            'Per location: `per_sq_in` → max(min_price, rate_per_sq_in × width_in × height_in); `tiers` → tier_prices[i] for the first tier with sq in ≤ max_sq_in (the last tier is open-ended). ' +
            'Locations add up; prices are GST-inclusive, rounded to whole rupees. While `enabled` is false nothing is charged. Use POST /pricing/quote for the exact price of a design.',
          responses: { 200: json(ref('DecorationRateCard'), 'Rate card'), ...errorResponses(401, 403, 429) },
        },
      },
      '/shipping/validate-address': {
        post: {
          tags: ['Orders'],
          summary: 'Check that we can deliver to a pincode',
          description: 'Courier serviceability for an Indian pincode, plus the pincode\'s city/state. `checked: false` means the check could not be made right now (orders are not blocked in that case). Orders to a pincode we cannot serve fail with `pincode_not_serviceable`.',
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['pincode'], properties: { pincode: { type: 'string' }, city: { type: 'string' }, state: { type: 'string' }, country: { type: 'string' } } } } } },
          responses: { 200: json(ref('AddressValidation'), 'Result'), ...errorResponses(400, 401, 403, 429) },
        },
      },
      '/orders/quote': {
        post: {
          tags: ['Orders'],
          summary: 'Quote an order without creating it',
          description: 'Runs every check `POST /orders` runs (products, variants, print_areas, address) and returns the priced lines, amounts and estimated ship date. Nothing is stored and no stock is taken. `external_id` is optional.',
          requestBody: { required: true, content: { 'application/json': { schema: ref('CreateOrder') } } },
          responses: { 200: json(ref('Quote'), 'Quote'), ...errorResponses(400, 401, 403, 422, 429) },
        },
      },
      '/orders/bulk': {
        post: {
          tags: ['Orders'],
          summary: 'Create up to 50 orders',
          description: 'Each order is created or rejected on its own; check `summary` and each row. Re-sending is safe: an order whose `external_id` already exists comes back as `exists`.',
          parameters: [param('IdempotencyKeyOptional')],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['orders'], properties: { orders: { type: 'array', minItems: 1, maxItems: 50, items: ref('CreateOrder') } } } } } },
          responses: { 200: json(ref('OrderBulkResult'), 'Per-order results'), ...errorResponses(400, 401, 403, 429) },
        },
      },
      '/orders/{id}/items/{item_id}/cancel': {
        parameters: [param('OrderId'), { name: 'item_id', in: 'path', required: true, description: 'The line `id` from `items[]`.', schema: { type: 'string' } }],
        post: {
          tags: ['Orders'],
          summary: 'Cancel one line (only while `received`)',
          description: 'Removes the line, recalculates amounts and gives back its stock; it is listed in `cancelled_items`. Cancelling the last line cancels the order. Sends `order.updated`.',
          parameters: [param('IdempotencyKeyOptional')],
          requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { reason: { type: 'string', maxLength: 500 } } } } } },
          responses: { 200: json(ref('Order'), 'Updated order'), ...errorResponses(400, 401, 404, 409) },
        },
      },
      '/orders/{id}/issues': {
        parameters: [param('OrderId')],
        post: {
          tags: ['Orders'],
          summary: 'Report a problem with an order',
          description: 'Opens a ticket with ShelfMerch support (damaged or wrong item, print quality, missing item, not delivered). If a replacement is sent it appears as a new order with `replacement_of` set and `external_id` suffixed `-R1`.',
          parameters: [param('IdempotencyKeyOptional')],
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { type: 'object', required: ['type', 'description'], properties: { type: { type: 'string', enum: ['damaged', 'wrong_item', 'print_quality', 'missing_item', 'not_delivered', 'other'] }, description: { type: 'string', maxLength: 2000 }, photo_urls: { type: 'array', maxItems: 5, items: { type: 'string', format: 'uri' } } } } } },
          },
          responses: { 201: json(ref('OrderIssue'), 'Issue reported'), ...errorResponses(400, 401, 404) },
        },
      },
      '/orders/{id}/cancel': {
        parameters: [{ $ref: '#/components/parameters/OrderId' }],
        post: {
          tags: ['Orders'],
          summary: 'Cancel an order (only while `received`)',
          parameters: [{ $ref: '#/components/parameters/IdempotencyKeyOptional' }],
          requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { reason: { type: 'string', maxLength: 500 } } } } } },
          responses: { 200: { description: 'Cancelled order', content: { 'application/json': { schema: ref('Order') } } }, ...errorResponses(401, 404, 409) },
        },
      },
      '/sku-mappings': {
        get: {
          tags: ['SKU mappings'],
          summary: 'List your SKU mappings',
          description: 'Sorted by `sku`. Requires `sku_mappings:read`.',
          parameters: paging(100, 50),
          responses: {
            200: json(listOf(ref('SkuMapping')), 'Mappings'),
            ...errorResponses(401, 403, 429),
          },
        },
      },
      '/sku-mappings/bulk': {
        post: {
          tags: ['SKU mappings'],
          summary: 'Create or replace up to 1,000 mappings',
          description:
            'Each row is validated and applied on its own — one bad row does not fail the batch. Check `summary.failed` and each row\'s `error`. ' +
            'Re-sending the same rows is safe (they come back `unchanged`). Body limit 1 MB. Requires `sku_mappings:write`.',
          parameters: [{ $ref: '#/components/parameters/IdempotencyKeyOptional' }],
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { type: 'object', required: ['mappings'], properties: { mappings: { type: 'array', minItems: 1, maxItems: 1000, items: { allOf: [{ type: 'object', required: ['sku'], properties: { sku: { type: 'string', maxLength: 120 } } }, ref('SkuMappingInput')] } } } } } },
          },
          responses: { 200: { description: 'Per-row results', content: { 'application/json': { schema: ref('SkuMappingBulkResult') } } }, ...errorResponses(400, 401, 403, 429) },
        },
      },
      '/sku-mappings/{sku}': {
        parameters: [{ $ref: '#/components/parameters/Sku' }],
        get: {
          tags: ['SKU mappings'],
          summary: 'Retrieve a mapping',
          responses: { 200: { description: 'Mapping', content: { 'application/json': { schema: ref('SkuMapping') } } }, ...errorResponses(401, 403, 404) },
        },
        put: {
          tags: ['SKU mappings'],
          summary: 'Create or replace a mapping',
          description: 'Replaces the whole mapping (omitted fields are cleared). Safe to repeat. Requires `sku_mappings:write`.',
          requestBody: { required: true, content: { 'application/json': { schema: ref('SkuMappingInput') } } },
          responses: {
            200: { description: 'Updated (or unchanged)', content: { 'application/json': { schema: ref('SkuMapping') } } },
            201: { description: 'Created', content: { 'application/json': { schema: ref('SkuMapping') } } },
            ...errorResponses(400, 401, 403, 422),
          },
        },
        delete: {
          tags: ['SKU mappings'],
          summary: 'Delete a mapping',
          description: 'Orders sent with this SKU afterwards fail with `unknown_sku` unless it is a ShelfMerch SKU or listing id.',
          responses: { 200: json(ref('SkuMappingDeleted'), 'Deleted'), ...errorResponses(401, 403, 404) },
        },
      },
      '/events': {
        get: {
          tags: ['Events'],
          summary: 'List events (newest first, last 30 days)',
          description: 'Order events need orders:read; catalog events need catalog:read. Only events that were sent to at least one of your webhook endpoints are recorded.',
          parameters: [
            ...paging(100, 25).filter((p) => p.$ref !== '#/components/parameters/StartingAfter'),
            { name: 'type', in: 'query', schema: { type: 'string', enum: WEBHOOK_EVENT_TYPES } },
            { name: 'created_from', in: 'query', schema: { type: 'string', format: 'date-time' } },
            { name: 'created_to', in: 'query', schema: { type: 'string', format: 'date-time' } },
          ],
          responses: { 200: json(listOf(ref('Event')), 'Events'), ...errorResponses(400, 401, 403) },
        },
      },
      '/events/{id}': {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', example: 'evt_8c1e…' } }],
        get: { tags: ['Events'], summary: 'Retrieve an event', responses: { 200: json(ref('Event'), 'Event'), ...errorResponses(401, 403, 404) } },
      },
      '/customers/redact': {
        post: {
          tags: ['Account'],
          summary: 'Erase an end customer\u2019s personal data',
          description: 'Removes name, email, phone and street address from your delivered or cancelled orders for this email (city, state and pincode are kept for tax records). Open orders are counted in open_orders and left intact until they close — repeat the request then.',
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['email'], properties: { email: { type: 'string', format: 'email' } } } } } },
          responses: { 200: json(ref('CustomerRedaction'), 'Done'), ...errorResponses(400, 401, 403) },
        },
      },
      '/status': {
        get: {
          tags: ['Account'],
          summary: 'Service status (no API key needed)',
          security: [],
          responses: { 200: json(ref('Status'), 'Status') },
        },
      },
      '/orders/{id}/simulate': {
        parameters: [{ $ref: '#/components/parameters/OrderId' }],
        post: {
          tags: ['Orders'],
          summary: 'Sandbox: advance a test order (test keys only)',
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['in_production', 'shipped', 'delivered'] } } } } } },
          responses: { 200: { description: 'Advanced order (webhooks fire as for real orders)', content: { 'application/json': { schema: ref('Order') } } }, ...errorResponses(403, 404, 409) },
        },
      },
    },
    webhooks: Object.fromEntries(
      WEBHOOK_EVENT_TYPES.map((type) => [
        type,
        {
          post: {
            summary: `${type} event`,
            description: 'Signed with `ShelfMerch-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. Respond 2xx within 10s. Dedupe by `ShelfMerch-Event-Id`.',
            requestBody: { content: { 'application/json': { schema: ref('Event') } } },
            responses: { 200: { description: 'Acknowledged' } },
          },
        },
      ]),
    ),
    components: {
      securitySchemes: { apiKey: { type: 'http', scheme: 'bearer', description: 'smk_live_… or smk_test_…' } },
      parameters: {
        IdempotencyKey: { name: 'Idempotency-Key', in: 'header', required: true, description: 'Unique per logical request (e.g. a UUID). Retries with the same key return the original response for 24h.', schema: { type: 'string', maxLength: 255 } },
        IdempotencyKeyOptional: { name: 'Idempotency-Key', in: 'header', required: false, schema: { type: 'string', maxLength: 255 } },
        OrderId: { name: 'id', in: 'path', required: true, description: 'ShelfMerch order id or order number (SM-2026-000123).', schema: { type: 'string' } },
        Sku: { name: 'sku', in: 'path', required: true, description: 'Your SKU, URL-encoded (e.g. `ACME%2FTEE-01`).', schema: { type: 'string', maxLength: 120 } },
        Cursor: { name: 'cursor', in: 'query', description: 'The `next_cursor` of the previous page. Opaque — do not build it yourself.', schema: { type: 'string', maxLength: 300 } },
        StartingAfter: { name: 'starting_after', in: 'query', deprecated: true, description: 'Deprecated alias of `cursor`.', schema: { type: 'string', maxLength: 300 } },
      },
      schemas: {
        CatalogProduct: {
          type: 'object',
          properties: {
            object: { const: 'catalog_product' },
            id: { type: 'string', description: 'Stable product id — store it; use as product_id in orders.' },
            sku: { type: 'string' },
            name: { type: 'string' },
            status: { type: 'string', enum: ['active', 'discontinued'] },
            brand: { type: ['string', 'null'] },
            description: { type: 'string' },
            key_features: { type: 'string' },
            size_guide: { type: 'string' },
            url_slug: { type: ['string', 'null'] },
            category: { type: 'object', properties: { path: { type: 'array', items: { type: 'string' } }, ids: { type: 'array', items: { type: 'string' } }, labels: { type: 'array', items: { type: 'string' } } } },
            images: { type: 'array', items: { type: 'object', properties: { url: { type: 'string' }, position: { type: 'integer' }, primary: { type: 'boolean' } } } },
            price: { type: 'object', properties: { amount: { type: 'number' }, currency: { const: 'INR' }, tax_inclusive: { type: 'boolean' }, gst_rate: { type: 'number' } } },
            availability: { type: 'object', properties: { status: { type: 'string', enum: ['in_stock', 'out_of_stock', 'made_to_order', 'discontinued'] }, quantity: { type: ['integer', 'null'] } } },
            specifications: {
              type: 'object',
              properties: {
                material: { type: ['string', 'null'] },
                hsn_code: { type: ['string', 'null'] },
                gst_rate: { type: 'number' },
                min_order_quantity: { type: 'integer' },
                production_days: { type: ['integer', 'null'] },
                dimensions_in: { type: ['object', 'null'], properties: { width: { type: ['number', 'null'] }, height: { type: ['number', 'null'] } } },
                printable_areas: { type: 'array', items: { type: 'string' } },
                customization_methods: {
                  type: 'array',
                  items: { type: 'object', properties: { method: { type: 'string' }, printable_area: { type: ['string', 'null'] }, extra_cost: { type: 'number' } } },
                },
              },
            },
            print_areas: {
              type: 'array',
              description: 'Where artwork can be printed. Use key as items[].print_areas[].area.',
              items: ref('CatalogPrintArea'),
            },
            mockup: {
              type: ['object', 'null'],
              description: 'Where each print area sits on the blank product, per view, in inches within the view frame. The image shows the frame scaled to fit (contain) and centred: ppi = min(imageW/frame.width, imageH/frame.height).',
              properties: {
                views: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      view: { type: 'string', enum: ['front', 'back', 'left', 'right'] },
                      image_url: { type: ['string', 'null'] },
                      frame_in: { type: 'object', properties: { width: { type: 'number' }, height: { type: 'number' } } },
                      fit: { const: 'contain' },
                      areas: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, x_in: { type: 'number' }, y_in: { type: 'number' }, width_in: { type: 'number' }, height_in: { type: 'number' }, rotation_deg: { type: 'number' } } } },
                    },
                  },
                },
              },
            },
            variants: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string', description: 'Stable variant id — use as variant_id in orders.' },
                  sku: { type: 'string' },
                  sku_unique: { type: 'boolean', description: 'false when variants share a SKU — order those by variant_id.' },
                  size: { type: ['string', 'null'] },
                  color: { type: ['string', 'null'] },
                  color_hex: { type: ['string', 'null'] },
                  material: { type: ['string', 'null'] },
                  price: { type: 'object', properties: { amount: { type: 'number' }, currency: { const: 'INR' }, tax_inclusive: { type: 'boolean' } } },
                  available: { type: 'boolean' },
                },
              },
            },
            created_at: { type: 'string', format: 'date-time' },
            updated_at: { type: 'string', format: 'date-time' },
          },
        },
        Category: {
          type: 'object',
          properties: {
            object: { const: 'category' },
            id: { type: 'string' },
            name: { type: 'string' },
            slug: { type: 'string' },
            parent_id: { type: ['string', 'null'] },
            depth: { type: 'integer' },
          },
        },
        CatalogImport: {
          type: 'object',
          properties: {
            object: { const: 'catalog_import' },
            id: { type: 'string' },
            status: { type: 'string', enum: ['running', 'completed', 'failed'] },
            mode: { type: 'string', enum: ['live', 'test'] },
            scope: { type: 'object', properties: { all: { type: 'boolean' }, product_ids: { type: ['array', 'null'], items: { type: 'string' } }, category: { type: ['string', 'null'] } } },
            summary: { type: 'object', properties: { requested: { type: 'integer' }, imported: { type: 'integer' }, updated: { type: 'integer' }, skipped: { type: 'integer' }, failed: { type: 'integer' } } },
            error: { type: ['string', 'null'] },
            created_at: { type: 'string', format: 'date-time' },
            finished_at: { type: ['string', 'null'], format: 'date-time' },
          },
        },
        CatalogImportItem: {
          type: 'object',
          properties: {
            object: { const: 'catalog_import_item' },
            product_id: { type: ['string', 'null'] },
            sku: { type: ['string', 'null'] },
            name: { type: ['string', 'null'] },
            result: { type: 'string', enum: ['imported', 'updated', 'skipped', 'failed'] },
            reason: { type: ['string', 'null'], description: '`unchanged_since_last_import`, `product_not_found` or `product_discontinued`.' },
          },
        },
        ImportedProduct: {
          type: 'object',
          properties: {
            object: { const: 'imported_product' },
            product_id: { type: 'string' },
            first_imported_at: { type: 'string', format: 'date-time' },
            last_imported_at: { type: 'string', format: 'date-time' },
          },
        },
        ImportedProductRemoved: {
          type: 'object',
          properties: { object: { const: 'imported_product' }, product_id: { type: 'string' }, removed: { const: true } },
        },
        SkuMappingDeleted: {
          type: 'object',
          properties: { object: { const: 'sku_mapping' }, sku: { type: 'string' }, deleted: { const: true } },
        },
        SkuMappingInput: {
          type: 'object',
          required: ['catalog_sku'],
          additionalProperties: false,
          properties: {
            catalog_sku: { type: 'string', description: 'A ShelfMerch product SKU, or a variant SKU to fix size/colour (see `GET /catalog/products`).' },
            size: { type: 'string', description: 'Fix the size (with a product SKU). Omit to take size from each order line.' },
            color: { type: 'string', description: 'Fix the colour (with a product SKU). Omit to take colour from each order line.' },
            artwork_url: { type: ['string', 'null'], format: 'uri', description: 'https URL of print-ready artwork used for every order of this SKU.' },
            mockup_url: { type: ['string', 'null'], format: 'uri', description: 'HTTPS URL of the front mockup for this SKU.' },
            mockup_back_url: { type: ['string', 'null'], format: 'uri', description: 'HTTPS URL of the back mockup for this SKU.' },
          },
        },
        SkuMapping: {
          type: 'object',
          properties: {
            object: { const: 'sku_mapping' },
            sku: { type: 'string', description: 'Your SKU.' },
            catalog_sku: { type: 'string' },
            product_name: { type: 'string' },
            variant: { type: ['object', 'null'], description: 'null: size/colour come from each order line.', properties: { size: { type: ['string', 'null'] }, color: { type: ['string', 'null'] } } },
            artwork_url: { type: ['string', 'null'] },
            mockup_url: { type: ['string', 'null'] },
            mockup_back_url: { type: ['string', 'null'] },
            created_at: { type: 'string', format: 'date-time' },
            updated_at: { type: 'string', format: 'date-time' },
          },
        },
        SkuMappingBulkResult: {
          type: 'object',
          properties: {
            object: { const: 'sku_mapping_bulk_result' },
            summary: { type: 'object', properties: { created: { type: 'integer' }, updated: { type: 'integer' }, unchanged: { type: 'integer' }, failed: { type: 'integer' } } },
            data: {
              type: 'array',
              description: 'One entry per input row, in input order.',
              items: {
                type: 'object',
                properties: {
                  index: { type: 'integer' },
                  sku: { type: ['string', 'null'] },
                  result: { type: 'string', enum: ['created', 'updated', 'unchanged', 'failed'] },
                  mapping: ref('SkuMapping'),
                  error: { type: 'object', properties: { code: { type: 'string', enum: ['invalid_row', 'duplicate_sku', 'catalog_sku_not_found', 'variant_not_found', 'variant_conflict', 'write_failed'] }, param: { type: ['string', 'null'] }, message: { type: 'string' } } },
                },
              },
            },
          },
        },
        Metadata: { type: 'object', maxProperties: 20, additionalProperties: { type: ['string', 'number', 'boolean', 'null'] } },
        Address,
        Customer,
        CreateOrder: {
          type: 'object',
          required: ['external_id', 'shipping_address', 'items'],
          properties: {
            external_id: { type: 'string', maxLength: 100, description: 'Your order id. Unique per mode; a duplicate returns 409 `order_exists`. The order is all-or-nothing: any invalid field rejects it (400 for missing/malformed fields, 422 for ones we cannot fulfil) and details[] lists every problem.' },
            customer: Customer,
            shipping_address: Address,
            items: { type: 'array', minItems: 1, maxItems: 100, items: ref('OrderLineInput') },
            shipping_method: { type: 'string', enum: ['standard', 'express'], default: 'standard', description: 'Courier service: standard (surface) or express (air).' },
            notes: { type: 'string', maxLength: 1000 },
            metadata: ref('Metadata'),
          },
        },
        OrderLineInput: {
                type: 'object',
                required: ['quantity'],
                description: 'Identify the product with exactly one of `sku`, `product_id` or `variant_id`.',
                properties: {
                  sku: { type: 'string', description: 'Your mapped SKU, a branded listing id (`collectionId:productId`), or a ShelfMerch catalog/variant SKU.' },
                  reference: { type: 'string', maxLength: 100, description: 'Your own line reference (e.g. cart line id), echoed back on the order line.' },
                  product_id: { type: 'string', description: 'A catalog product `id` (GET /catalog/products); pick the variant with size/color.' },
                  variant_id: { type: 'string', description: 'A catalog variant `id` — the exact size/colour, no size/color needed.' },
                  mockup_url: { type: 'string', format: 'uri', description: 'HTTPS URL of the client’s front mockup. Supplying either mockup view replaces the SKU mapping’s mockup views for this line.' },
                  mockup_back_url: { type: 'string', format: 'uri', description: 'HTTPS URL of the client’s back mockup, saved as a reference for fulfillment.' },
                  print_areas: {
                    type: 'array',
                    maxItems: 10,
                    description:
                      'Exact artwork placement per print area (instead of artwork_url). Inches from the top-left corner of the area; see print_areas on GET /catalog/products. ' +
                      'Artwork larger than the area is scaled down proportionally and centred, accounting for rotation. Quotes and orders return the final dimensions and placement. The artwork must match the requested shape (±3%) and print at ≥30 DPI after fitting. Artwork under 150 DPI is flagged (low_resolution: true). Send a direct PNG, JPEG, WebP or PDF URL.',
                    items: {
                      type: 'object',
                      required: ['area', 'width_in'],
                      description: 'Send exactly one of `artwork_url` or `file_id`.',
                      additionalProperties: false,
                      properties: {
                        area: { type: 'string', description: 'Print area key, e.g. "front".' },
                        artwork_url: { type: 'string', format: 'uri' },
                        file_id: { type: 'string', description: 'A file registered with POST /files.' },
                        rotation_deg: { type: 'number', minimum: -180, maximum: 180, description: 'Clockwise, about the artwork centre. The rotated box must fit the area.' },
                        method: { type: 'string', enum: DECORATION_METHODS, description: 'Decoration method for this area. Default: the line `method`, else the method suggested for the area. A method not offered returns 422 decoration_method_unavailable.' },
                        width_in: { type: 'number', exclusiveMinimum: 0 },
                        height_in: { type: 'number', exclusiveMinimum: 0, description: 'Optional for images (derived from the file); required for PDF.' },
                        left_in: { type: 'number', minimum: -100, maximum: 100, description: 'Default: centred. Negative offsets require rotation and the rotated outline must fit.' },
                        top_in: { type: 'number', minimum: -100, maximum: 100, description: 'Default: centred. Negative offsets require rotation and the rotated outline must fit. An unrotated Back print that fits at its submitted size is centred vertically if its top offset causes bottom overflow.' },
                      },
                    },
                  },
                  quantity: { type: 'integer', minimum: 1, maximum: 10000 },
                  size: { type: 'string', description: 'Required (with color) when the product has several variants and the line uses sku or product_id; otherwise 422 variant_unavailable. "2XL" and "XXL" are treated as the same size.' },
                  color: { type: 'string', description: 'See size.' },
                  artwork_url: { type: 'string', format: 'uri', description: 'https URL of print-ready artwork. Overrides mapped/listing artwork. A line with no artwork from any source (artwork_url, print_areas, SKU mapping or branded listing) is produced blank. Priced as printing the full primary print area — send print_areas for size-accurate pricing.' },
                  method: { type: 'string', enum: DECORATION_METHODS, description: 'Decoration method (e.g. dtf, embroidery) for the artwork on this line; default: the method suggested for the product.' },
                },
        },
        Order: {
          type: 'object',
          properties: {
            object: { const: 'order' },
            id: { type: 'string' },
            number: { type: 'string', example: 'SM-2026-000123' },
            external_id: { type: 'string' },
            status: { type: 'string', enum: PUBLIC_ORDER_STATUSES },
            test: { type: 'boolean' },
            customer: Customer,
            shipping_address: Address,
            items: { type: 'array', items: ref('OrderItem') },
            cancelled_items: {
              type: 'array',
              description: 'Lines cancelled individually.',
              items: { type: 'object', properties: { id: { type: ['string', 'null'] }, reference: { type: ['string', 'null'] }, sku: { type: 'string' }, name: { type: 'string' }, quantity: { type: 'integer' }, size: { type: ['string', 'null'] }, color: { type: ['string', 'null'] }, reason: { type: ['string', 'null'] }, cancelled_at: { type: ['string', 'null'], format: 'date-time' } } },
            },
            shipping_method: { type: 'string', enum: ['standard', 'express'] },
            shipping_charge: ref('ShippingCharge'),
            shipments: { type: 'array', items: ref('Shipment'), description: 'One entry per parcel (today one per order).' },
            estimated_ship_date: { type: ['string', 'null'], format: 'date-time', description: 'While open: when we expect to dispatch (production time, or a date set by our team).' },
            estimated_delivery_date: { type: ['string', 'null'], format: 'date-time', description: 'Courier ETA once shipped, when known.' },
            replacement_of: { type: ['string', 'null'], description: 'For a replacement order: the id of the order it replaces.' },
            amounts: ref('Amounts'),
            tracking: {
              type: ['object', 'null'],
              properties: {
                courier: { type: ['string', 'null'] },
                awb: { type: ['string', 'null'] },
                url: { type: ['string', 'null'] },
                status: { type: ['string', 'null'], description: 'pending, shipped, in_transit, out_for_delivery, delivered, delayed, rto, lost, damaged' },
                estimated_delivery: { type: ['string', 'null'], format: 'date-time' },
                events: { type: 'array', items: ref('TrackingEvent') },
              },
            },
            notes: { type: ['string', 'null'] },
            metadata: ref('Metadata'),
            created_at: { type: 'string', format: 'date-time' },
            updated_at: { type: 'string', format: 'date-time' },
          },
        },
        OrderItem: {
          type: 'object',
          properties: {
            id: { type: ['string', 'null'], description: 'Line id (null on quotes). Use it to cancel a single line.' },
            reference: { type: ['string', 'null'], description: 'Your line reference, if you sent one.' },
            requested: {
              type: ['object', 'null'],
              description: 'What you sent for this line, so any difference from what is produced is visible.',
              properties: { sku: { type: ['string', 'null'] }, product_id: { type: ['string', 'null'] }, variant_id: { type: ['string', 'null'] }, size: { type: ['string', 'null'] }, color: { type: ['string', 'null'] } },
            },
            sku: { type: 'string', description: 'The ShelfMerch SKU that will be produced (your SKU is resolved to it).' },
            product_id: { type: ['string', 'null'], description: 'Catalog product id.' },
            name: { type: 'string' },
            quantity: { type: 'integer' },
            size: { type: ['string', 'null'] },
            color: { type: ['string', 'null'] },
            unit_price: { type: 'number', description: 'GST-inclusive, including decoration_price.' },
            decoration_price: { type: 'number', description: 'Per-unit printing/embroidery charge included in unit_price (0 when none).' },
            decoration: {
              type: 'array',
              description: 'How decoration_price was worked out, per print area: method × printed size from the rate card.',
              items: {
                type: 'object',
                properties: {
                  area: { type: 'string' },
                  method: { type: ['string', 'null'] },
                  width_in: { type: ['number', 'null'] },
                  height_in: { type: ['number', 'null'] },
                  price: { type: 'number' },
                  sized_by: { type: 'string', enum: ['placement', 'full_area', 'design'], description: 'placement = your print_areas size; full_area = artwork_url only, priced at the whole print area; design = your saved branded design.' },
                },
              },
            },
            image_url: { type: ['string', 'null'] },
            artwork_url: { type: ['string', 'null'] },
            mockup_url: { type: ['string', 'null'], description: 'Client front mockup from the order line or SKU mapping.' },
            mockup_back_url: { type: ['string', 'null'], description: 'Client back mockup from the order line or SKU mapping.' },
            print_areas: { type: 'array', items: ref('PrintPlacement'), description: 'Effective print placements; empty when none.' },
          },
        },
        Amounts: {
          type: 'object',
          description: 'Prices include GST. `tax` (added on top) is 0; the GST inside the total is `tax_included`.',
          properties: {
            currency: { const: 'INR' },
            subtotal: { type: 'number' },
            decoration: { type: 'number', description: 'Decoration charges within subtotal (Σ decoration_price × quantity).' },
            shipping: { type: 'number', description: 'Shipping charge (GST-inclusive), already in `total`. See `shipping_charge` for how it was worked out. 0 while shipping is not charged.' },
            tax: { type: 'number', deprecated: true, description: 'Always 0 (prices are GST-inclusive). Use tax_included.' },
            tax_inclusive: { const: true },
            tax_included: { type: ['number', 'null'], description: 'GST contained in the total (null for orders created before this field existed).' },
            taxable_amount: { type: ['number', 'null'], description: 'Total excluding GST.' },
            total: { type: 'number' },
          },
        },
        File: {
          type: 'object',
          properties: {
            object: { const: 'file' },
            id: { type: 'string' },
            url: { type: 'string' },
            filename: { type: ['string', 'null'] },
            format: { type: 'string', enum: ['png', 'jpeg', 'webp', 'gif', 'pdf'] },
            width_px: { type: ['integer', 'null'] },
            height_px: { type: ['integer', 'null'] },
            size_bytes: { type: ['integer', 'null'] },
            source: { type: 'string', enum: ['upload', 'url'] },
            created_at: { type: 'string', format: 'date-time' },
          },
        },
        TrackingEvent: {
          type: 'object',
          properties: { status: { type: 'string' }, description: { type: ['string', 'null'] }, location: { type: ['string', 'null'] }, at: { type: ['string', 'null'], format: 'date-time' } },
        },
        Shipment: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            courier: { type: ['string', 'null'] },
            awb: { type: ['string', 'null'] },
            url: { type: ['string', 'null'] },
            status: { type: 'string' },
            estimated_delivery: { type: ['string', 'null'], format: 'date-time' },
            delivered_at: { type: ['string', 'null'], format: 'date-time' },
            events: { type: 'array', items: ref('TrackingEvent'), description: 'Newest first.' },
          },
        },
        PriceQuoteRequest: {
          type: 'object',
          required: ['product_id'],
          additionalProperties: false,
          properties: {
            product_id: { type: 'string', description: 'Catalog product id, product SKU, or one of its variant SKUs.' },
            variant_id: { type: 'string', description: 'Price one variant; omit to price every available variant.' },
            quantity: { type: 'integer', minimum: 1, maximum: 10000, default: 1, description: 'Only affects line_total — decoration is a per-unit charge with no quantity breaks.' },
            print_areas: {
              type: 'array',
              maxItems: 10,
              description: 'The design. Omit for a blank product.',
              items: {
                type: 'object',
                required: ['area', 'width_in', 'height_in'],
                additionalProperties: false,
                properties: {
                  area: { type: 'string', description: 'Print area key from the catalog product (print_areas[].key).' },
                  method: { type: 'string', enum: DECORATION_METHODS, description: 'Default: the method suggested for the area.' },
                  width_in: { type: 'number', exclusiveMinimum: 0, maximum: 100, description: 'Printed artwork width, inches.' },
                  height_in: { type: 'number', exclusiveMinimum: 0, maximum: 100, description: 'Printed artwork height, inches.' },
                  rotation_deg: { type: 'number', minimum: -180, maximum: 180, description: 'Clockwise rotation about the centre, used to fit the design.' },
                },
              },
            },
          },
        },
        PriceQuote: {
          type: 'object',
          properties: {
            object: { const: 'price_quote' },
            product_id: { type: 'string' },
            sku: { type: 'string' },
            name: { type: 'string' },
            currency: { const: 'INR' },
            tax_inclusive: { type: 'boolean' },
            quantity: { type: 'integer' },
            base_price: { type: 'number', description: 'The variant price when variant_id is sent, else the product price.' },
            decoration_price: { type: 'number', description: 'Per-unit decoration: the sum of decoration[].price.' },
            unit_price: { type: 'number', description: 'base_price + decoration_price — what ShelfMerch charges per unit.' },
            line_total: { type: 'number', description: 'unit_price × quantity (shipping not included).' },
            decoration: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  area: { type: 'string' },
                  label: { type: 'string' },
                  method: { type: 'string' },
                  method_label: { type: 'string' },
                  width_in: { type: 'number' },
                  height_in: { type: 'number' },
                  requested_width_in: { type: 'number', description: 'Original width, included when the design was scaled to fit.' },
                  requested_height_in: { type: 'number', description: 'Original height, included when the design was scaled to fit.' },
                  sq_in: { type: 'number' },
                  size_tier: { type: ['string', 'null'], description: 'Tier name when the rate card prices by size tier.' },
                  price: { type: 'number' },
                  available_methods: { type: 'array', items: { type: 'string' }, description: 'Methods you can choose for this area; the first is the default.' },
                },
              },
            },
            variants: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  sku: { type: 'string' },
                  size: { type: ['string', 'null'] },
                  color: { type: ['string', 'null'] },
                  base_price: { type: 'number' },
                  decoration_price: { type: 'number' },
                  unit_price: { type: 'number' },
                },
              },
            },
            decoration_enabled: { type: 'boolean', description: 'false: decoration is not charged right now (prices are base only).' },
            rate_card_updated_at: { type: ['string', 'null'], format: 'date-time' },
            print_areas: {
              type: 'array',
              description: 'Every print area of the product, with the methods you can choose there.',
              items: {
                type: 'object',
                properties: {
                  key: { type: 'string' },
                  label: { type: 'string' },
                  width_in: { type: 'number' },
                  height_in: { type: 'number' },
                  available_methods: { type: 'array', items: { type: 'string' } },
                },
              },
            },
          },
        },
        DecorationRateCard: {
          type: 'object',
          properties: {
            object: { const: 'decoration_rate_card' },
            enabled: { type: 'boolean', description: 'false: no decoration is charged.' },
            currency: { const: 'INR' },
            tax_inclusive: { type: 'boolean' },
            pricing_basis: { type: 'string', enum: ['per_sq_in', 'tiers'] },
            default_method: { type: 'string' },
            size_tiers: {
              type: 'array',
              items: { type: 'object', properties: { label: { type: 'string' }, max_sq_in: { type: ['number', 'null'], description: 'null on the last, open-ended tier.' } } },
            },
            methods: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  method: { type: 'string' },
                  label: { type: 'string' },
                  enabled: { type: 'boolean' },
                  rate_per_sq_in: { type: 'number' },
                  min_price: { type: 'number' },
                  tier_prices: { type: 'array', items: { type: 'number' }, description: 'One price per size_tiers entry.' },
                },
              },
            },
            updated_at: { type: ['string', 'null'], format: 'date-time', description: 'When the rates last changed (null: never edited).' },
          },
        },
        AddressValidation: {
          type: 'object',
          properties: {
            object: { const: 'address_validation' },
            pincode: { type: 'string' },
            checked: { type: 'boolean', description: 'false: the check could not be made (non-IN address, or courier unavailable).' },
            serviceable: { type: ['boolean', 'null'] },
            city: { type: ['string', 'null'] },
            state: { type: ['string', 'null'] },
            district: { type: ['string', 'null'] },
            matches: { type: ['boolean', 'null'], description: 'Whether the city you sent matches the pincode (a hint).' },
          },
        },
        ShippingCharge: {
          type: ['object', 'null'],
          description: 'How `amounts.shipping` was worked out: zone (from the delivery pincode) × shipping method × chargeable weight. null when shipping is not charged.',
          properties: {
            amount: { type: 'number', description: 'Same as amounts.shipping.' },
            zone: { type: 'string', enum: ['local', 'regional', 'metro', 'rest_of_india', 'special'] },
            weight_grams: { type: 'integer', description: 'Σ product weight × quantity + packaging.' },
            chargeable_weight_grams: { type: 'integer', description: 'Weight rounded up to the next weight slab.' },
            free: { type: 'boolean', description: 'true when the order qualified for free standard shipping.' },
            source: { type: 'string', enum: ['delhivery', 'rate_card'], description: 'delhivery: priced from the courier\'s live rate for this parcel. rate_card: priced from ShelfMerch\'s zone and weight table (also used when the courier rate is unavailable).' },
          },
        },
        Quote: {
          type: 'object',
          properties: {
            object: { const: 'quote' },
            test: { type: 'boolean' },
            shipping_method: { type: 'string', enum: ['standard', 'express'] },
            items: { type: 'array', items: ref('OrderItem') },
            amounts: ref('Amounts'),
            shipping_charge: ref('ShippingCharge'),
            estimated_ship_date: { type: ['string', 'null'], format: 'date-time' },
          },
        },
        OrderBulkResult: {
          type: 'object',
          properties: {
            object: { const: 'order_bulk_result' },
            summary: { type: 'object', properties: { created: { type: 'integer' }, exists: { type: 'integer' }, failed: { type: 'integer' } } },
            data: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  index: { type: 'integer' },
                  external_id: { type: 'string' },
                  result: { type: 'string', enum: ['created', 'exists', 'failed'] },
                  order: ref('Order'),
                  order_id: { type: ['string', 'null'], description: 'For `exists`: the existing order.' },
                  error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, param: { type: ['string', 'null'] }, details: { type: ['array', 'null'], items: { type: 'object', properties: { param: { type: 'string' }, code: { type: 'string' }, message: { type: 'string' } } } } } },
                },
              },
            },
          },
        },
        OrderIssue: {
          type: 'object',
          properties: {
            object: { const: 'order_issue' },
            id: { type: 'string' },
            order_id: { type: 'string' },
            type: { type: 'string' },
            status: { type: 'string' },
            created_at: { type: 'string', format: 'date-time' },
          },
        },
        CatalogPrintArea: {
          type: 'object',
          properties: {
            key: { type: 'string' },
            label: { type: 'string' },
            width_in: { type: 'number' },
            height_in: { type: 'number' },
            dpi: { type: 'integer' },
            methods: { type: 'array', items: { type: 'string' } },
          },
        },
        ArtworkPreview: {
          type: 'object',
          properties: {
            object: { const: 'artwork_preview' },
            items: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  sku: { type: 'string' },
                  product_id: { type: 'string' },
                  reference: { type: ['string', 'null'] },
                  print_areas: { type: 'array', items: ref('PreviewPrintPlacement') },
                },
              },
            },
          },
        },
        PreviewPrintPlacement: {
          allOf: [
            ref('PrintPlacement'),
            {
              type: 'object',
              properties: {
                print_area: ref('CatalogPrintArea'),
                artwork_width_px: { type: ['integer', 'null'] },
                artwork_height_px: { type: ['integer', 'null'] },
                warnings: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      code: { type: 'string', enum: ['artwork_scaled_to_fit', 'artwork_position_adjusted', 'artwork_low_resolution'] },
                      message: { type: 'string' },
                    },
                  },
                },
              },
            },
          ],
        },
        PrintPlacement: {
          type: 'object',
          properties: {
            area: { type: 'string' },
            artwork_url: { type: ['string', 'null'] },
            file_id: { type: ['string', 'null'] },
            rotation_deg: { type: 'number' },
            method: { type: ['string', 'null'], description: 'Decoration method charged for this area.' },
            width_in: { type: 'number' },
            height_in: { type: 'number' },
            left_in: { type: 'number' },
            top_in: { type: 'number' },
            requested_width_in: { type: 'number', description: 'Width before scaling to fit, when adjusted.' },
            requested_height_in: { type: 'number', description: 'Height before scaling to fit, when adjusted.' },
            requested_left_in: { type: 'number', description: 'Original explicit left offset, when adjusted.' },
            requested_top_in: { type: 'number', description: 'Original explicit top offset, when adjusted.' },
            effective_dpi: { type: ['integer', 'null'], description: 'Artwork pixels ÷ printed inches. null for PDF.' },
            low_resolution: { type: 'boolean', description: 'true under 150 DPI: accepted, but prints soft.' },
          },
        },
        Product: {
          type: 'object',
          description: 'Something this key can order (`items[].sku`). For the full catalog use GET /catalog/products.',
          properties: {
            object: { const: 'product' },
            product_id: { type: 'string', description: 'Catalog product id — same as GET /catalog/products.' },
            sku: { type: 'string', description: 'What to send as items[].sku.' },
            catalog_sku: { type: 'string' },
            type: { type: 'string', enum: ['listing', 'mapped', 'catalog'] },
            name: { type: 'string' },
            collection: { type: 'string', description: 'Listings only.' },
            mockup_url: { type: ['string', 'null'], description: 'Front mockup for a mapped SKU.' },
            mockup_back_url: { type: ['string', 'null'], description: 'Back mockup for a mapped SKU.' },
            has_artwork: { type: 'boolean', description: 'Listings only.' },
            image_url: { type: ['string', 'null'] },
            unit_price: { type: 'number', description: 'GST-inclusive. Listings include decoration_price.' },
            decoration_price: { type: 'number', description: 'Listings only, when charged: per-unit decoration (printing/embroidery) included in unit_price.' },
            currency: { const: 'INR' },
            fixed_variant: { type: 'object', description: 'Mapped SKUs that pin a variant.', properties: { size: { type: ['string', 'null'] }, color: { type: ['string', 'null'] } } },
            variants: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: ['string', 'null'], description: 'Variant id — usable as variant_id.' },
                  sku: { type: ['string', 'null'] },
                  size: { type: ['string', 'null'] },
                  color: { type: ['string', 'null'] },
                  unit_price: { type: 'number' },
                },
              },
            },
          },
        },
        Status: {
          type: 'object',
          properties: {
            object: { const: 'status' },
            status: { type: 'string', enum: ['operational', 'degraded'] },
            components: {
              type: 'object',
              properties: {
                api: { type: 'string', enum: ['operational'] },
                webhooks: { type: 'string', enum: ['operational', 'degraded', 'unknown'], description: 'degraded = webhook deliveries are delayed; use GET /events to catch up.' },
              },
            },
            checked_at: { type: 'string', format: 'date-time' },
          },
        },
        CustomerRedaction: {
          type: 'object',
          properties: {
            object: { const: 'customer_redaction' },
            redacted_orders: { type: 'integer' },
            open_orders: { type: 'integer', description: 'Orders still in progress for this email; not redacted yet.' },
            redacted_at: { type: 'string', format: 'date-time' },
          },
        },
        Event: {
          type: 'object',
          properties: {
            id: { type: 'string', example: 'evt_8c1e…' },
            object: { const: 'event' },
            type: { type: 'string', enum: WEBHOOK_EVENT_TYPES },
            livemode: { type: 'boolean' },
            created_at: { type: 'string', format: 'date-time' },
            data: {
              type: 'object',
              properties: {
                object: { oneOf: [ref('Order'), ref('CatalogProduct')], description: '`order.*` events carry an Order; `catalog.product.*` events a CatalogProduct.' },
                previous_attributes: { type: ['object', 'null'], description: 'Catalog events: the values before the change.', additionalProperties: true },
              },
            },
          },
        },
        Error: {
          type: 'object',
          properties: {
            error: {
              type: 'object',
              required: ['type', 'code', 'message'],
              properties: {
                type: { type: 'string', enum: ['invalid_request_error', 'authentication_error', 'permission_error', 'not_found_error', 'conflict_error', 'rate_limit_error', 'api_error'] },
                code: { type: 'string', example: 'validation_failed' },
                message: { type: 'string' },
                param: { type: 'string', example: 'items[1].sku' },
                details: { type: 'array', items: { type: 'object', properties: { param: { type: 'string' }, code: { type: 'string' }, message: { type: 'string' } } } },
                request_id: { type: 'string' },
              },
            },
          },
        },
      },
      responses: Object.fromEntries(
        [
          [400, 'Malformed request'],
          [401, 'Missing, invalid, revoked or expired API key'],
          [403, 'Key lacks the scope, or test-mode-only action'],
          [404, 'Not found (or not visible to this key)'],
          [409, 'Conflict: duplicate external_id, or the order can no longer be changed'],
          [422, 'Valid shape but cannot be fulfilled (unknown SKU, unavailable variant, bad pincode)'],
          [429, 'Rate limited — see Retry-After'],
        ].map(([code, description]) => [`E${code}`, { description, content: { 'application/json': { schema: ref('Error') } } }]),
      ),
    },
  };
}
