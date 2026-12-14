import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CatalogProduct } from '../src/modules/catalog/catalogProduct.model.js';
import { Category } from '../src/modules/catalog/category.model.js';
import {
  getCollectionProductPickerForCaller,
  listPickerProductsForCaller,
  prepareCollectionProductPicker,
  prepareCollectionProductPickerForCaller,
  stagePickerSelectionForCaller,
} from '../src/modules/mcp/collectionPicker.js';
import { Shop } from '../src/modules/shops/shop.model.js';
import { makeTenant, makeUser } from './helpers.js';
import { clearTestDb, connectTestDb, disconnectTestDb } from './setup.js';

// Snapshot of eligible production SKU membership from the category audit on 2026-12-14.
const groups = JSON.parse(readFileSync(new URL('./fixtures/category-picker-audit.json', import.meta.url), 'utf8'));
const auditedSkus = (scopes) => groups.filter(group => scopes.includes(group.accessoriesScope)).flatMap(group => group.skus).sort();
const legacySkus = auditedSkus(['taxonomy', 'legacy-only']);
const canonicalSkus = auditedSkus(['taxonomy']);
const apparelId = '6a2cd92e027969e09d57bca4';
const accessoriesId = '6abcb9c3eedd724a52beaeb7';
const bagsId = '6a2cd92e027969e09d57bca6';
const officeId = '6a2cd92e027969e09d57bca7';
const technologyId = '6a2cd92e027969e09d57bca8';
const roots = [
  { _id: apparelId, name: 'Apparel', slug: 'apparel' },
  { _id: bagsId, name: 'Bags', slug: 'bags' },
  { _id: '6a2cd92e027969e09d57bca5', name: 'Drinkware', slug: 'drinkware' },
  { _id: officeId, name: 'Office', slug: 'office' },
  { _id: technologyId, name: 'Technology', slug: 'technology' },
];

let caller;
let tenant;
let admin;
let shop;

beforeAll(connectTestDb);
afterAll(disconnectTestDb);

beforeEach(async () => {
  await clearTestDb();
  tenant = await makeTenant({ slug: 'picker-category-compatibility' });
  admin = await makeUser(tenant, 'company_admin', 'tenant');
  shop = await Shop.create({ tenantId: tenant._id, name: 'Picker Store', slug: 'picker-store', status: 'live' });
  caller = { authInfo: { extra: { tenantId: tenant._id, userId: admin.user._id } } };
  await Category.insertMany(roots);
  await CatalogProduct.insertMany(groups.flatMap(({ skus, accessoriesScope, ...fields }) => skus.map(sku => ({
    ...fields, sku, name: sku, basePriceInr: 500, status: 'active', source: { provider: 'shopify' },
  }))));
});

// Create the projected tree only in the test replica set.
async function restoreBagsTree() {
  await Category.insertMany([
    { _id: accessoriesId, name: 'Accessories', slug: 'accessories' },
    { _id: '6abcb9c4eedd724a52beaebf', name: 'Backpacks', slug: 'backpacks', parentId: bagsId, depth: 2 },
    { _id: '6abcb9c4eedd724a52beaec1', name: 'Laptop Bags', slug: 'laptop-bags', parentId: bagsId, depth: 2 },
    { _id: '6abcb9c4eedd724a52beaec0', name: 'Tote Bags', slug: 'tote-bags', parentId: bagsId, depth: 2 },
  ]);
  await Category.updateOne({ _id: bagsId }, { $set: { parentId: accessoriesId, depth: 1 } });
}

function open(categories, categoryIds) {
  return prepareCollectionProductPickerForCaller(caller, {
    categories, ...(categoryIds && { categoryIds }), shopId: String(shop._id), name: 'Audited collection',
  });
}

async function expectPages(ticket, expectedSkus) {
  expect(ticket.matchCount).toBe(expectedSkus.length);
  const pages = Math.ceil(expectedSkus.length / 24);
  const returned = [];
  for (let page = 1; page <= pages; page += 1) {
    const result = await listPickerProductsForCaller(caller, { ticketId: ticket.ticketId, page });
    expect(result.pagination).toMatchObject({ page, limit: 24, total: expectedSkus.length, totalPages: pages });
    returned.push(...result.items.map(item => item.name));
  }
  expect(returned).toEqual(expectedSkus);
}

