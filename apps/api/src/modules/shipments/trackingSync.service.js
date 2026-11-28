import { logger } from '../../config/logger.js';
import { isDelhiveryConfigured, trackDelhiveryShipments } from '../../services/delhivery.service.js';
import { canTransition } from '../../services/stateMachine.service.js';
import { Shipment, SHIPMENT_EXCEPTION_STATUSES } from './shipment.model.js';
import { addShipmentEvent, recordShipmentScan } from './shipments.service.js';

/**
 * Courier tracking → shipment events. Runs on a schedule (worker), so order.shipped / order.delivered
 * fire on their own once Delhivery scans the parcel — no manual "add event" needed. Every scan is
 * recorded once (providerEventId); forward progress walks the shipment state graph in order so the
 * order moves packed → shipped → delivered exactly as when ops record events by hand.
 */

const FORWARD = ['pending', 'shipped', 'in_transit', 'out_for_delivery', 'delivered'];
const FINAL = ['delivered', 'rto', 'lost', 'damaged'];
const BATCH = 50;

/** Delhivery scan/status text → our shipment status (null: no status change, history only). */
export function mapDelhiveryScan({ status = '', type = '' }) {
  const s = String(status).toLowerCase();
  const t = String(type).toUpperCase();
  if (t === 'DL' || /^delivered/.test(s)) return 'delivered';
  if (t === 'RT' || /\brto\b|return(ed)? to origin|returned/.test(s)) return 'rto';
  if (/\blost\b/.test(s)) return 'lost';
  if (/damage/.test(s)) return 'damaged';
  if (/out for delivery|dispatched/.test(s)) return 'out_for_delivery';
  if (/picked ?up/.test(s) && t !== 'PP') return 'shipped';
  if (/in ?transit|reached|pending|forwarded|received at/.test(s) && t !== 'PP') return 'in_transit';
  return null; // manifested, pickup pending, not picked, …
}

const scanId = (awb, scan) => `${awb}|${scan.at ? scan.at.toISOString() : ''}|${scan.status}|${scan.location}`;

/** Apply one scan to a shipment. Returns the shipment's status afterwards. */
async function applyScan(shipmentId, current, scan, providerEventId) {
  const target = mapDelhiveryScan(scan);
  const note = [scan.status, scan.note].filter(Boolean).join(' — ');
  const base = { shipmentId, location: scan.location, note, at: scan.at ?? new Date() };
  const historyOnly = () => recordShipmentScan({ ...base, providerEventId }).then(() => current);

  if (!target || target === current) return historyOnly();

  if (SHIPMENT_EXCEPTION_STATUSES.includes(target)) {
    if (!canTransition('shipment', current, target)) return historyOnly();
    await addShipmentEvent({ ...base, status: target, actor: null, providerEventId });
    return target;
  }

  const from = current === 'delayed' ? FORWARD.indexOf('shipped') : FORWARD.indexOf(current);
  const to = FORWARD.indexOf(target);
  if (to <= from) return historyOnly();
  // Walk the graph: e.g. a first scan of "In Transit" on a pending shipment records shipped, then in_transit.
  let status = current;
  for (let i = from + 1; i <= to; i += 1) {
    const step = FORWARD[i];
    if (!canTransition('shipment', status, step)) continue;
    const last = i === to;
    await addShipmentEvent({ ...base, status: step, note: last ? note : `${step.replace(/_/g, ' ')} (from courier scan)`, actor: null, providerEventId: last ? providerEventId : undefined });
    status = step;
  }
  return status;
}

/** Sync one batch of shipments with their courier tracking. */
async function syncBatch(shipments) {
  const tracking = await trackDelhiveryShipments(shipments.map((s) => s.awb));
  const counts = { shipments: 0, events: 0, errors: 0 };
  for (const s of shipments) {
    const t = tracking.get(String(s.awb));
    if (!t) continue;
    counts.shipments += 1;
    const seen = new Set((s.events ?? []).map((e) => e.providerEventId).filter(Boolean));
    let current = s.status;
    for (const scan of t.scans) {
      const id = scanId(s.awb, scan);
      if (seen.has(id)) continue;
      try {
        current = await applyScan(s._id, current, scan, id);
        seen.add(id);
        counts.events += 1;
      } catch (err) {
        // e.g. QC not recorded yet: keep the scan for the next run rather than skipping it.
        counts.errors += 1;
        logger.warn({ shipmentId: String(s._id), awb: s.awb, err: err?.message }, 'Tracking scan could not be applied');
        break;
      }
    }
    await Shipment.updateOne(
      { _id: s._id, tenantId: s.tenantId },
      { $set: { providerStatus: t.status, lastSyncedAt: new Date(), ...(t.expectedDelivery ? { eta: t.expectedDelivery } : {}) } },
    );
  }
  return counts;
}

/** Scheduled job: sync open Delhivery shipments (oldest-synced first). */
export async function syncDelhiveryTracking({ maxShipments = 500 } = {}) {
  if (!isDelhiveryConfigured()) return { skipped: 'delhivery_not_configured' };
  const open = await Shipment.find({ provider: 'delhivery', awb: { $nin: ['', null] }, status: { $nin: FINAL } })
    .setOptions({ skipTenantGuard: true })
    .sort({ lastSyncedAt: 1, _id: 1 })
    .limit(maxShipments)
    .select('tenantId orderId awb status events.providerEventId')
    .lean();
  const total = { shipments: 0, events: 0, errors: 0 };
  for (let i = 0; i < open.length; i += BATCH) {
    try {
      const c = await syncBatch(open.slice(i, i + BATCH));
      total.shipments += c.shipments;
      total.events += c.events;
      total.errors += c.errors;
    } catch (err) {
      total.errors += 1;
      logger.error({ err: err?.message }, 'Delhivery tracking batch failed');
    }
  }
  return total;
}
