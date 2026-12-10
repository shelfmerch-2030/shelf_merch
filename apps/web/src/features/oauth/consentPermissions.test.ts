import { describe, expect, it } from "vitest";
import { requestedPermissions } from "./consentPermissions";

describe("requestedPermissions", () => {
  it("groups requested read access and omits protocol scopes and unrequested write access", () => {
    expect(requestedPermissions("catalog:read orders:read campaigns:read wallets:read employees:read gifts:read offline_access openid")).toEqual([
      { label: "View workspace information", description: "including your product catalog, orders, campaigns, wallets, employee records, and gifts." },
    ]);
    expect(requestedPermissions("openid offline_access")).toEqual([]);
  });

  it.each([
    ["employees:write", "create and update employee records"],
    ["campaigns:draft", "save campaign drafts"],
    ["shops:write", "manage company stores"],
    ["shops:catalog", "choose products for store catalogs"],
    ["wallets:allocate", "allocate department budgets"],
    ["wallets:setup", "set up organisation wallets and submit top-up requests"],
    ["campaigns:send", "send campaign rewards"],
    ["campaigns:merchandise", "create and launch kit campaigns"],
    ["shops:publish", "publish swag collections"],
    ["entities:write", "set up departments"],
  ])("describes %s without implying any other actions", (scope, action) => {
    expect(requestedPermissions(`${scope} ${scope} offline_access`)).toEqual([
      { label: "Take actions on your behalf", description: `with permission to ${action}.` },
    ]);
  });

  it("keeps department views and unfamiliar permissions distinct", () => {
    expect(requestedPermissions("entities:read partner:access")).toEqual([
      { label: "View workspace information", description: "including departments." },
      { label: "Request additional permissions", description: "partner:access." },
    ]);
  });

  it("summarises several write areas together without adding employee access", () => {
    expect(requestedPermissions("catalog:read shops:write campaigns:draft wallets:allocate shops:publish")).toEqual([
      { label: "View workspace information", description: "including your product catalog." },
      { label: "Take actions on your behalf", description: "with permission to manage company stores, save campaign drafts, allocate department budgets, and publish swag collections." },
    ]);
  });
});
