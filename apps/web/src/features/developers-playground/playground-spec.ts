/**
 * Turns the public API's OpenAPI document into what the playground needs: a flat list of operations with
 * their parameters, an example body, and request snippets. Small and dependency-free on purpose; it only
 * understands the subset of OpenAPI 3 that our own `openapi.js` emits.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

export type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const METHODS: HttpMethod[] = ["GET", "POST", "PATCH", "PUT", "DELETE"];

export interface ParamSchema {
  type?: string;
  format?: string;
  enum?: string[];
  example?: unknown;
  default?: unknown;
  minimum?: number;
  maximum?: number;
}

export interface Param {
  name: string;
  in: "path" | "query" | "header";
  required: boolean;
  description: string;
  deprecated: boolean;
  schema: ParamSchema;
}

export interface Operation {
  id: string;
  method: HttpMethod;
  path: string;
  tag: string;
  summary: string;
  description: string;
  deprecated: boolean;
  /** No API key needed (security: []). */
  isPublic: boolean;
  pathParams: Param[];
  queryParams: Param[];
  idempotency: "required" | "optional" | null;
  /** JSON body (null when the operation takes none). */
  jsonBody: { required: boolean; example: unknown } | null;
  /** Accepts a multipart file upload (field "file"). */
  acceptsFile: boolean;
}

export interface ParsedSpec {
  baseUrl: string;
  version: string;
  tags: string[];
  operations: Operation[];
}

export function resolveRef(spec: Json, node: Json): Json {
  let cur = node;
  for (let i = 0; i < 10 && cur && typeof cur === "object" && typeof cur.$ref === "string"; i += 1) {
    const ref: string = cur.$ref;
    if (!ref.startsWith("#/")) return {};
    cur = ref
      .slice(2)
      .split("/")
      .reduce((o: Json, k: string) => (o == null ? o : o[k.replace(/~1/g, "/").replace(/~0/g, "~")]), spec);
  }
  return cur ?? {};
}

function toParam(spec: Json, raw: Json): Param | null {
  const p = resolveRef(spec, raw);
  if (!p?.name || !["path", "query", "header"].includes(p.in)) return null;
  const schema = resolveRef(spec, p.schema ?? {});
  return {
    name: String(p.name),
    in: p.in,
    required: Boolean(p.required || p.in === "path"),
    description: String(p.description ?? ""),
    deprecated: Boolean(p.deprecated),
    schema: {
      type: schema.type,
      format: schema.format,
      enum: Array.isArray(schema.enum) ? schema.enum.map(String) : undefined,
      example: p.example ?? schema.example,
      default: schema.default,
      minimum: schema.minimum,
      maximum: schema.maximum,
    },
  };
}

/** A plausible value for a schema: explicit example → default → enum → shape. Only required object keys. */
export function exampleFor(spec: Json, node: Json, depth = 0): unknown {
  const s = resolveRef(spec, node);
  if (!s || typeof s !== "object" || depth > 8) return null;
  if (s.example !== undefined) return s.example;
  if (s.default !== undefined) return s.default;
  if (Array.isArray(s.enum) && s.enum.length) return s.enum[0];
  if (Array.isArray(s.allOf)) {
    return s.allOf.reduce((acc: Json, part: Json) => {
      const v = exampleFor(spec, part, depth + 1);
      return v && typeof v === "object" && !Array.isArray(v) ? { ...acc, ...v } : acc;
    }, {});
  }
  const choice = s.oneOf ?? s.anyOf;
  if (Array.isArray(choice) && choice.length) return exampleFor(spec, choice[0], depth + 1);
  const type = Array.isArray(s.type) ? s.type.find((t: string) => t !== "null") : s.type;
  if (type === "object" || (!type && s.properties)) {
    const props: Record<string, Json> = s.properties ?? {};
    const required: string[] = Array.isArray(s.required) ? s.required : [];
    const keys = required.length ? required : Object.keys(props).slice(0, 3);
    const out: Record<string, unknown> = {};
    for (const k of keys) if (props[k]) out[k] = exampleFor(spec, props[k], depth + 1);
    return out;
  }
  if (type === "array") return [exampleFor(spec, s.items ?? {}, depth + 1)];
  if (type === "integer" || type === "number") return typeof s.minimum === "number" ? s.minimum : 1;
  if (type === "boolean") return false;
  if (type === "string") {
    if (s.format === "date-time") return new Date().toISOString();
    if (s.format === "date") return new Date().toISOString().slice(0, 10);
    if (s.format === "uri" || s.format === "url") return "https://example.com/artwork.png";
    if (s.format === "email") return "customer@example.com";
    return "string";
  }
  return null;
}

