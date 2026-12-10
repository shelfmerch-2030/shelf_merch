const PROTOCOL_SCOPES = new Set(["openid", "offline_access"]);

const READ_PERMISSIONS = new Map([
  ["catalog:read", "your product catalog"],
  ["orders:read", "orders"],
  ["campaigns:read", "campaigns"],
  ["wallets:read", "wallets"],
  ["employees:read", "employee records"],
  ["gifts:read", "gifts"],
  ["entities:read", "departments"],
]);

const WRITE_PERMISSIONS = new Map([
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
]);

const list = new Intl.ListFormat("en", { style: "long", type: "conjunction" });

export function requestedPermissions(scope: string) {
  const reads: string[] = [];
  const writes: string[] = [];
  const other: string[] = [];
  for (const item of new Set(scope.split(/\s+/).filter(Boolean))) {
    const read = READ_PERMISSIONS.get(item);
    const write = WRITE_PERMISSIONS.get(item);
    if (read) reads.push(read);
    else if (write) writes.push(write);
    else if (!PROTOCOL_SCOPES.has(item)) other.push(item);
  }

  const permissions: { label: string; description: string }[] = [];
  if (reads.length) permissions.push({ label: "View workspace information", description: `including ${list.format(reads)}.` });
  if (writes.length) permissions.push({ label: "Take actions on your behalf", description: `with permission to ${list.format(writes)}.` });
  if (other.length) permissions.push({ label: "Request additional permissions", description: `${list.format(other)}.` });
  return permissions;
}