async function stage(ticket, sku) {
  const product = await CatalogProduct.findOne({ sku }).select('_id').lean();
  return stagePickerSelectionForCaller(caller, { ticketId: ticket.ticketId, catalogProductIds: [String(product._id)] });
}

describe('standalone Accessories picker compatibility', () => {
  it('keeps all 181 audited legacy SKUs while an explicit Accessories ID returns the audited 68', async () => {
    expect(legacySkus).toHaveLength(181);
    expect(canonicalSkus).toHaveLength(68);
    const oldTicket = await open(['Accessories']);
    await expectPages(oldTicket, legacySkus);

    await restoreBagsTree();
    await expectPages(oldTicket, legacySkus);
    const nameOnly = await open(['  aCcEsSoRiEs  ']);
    const exactId = await open(['Accessories'], [accessoriesId]);
    await expectPages(nameOnly, legacySkus);
    await expectPages(exactId, canonicalSkus);
    for (const ticket of [nameOnly, exactId]) {
      await expect(getCollectionProductPickerForCaller(caller, { ticketId: ticket.ticketId }))
        .resolves.toMatchObject({ matchCount: ticket.matchCount });
    }

    const technologySku = groups.find(group => group.category === 'Technology').skus[0];
    await expect(stage(nameOnly, technologySku)).resolves.toMatchObject({ status: 'ready' });
    await expect(stage(exactId, technologySku)).rejects.toMatchObject({ code: 'PRODUCT_NOT_IN_PICKER' });
    await expect(stage(exactId, 'ANT-SECUREX-1199')).resolves.toMatchObject({ status: 'ready' });
    await expect(stage(nameOnly, 'APOV-1001')).rejects.toMatchObject({ code: 'PRODUCT_NOT_IN_PICKER' });
  });

  it('keeps full paths, IDs in the category list, and internal picker preparation in the taxonomy', async () => {
    await restoreBagsTree();
    const bagsSkus = groups.filter(group => group.subcategory === 'Bags').flatMap(group => group.skus).sort();
    await expectPages(await open(['Accessories > Bags']), bagsSkus);
    await expectPages(await open([accessoriesId]), canonicalSkus);
    await expectPages(await open(['Accessories', 'Accessories > Bags']), canonicalSkus);
    await expectPages(await open(['Accessories', bagsId]), canonicalSkus);
    const internalPicker = await prepareCollectionProductPicker({
      tenantId: tenant._id, actorUserId: admin.user._id,
      input: { categories: ['Accessories'], shopId: String(shop._id) },
    });
    await expectPages(internalPicker, canonicalSkus);
  });

  it('leaves other bare-name behavior and named unions intact', async () => {
    const counts = { Apparel: 19, Bags: 0, Drinkware: 0, Stationery: 26, Office: 2, Technology: 100 };
    for (const [category, matchCount] of Object.entries(counts)) {
      await expect(open([category])).resolves.toMatchObject({ matchCount });
    }
    await restoreBagsTree();
    for (const [category, matchCount] of Object.entries({ ...counts, Bags: 12 })) {
      await expect(open([category])).resolves.toMatchObject({ matchCount });
    }
    await expect(open(['Accessories', 'Technology'])).resolves.toMatchObject({ matchCount: 181 });
    await expect(open(['Accessories', 'Apparel'])).resolves.toMatchObject({ matchCount: 200 });
  });

  it('rejects unknown IDs, unknown paths, and ambiguous names before selecting any products', async () => {
    await restoreBagsTree();
    const unknownId = 'f'.repeat(24);
    await expect(open(['Accessories'], [unknownId])).rejects.toThrow(/no longer available/);
    await expect(open(['Accessories', unknownId])).rejects.toThrow(/no longer available/);
    await expect(open(['Accessories', 'Accessories > Missing'])).rejects.toThrow(/no longer available/);
    await Category.create({ name: 'Apparel', slug: 'apparel', parentId: apparelId, depth: 1 });
    await expect(open(['Accessories', 'Apparel'])).rejects.toThrow(/choose its full category path/i);
    await Category.create({ name: 'Accessories', slug: 'accessories', parentId: officeId, depth: 1 });
    await expect(open(['Accessories'])).rejects.toThrow(/choose its full category path/i);
    await expectPages(await open(['Accessories'], [accessoriesId]), canonicalSkus);
  });
});
