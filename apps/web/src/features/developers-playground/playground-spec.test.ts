import { describe, expect, it } from "vitest";
import { curlSnippet, exampleFor, fillPath, idsIn, nodeSnippet, parseSpec, pythonSnippet, queryString } from "./playground-spec";

const spec = {
  info: { version: "2026-11-28" },
  servers: [{ url: "https://shelfmerch.test/api/public/v1/" }],
  tags: [{ name: "Orders" }, { name: "Account" }],
  components: {
    parameters: {
      OrderId: { name: "id", in: "path", required: true, schema: { type: "string" } },
      IdempotencyKey: { name: "Idempotency-Key", in: "header", required: true, schema: { type: "string" } },
    },
    schemas: {
      Address: { type: "object", required: ["pincode"], properties: { pincode: { type: "string", example: "560001" }, line2: { type: "string" } } },
      CreateOrder: {
        type: "object",
        required: ["shipping_address", "items"],
        properties: {
          shipping_address: { $ref: "#/components/schemas/Address" },
          items: { type: "array", items: { type: "object", required: ["quantity"], properties: { quantity: { type: "integer", minimum: 1 } } } },
          metadata: { type: "object" },
        },
      },
    },
  },
  paths: {
    "/orders": {
      get: { tags: ["Orders"], summary: "List orders", parameters: [{ name: "status", in: "query", schema: { type: "string", enum: ["received", "shipped"] } }] },
      post: {
        tags: ["Orders"],
        summary: "Create order",
        parameters: [{ $ref: "#/components/parameters/IdempotencyKey" }],
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/CreateOrder" } } } },
      },
    },
    "/orders/{id}": { parameters: [{ $ref: "#/components/parameters/OrderId" }], get: { tags: ["Orders"], summary: "Get order" } },
    "/files": { post: { tags: ["Orders"], requestBody: { content: { "multipart/form-data": {}, "application/json": { example: { url: "https://x/a.png" } } } } } },
    "/status": { get: { tags: ["Account"], security: [] } },
  },
};

describe("parseSpec", () => {
  const parsed = parseSpec(spec);
  const op = (id: string) => parsed.operations.find((o) => o.id === id)!;

  it("lists operations with resolved parameters, tags and base URL", () => {
    expect(parsed.baseUrl).toBe("https://shelfmerch.test/api/public/v1");
    expect(parsed.version).toBe("2026-11-28");
    expect(parsed.tags).toEqual(["Orders", "Account"]);
    expect(parsed.operations.map((o) => o.id)).toEqual(["GET /orders", "POST /orders", "GET /orders/{id}", "POST /files", "GET /status"]);
    expect(op("GET /orders").queryParams[0]).toMatchObject({ name: "status", schema: { enum: ["received", "shipped"] } });
    expect(op("GET /orders/{id}").pathParams[0]).toMatchObject({ name: "id", required: true });
    expect(op("POST /orders").idempotency).toBe("required");
    expect(op("GET /status").isPublic).toBe(true);
    expect(op("POST /files")).toMatchObject({ acceptsFile: true, jsonBody: { example: { url: "https://x/a.png" } } });
  });

  it("builds an example body from the schema when none is given (required keys only)", () => {
    expect(op("POST /orders").jsonBody).toEqual({ required: true, example: { shipping_address: { pincode: "560001" }, items: [{ quantity: 1 }] } });
  });

  it("exampleFor survives unknown refs", () => {
    expect(exampleFor(spec, { $ref: "#/components/schemas/Nope" })).toBeNull();
  });
});

describe("request helpers", () => {
  it("fills and encodes path params and reports missing ones", () => {
    expect(fillPath("/orders/{id}/items/{item_id}/cancel", { id: "SM 1/2", item_id: "" })).toEqual({ path: "/orders/SM%201%2F2/items//cancel", missing: ["item_id"] });
  });

  it("drops empty query values", () => {
    expect(queryString({ status: "shipped", sku: " ", limit: "5" })).toBe("?status=shipped&limit=5");
    expect(queryString({})).toBe("");
  });

  it("snippets never contain a real key and include idempotency + body", () => {
    const input = { method: "POST" as const, url: "https://x/api/public/v1/orders", body: { a: true, b: null }, idempotencyKey: "pg_1" };
    const curl = curlSnippet(input);
    expect(curl).toContain('Authorization: Bearer $SHELFMERCH_API_KEY');
    expect(curl).toContain("Idempotency-Key: pg_1");
    expect(curl).toContain('"a": true');
    expect(nodeSnippet(input)).toContain("process.env.SHELFMERCH_API_KEY");
    const py = pythonSnippet(input);
    expect(py).toContain("requests.post(");
    expect(py).toContain('"a": True');
    expect(py).toContain('"b": None');
    expect(curlSnippet({ method: "GET", url: "https://x/status", isPublic: true })).not.toContain("Authorization");
    expect(curlSnippet({ method: "POST", url: "https://x/files", fileName: "logo.png" })).toContain("file=@logo.png");
  });

  it("idsIn picks top-level and list ids", () => {
    expect(idsIn({ id: "ord_1", items: [{ id: "li_1" }] })).toEqual(["ord_1", "li_1"]);
    expect(idsIn({ object: "list", data: [{ id: "a" }, { id: "b" }] })).toEqual(["a", "b"]);
    expect(idsIn("nope")).toEqual([]);
  });
});
