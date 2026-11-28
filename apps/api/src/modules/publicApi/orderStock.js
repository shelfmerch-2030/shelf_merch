import { CatalogProduct } from '../catalog/catalogProduct.model.js';
import { InventoryTransaction } from '../catalog/inventoryTransaction.model.js';
import { logger } from '../../config/logger.js';

/**
 * Physical stock for public-API orders. Made-to-order products (almost the whole catalog) don't track
 * stock and are untouched. For physical products the decrement is atomic and guarded
 * (`available >= qty` in the same update), so concurrent orders can never oversell; every movement is
 * also written to the append-only InventoryTransaction ledger, like inventory.service does.
 */

/** Sum quantities per product for lines that might need stock. */
function qtyByProduct(items) {
  const m = new Map();
  for (const it of items) {
    const id = String(it.catalogProductId);
    m.set(id, (m.get(id) ?? 0) + Number(it.qty || 0));
  }
  return m;
}

async function giveBack(productId, qty, { reason, orderId }) {
  const after = await CatalogProduct.findOneAndUpdate(
    { _id: productId, 'inventory.mode': 'physical' },
    { $inc: { 'inventory.available': qty } },
    { returnDocument: 'after' },
  )
    .select('inventory')
    .lean();
  if (!after) return;
  await InventoryTransaction.create({
    productId,
    type: 'add',
    qty,
    availableAfter: after.inventory.available,
    reservedAfter: after.inventory.reserved ?? 0,
    reason,
    relatedOrderId: orderId ?? null,
  });
}

/**
 * Take stock for the lines of a new order. Mutates items (stockTakenQty).
 * → { errors: [{ index, code, message }] } — on any shortage nothing is taken.
 */
export async function takeStock(items, { reason }) {
  const wanted = qtyByProduct(items);
  const physical = await CatalogProduct.find({ _id: { $in: [...wanted.keys()] }, 'inventory.mode': 'physical' })
    .select('name inventory')
    .lean();
  if (!physical.length) return { errors: [] };
  // "physical" is the model default, so it does not by itself mean stock is tracked. A product tracks
  // stock once it has some on hand or any inventory history; never-stocked products stay unenforced
  // (as before), while a tracked product that ran out is correctly refused.
  const withHistory = new Set(
    (await InventoryTransaction.distinct('productId', { productId: { $in: physical.map((p) => p._id) } })).map(String),
  );
  const products = physical.filter(
    (p) => Number(p.inventory?.available ?? 0) > 0 || Number(p.inventory?.reserved ?? 0) > 0 || withHistory.has(String(p._id)),
  );
  if (!products.length) return { errors: [] };

  const taken = [];
  const errors = [];
  for (const p of products) {
    const qty = wanted.get(String(p._id));
    const after = await CatalogProduct.findOneAndUpdate(
      { _id: p._id, 'inventory.mode': 'physical', 'inventory.available': { $gte: qty } },
      { $inc: { 'inventory.available': -qty } },
      { returnDocument: 'after' },
    )
      .select('inventory')
      .lean();
    if (!after) {
      const index = items.findIndex((it) => String(it.catalogProductId) === String(p._id));
      errors.push({
        index,
        code: 'out_of_stock',
        message: `${p.name}: only ${Math.max(0, Number(p.inventory?.available ?? 0))} in stock, ${qty} requested`,
      });
      continue;
    }
    taken.push({ productId: p._id, qty, after });
  }

  if (errors.length) {
    // All or nothing: give back what this order already took.
    for (const t of taken) await giveBack(t.productId, t.qty, { reason: `${reason} (rolled back)` });
    return { errors };
  }

  for (const t of taken) {
    await InventoryTransaction.create({
      productId: t.productId,
      type: 'reduce',
      qty: t.qty,
      availableAfter: t.after.inventory.available,
      reservedAfter: t.after.inventory.reserved ?? 0,
      reason,
    });
    // Attribute the stock to the lines (first matching line carries the product's total).
    const line = items.find((it) => String(it.catalogProductId) === String(t.productId));
    if (line) line.stockTakenQty = t.qty;
  }
  return { errors: [] };
}

/** Link the ledger entries written before the order existed to the order. */
export async function attachStockToOrder(order) {
  const ids = order.items.filter((i) => i.stockTakenQty > 0).map((i) => i.catalogProductId);
  if (!ids.length) return;
  await InventoryTransaction.updateMany(
    { productId: { $in: ids }, type: 'reduce', relatedOrderId: null, reason: `API order ${order.apiRef?.externalId}` },
    { $set: { relatedOrderId: order._id } },
  ).catch(() => {});
}

/**
 * Give back the stock taken by these lines (cancel / line cancel / item replacement). Only what the
 * order actually took is returned; lines are zeroed so a second call is a no-op.
 */
export async function restoreStock(order, lines, { reason }) {
  for (const line of lines) {
    const qty = Number(line.stockTakenQty || 0);
    if (qty <= 0) continue;
    try {
      await giveBack(line.catalogProductId, qty, { reason, orderId: order._id });
      line.stockTakenQty = 0;
    } catch (err) {
      logger.error({ orderId: String(order._id), err: err?.message }, 'Restoring stock failed');
    }
  }
}