export function parseSpec(spec: Json): ParsedSpec {
  const operations: Operation[] = [];
  const tagOrder: string[] = (spec?.tags ?? []).map((t: Json) => String(t.name));
  for (const [path, item] of Object.entries<Json>(spec?.paths ?? {})) {
    const shared: Json[] = item.parameters ?? [];
    for (const method of METHODS) {
      const op = item[method.toLowerCase()];
      if (!op) continue;
      const params = [...shared, ...(op.parameters ?? [])]
        .map((p) => toParam(spec, p))
        .filter((p): p is Param => Boolean(p));
      const idem = params.find((p) => p.in === "header" && p.name.toLowerCase() === "idempotency-key");
      const content: Json = resolveRef(spec, op.requestBody ?? {})?.content ?? {};
      const json = content["application/json"];
      const tag = String(op.tags?.[0] ?? "Other");
      if (!tagOrder.includes(tag)) tagOrder.push(tag);
      operations.push({
        id: `${method} ${path}`,
        method,
        path,
        tag,
        summary: String(op.summary ?? `${method} ${path}`),
        description: String(op.description ?? ""),
        deprecated: Boolean(op.deprecated),
        isPublic: Array.isArray(op.security) && op.security.length === 0,
        pathParams: params.filter((p) => p.in === "path"),
        queryParams: params.filter((p) => p.in === "query"),
        idempotency: idem ? (idem.required ? "required" : "optional") : null,
        jsonBody: json
          ? {
              required: Boolean(op.requestBody?.required),
              example: json.example ?? Object.values<Json>(json.examples ?? {})[0]?.value ?? exampleFor(spec, json.schema ?? {}),
            }
          : null,
        acceptsFile: Boolean(content["multipart/form-data"]),
      });
    }
  }
  const used = new Set(operations.map((o) => o.tag));
  return {
    baseUrl: String(spec?.servers?.[0]?.url ?? "").replace(/\/+$/, ""),
    version: String(spec?.info?.version ?? ""),
    tags: tagOrder.filter((t) => used.has(t)),
    operations,
  };
}

/** Fills `{name}` placeholders; returns the path and the names still missing. */
export function fillPath(template: string, values: Record<string, string>) {
  const missing: string[] = [];
  const path = template.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const v = (values[name] ?? "").trim();
    if (!v) missing.push(name);
    return encodeURIComponent(v);
  });
  return { path, missing };
}

export function queryString(values: Record<string, string>) {
  const qs = new URLSearchParams(Object.entries(values).filter(([, v]) => v.trim() !== "")).toString();
  return qs ? `?${qs}` : "";
}

const KEY_PLACEHOLDER = "$SHELFMERCH_API_KEY";

export interface SnippetInput {
  method: HttpMethod;
  url: string;
  body?: unknown;
  idempotencyKey?: string;
  fileName?: string;
  isPublic?: boolean;
}

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export function curlSnippet({ method, url, body, idempotencyKey, fileName, isPublic }: SnippetInput) {
  const lines = [`curl -X ${method} ${shellQuote(url)}`];
  if (!isPublic) lines.push(`  -H "Authorization: Bearer ${KEY_PLACEHOLDER}"`);
  if (idempotencyKey) lines.push(`  -H ${shellQuote(`Idempotency-Key: ${idempotencyKey}`)}`);
  if (fileName) lines.push(`  -F ${shellQuote(`file=@${fileName}`)}`);
  else if (body !== undefined) {
    lines.push(`  -H "Content-Type: application/json"`);
    lines.push(`  -d ${shellQuote(JSON.stringify(body, null, 2))}`);
  }
  return lines.join(" \\\n");
}

export function nodeSnippet({ method, url, body, idempotencyKey, fileName, isPublic }: SnippetInput) {
  const headers: string[] = [];
  if (!isPublic) headers.push("Authorization: `Bearer ${process.env.SHELFMERCH_API_KEY}`");
  if (idempotencyKey) headers.push(`"Idempotency-Key": ${JSON.stringify(idempotencyKey)}`);
  if (fileName) {
    return [
      `import { readFile } from "node:fs/promises";`,
      ``,
      `const form = new FormData();`,
      `form.append("file", new Blob([await readFile(${JSON.stringify(fileName)})]), ${JSON.stringify(fileName)});`,
      ``,
      `const res = await fetch(${JSON.stringify(url)}, {`,
      `  method: "${method}",`,
      `  headers: { ${headers.join(", ")} },`,
      `  body: form,`,
      `});`,
      `console.log(res.status, await res.json());`,
    ].join("\n");
  }
  if (body !== undefined) headers.push(`"Content-Type": "application/json"`);
  return [
    `const res = await fetch(${JSON.stringify(url)}, {`,
    `  method: "${method}",`,
    ...(headers.length ? [`  headers: {`, ...headers.map((h) => `    ${h},`), `  },`] : []),
    ...(body !== undefined ? [`  body: JSON.stringify(${JSON.stringify(body, null, 2).replace(/\n/g, "\n  ")}),`] : []),
    `});`,
    `console.log(res.status, await res.json());`,
  ].join("\n");
}

const pyLiteral = (v: unknown): string =>
  JSON.stringify(v, null, 4)
    .replace(/\btrue\b/g, "True")
    .replace(/\bfalse\b/g, "False")
    .replace(/\bnull\b/g, "None");

export function pythonSnippet({ method, url, body, idempotencyKey, fileName, isPublic }: SnippetInput) {
  const headers: string[] = [];
  if (!isPublic) headers.push(`"Authorization": f"Bearer {os.environ['SHELFMERCH_API_KEY']}"`);
  if (idempotencyKey) headers.push(`"Idempotency-Key": ${JSON.stringify(idempotencyKey)}`);
  const args = [JSON.stringify(url)];
  if (headers.length) args.push(`headers={${headers.join(", ")}}`);
  if (fileName) args.push(`files={"file": open(${JSON.stringify(fileName)}, "rb")}`);
  else if (body !== undefined) args.push(`json=${pyLiteral(body)}`);
  return [
    ...(isPublic ? [] : ["import os"]),
    "import requests",
    "",
    `res = requests.${method.toLowerCase()}(${args.join(", ")})`,
    "print(res.status_code, res.json())",
  ].join("\n");
}

/** Ids worth offering as the next request's path parameter (top-level id, list items, order lines). */
export function idsIn(body: unknown): string[] {
  const out = new Set<string>();
  const add = (v: unknown) => {
    if (typeof v === "string" && v.length <= 80) out.add(v);
  };
  const b = body as Json;
  if (b && typeof b === "object") {
    add(b.id);
    if (Array.isArray(b.data)) b.data.slice(0, 5).forEach((d: Json) => add(d?.id));
    if (Array.isArray(b.items)) b.items.slice(0, 5).forEach((d: Json) => add(d?.id));
  }
  return [...out].slice(0, 8);
}

export const newIdempotencyKey = () =>
  `pg_${(globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/-/g, "").slice(0, 24)}`;
