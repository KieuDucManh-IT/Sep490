import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { SalesOrder } from '../../src/models/sale&rental/SalesOrder.js';
import { SalesOrderDetail } from '../../src/models/sale&rental/SalesOrderDetail.js';
import { OrderShipment } from '../../src/models/sale&rental/OrderShipment.js';
import { InventoryItem } from '../../src/models/warehouse/inventory/InventoryItem.js';
import { InventoryBalance } from '../../src/models/warehouse/inventory/InventoryBalance.js';
import { InventoryReservation } from '../../src/models/warehouse/inventory/InventoryReservation.js';
import { InventoryLocation } from '../../src/models/warehouse/location/InventoryLocation.js';
import { StockMovement } from '../../src/models/warehouse/inventory/StockMovement.js';
import { Shop } from '../../src/models/shop/Shop.js';
import User from '../../src/models/system/User.js';
import Notification from '../../src/models/system/Notification.js';
import { ProductVariant } from '../../src/models/masterdata/ProductVariant.js';
import { RentalOrderItem } from '../../src/models/sale&rental/RentalOrderItem.js';
import { StockRelocation } from '../../src/models/warehouse/transfer/StockRelocation.js';
import { StockTransfer } from '../../src/models/warehouse/transfer/StockTransfer.js';
import { selectSalesInventory, assertSalesInventoryReady } from '../../src/services/sale&rental/salesInventoryService.js';
import { recordSalesDelivery, updateSalesOrderStatus, linkSalesInventory, restoreSalesReturnStock } from '../../src/services/sale&rental/salesOrderService.js';
import { computeExpectedIndividualBalances } from '../../src/services/warehouse/inventoryReconcileService.js';
import { cancelSalesOrder, withSalesShipmentCreation } from '../../src/services/sale&rental/salesCancellationService.js';
import { createOutboundShipment, updateManualShipmentStatus, processGHNWebhook } from '../../src/services/shipping/shipmentService.js';
import { getWebhookSecret } from '../../src/services/shipping/ghnConfig.js';
import { inTransaction } from '../../src/services/walletService.js';
import { checkReturnLines } from '../../src/services/sale&rental/salesReturnRules.js';
import { reserveItemsForOrder, handoverItems, returnItems } from '../../src/services/warehouse/orderStockService.js';

// In-memory persistence boundary only. Production selection, stock mutations,
// balance invariants and lifecycle services run unchanged; no database or network.
const id = value => value.toString(16).padStart(24, '0');
const ids = { order: id(1), location: id(2), variant: id(3), shop: id(4), manager: id(5), customer: id(6) };
const manager = { _id: ids.manager, Role: 'Branch Manager' };
const customer = { _id: ids.customer, Role: 'customer' };
const copy = value => value == null ? value : structuredClone(value);
let db;
let writes;
let sessions;

function matches(row, filter) {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === '$expr') throw new Error('Unexpected availability allocation in these tests');
    const actual = key.split('.').reduce((value, part) => value?.[part], row);
    if (expected && typeof expected === 'object' && !Array.isArray(expected) && !expected.toHexString) {
      return Object.entries(expected).every(([op, value]) => {
        if (op === '$in') return (Array.isArray(actual) ? actual : [actual]).some(entry =>
          value.some(candidate => String(candidate) === String(entry)));
        if (op === '$nin') return !value.includes(actual);
        if (op === '$ne') return actual !== value;
        if (op === '$gte') return actual >= value;
        if (op === '$type') return typeof actual === value;
        if (op === '$exists') return (actual !== undefined) === value;
        throw new Error(`Unsupported test filter ${op}`);
      });
    }
    return expected == null ? actual == null : String(actual) === String(expected);
  });
}

function query(read) {
  return {
    session() { return this; }, select() { return this; }, populate() { return this; },
    sort() { return this; }, limit() { return this; }, lean() { return this; },
    distinct(field) { return query(() => [...new Set(read().flatMap(row => row[field] || []))]); },
    then(resolve, reject) { return Promise.resolve().then(() => copy(read())).then(resolve, reject); },
    catch(reject) { return this.then(value => value, reject); },
  };
}

function bind(Model, collection) {
  const read = filter => db[collection].filter(row => matches(row, filter));
  mock.method(Model, 'find', (filter = {}) => query(() => read(filter)));
  mock.method(Model, 'findOne', (filter = {}) => query(() => read(filter)[0] || null));
  mock.method(Model, 'findById', key => query(() => read({ _id: key })[0] || null));
  mock.method(Model, 'exists', filter => query(() => read(filter)[0] ? { _id: read(filter)[0]._id } : null));
  const update = (filter, changes, options = {}, many = false) => {
    writes.push({ collection, filter: copy(filter), changes: copy(changes), session: options.session });
    if (options.session) assert.equal(options.session.active, true, 'write must stay inside transaction');
    const rows = many ? read(filter) : read(filter).slice(0, 1);
    for (const row of rows) {
      Object.assign(row, copy(changes.$set || {}));
      for (const [key, amount] of Object.entries(changes.$inc || {})) row[key] = (row[key] || 0) + amount;
    }
    return rows;
  };
  mock.method(Model, 'updateOne', async (filter, changes, options) => ({ matchedCount: update(filter, changes, options).length }));
  mock.method(Model, 'updateMany', async (filter, changes, options) => ({ matchedCount: update(filter, changes, options, true).length }));
  mock.method(Model, 'findOneAndUpdate', async (filter, changes, options) => copy(update(filter, changes, options)[0] || null));
  mock.method(Model, 'findByIdAndUpdate', async (key, changes, options) => copy(update({ _id: key }, changes, options)[0] || null));
  mock.method(Model, 'insertMany', async (rows, options) => {
    assert.equal(options?.session?.active, true);
    writes.push({ collection, session: options.session });
    db[collection].push(...copy(rows).map((row, index) => ({ _id: id(1000 + db[collection].length + index), ...row })));
    return copy(rows);
  });
}

const order = () => copy(db.orders[0]);
const assignments = () => [
  { detailId: id(11), itemCodes: ['ITEM-C'] },
  { detailId: id(12), itemCodes: ['ITEM-B'] },
];
const select = (input = assignments(), user = manager) =>
  inTransaction(session => selectSalesInventory(user, order(), input, session));
const delivery = () => recordSalesDelivery({
  orderId: ids.order, orderType: 'sale', shipmentType: 'outbound', codAmount: 200, createdBy: ids.manager,
}, new Date('2026-12-01T01:00:00Z'));
const cancel = () => cancelSalesOrder({ orderId: ids.order, user: customer, cancelReason: 'Test only' });
const complete = () => updateSalesOrderStatus({ orderId: ids.order, orderStatus: 'completed', user: manager });

beforeEach(() => {
  db = {
    orders: [{ _id: ids.order, locationId: ids.location, customerId: ids.customer, createdBy: ids.customer,
      orderStatus: 'processing', paymentMethod: 'cod', paymentStatus: 'unpaid', paidAmount: 0,
      totalAmount: 200, refundedAmount: 0, packingVideo: { publicId: 'test-video' } }],
    details: [11, 12].map(value => ({ _id: id(value), salesOrderId: ids.order, variantId: ids.variant,
      quantity: 1, reservedItemIds: [], itemIds: [] })),
    items: ['A', 'B', 'C'].map((code, index) => ({ _id: id(21 + index), itemCode: `ITEM-${code}`,
      variantId: ids.variant, locationId: ids.location, storageId: null, status: 'available' })),
    reservations: [{ _id: id(31), orderId: ids.order, orderType: 'sale', locationId: ids.location,
      variantId: ids.variant, quantity: 2, status: 'active' }],
    balances: [{ _id: id(41), locationId: ids.location, storageId: null, variantId: ids.variant,
      quantityOnHand: 3, quantityReserved: 2, quantityUnavailable: 0, quantityRenting: 0 }],
    locations: [{ _id: ids.location, shopId: ids.shop, type: 'store', status: 'active' }],
    shops: [{ _id: ids.shop, managerId: ids.manager }],
    shipments: [], movements: [], users: [],
  };
  writes = [];
  sessions = [];
  for (const [Model, name] of [[SalesOrder, 'orders'], [SalesOrderDetail, 'details'], [OrderShipment, 'shipments'],
    [InventoryItem, 'items'], [InventoryBalance, 'balances'], [InventoryReservation, 'reservations'],
    [InventoryLocation, 'locations'], [Shop, 'shops'], [StockMovement, 'movements'], [User, 'users']]) bind(Model, name);
  mock.method(Notification, 'create', async value => value);
  mock.method(globalThis, 'fetch', async () => { throw new Error('Network is forbidden in inventory tests'); });
  mock.method(mongoose, 'connect', async () => { throw new Error('Real database is forbidden'); });
  mock.method(mongoose, 'startSession', async () => {
    let snapshot;
    const session = {
      active: false,
      startTransaction() { snapshot = copy(db); this.active = true; },
      async commitTransaction() { this.active = false; },
      async abortTransaction() { db = snapshot; this.active = false; },
      async endSession() {},
      async withTransaction(fn) {
        this.startTransaction();
        try { const value = await fn(); await this.commitTransaction(); return value; }
        catch (error) { await this.abortTransaction(); throw error; }
      },
    };
    sessions.push(session);
    return session;
  });
});
afterEach(async () => { await new Promise(resolve => setImmediate(resolve)); mock.restoreAll(); });

test('unpaid COD selects exact items without reserving quantities twice; repeat is idempotent', async () => {
  assert.deepEqual(await select(), { alreadySelected: false });
  assert.equal(db.balances[0].quantityReserved, 2);
  assert.equal(db.balances[0].quantityOnHand, 3);
  assert.deepEqual(db.details.map(row => row.reservedItemIds), [[id(23)], [id(22)]]);
  assert.deepEqual(db.items.map(row => row.status), ['available', 'reserved', 'reserved']);
  const before = copy(db);
  assert.deepEqual(await select(), { alreadySelected: true });
  assert.deepEqual(db, before);
  assert.ok(writes.every(write => write.session === sessions[0]));
});

test('API service entry checks scope and runs assignment in its transaction', async () => {
  await linkSalesInventory(manager, ids.order, assignments());
  assert.deepEqual(db.details.map(row => row.reservedItemIds), [[id(23)], [id(22)]]);
  assert.equal(db.balances[0].quantityReserved, 2);
  await assert.rejects(linkSalesInventory({ ...manager, _id: id(999) }, ids.order, assignments()), { status: 403 });
});

for (const [label, change, status] of [
  ['duplicate item codes across lines', rows => { rows[1].itemCodes = [' ITEM-C ']; }, 400],
  ['duplicate detail', rows => { rows[1].detailId = rows[0].detailId; }, 400],
  ['foreign detail', rows => { rows[0].detailId = id(999); }, 400],
  ['missing line', rows => { rows.pop(); }, 400],
  ['missing item', rows => { rows[0].itemCodes = []; }, 400],
  ['extra item', rows => { rows[0].itemCodes.push('ITEM-A'); }, 400],
  ['unknown code', rows => { rows[0].itemCodes = ['UNKNOWN']; }, 400],
  ['empty code', rows => { rows[0].itemCodes = [' ']; }, 400],
  ['non-string code', rows => { rows[0].itemCodes = [null]; }, 400],
]) test(`rejects ${label} atomically`, async () => {
  const input = assignments(); change(input);
  const before = copy(db);
  await assert.rejects(select(input), { status });
  assert.deepEqual(db, before);
});

for (const role of ['customer', 'admin', 'branchstaff', 'owner']) test(`rejects role ${role}`, async () => {
  await assert.rejects(select(assignments(), { ...manager, Role: role }), { status: 403 });
});
test('rejects manager of another branch', async () => {
  await assert.rejects(select(assignments(), { ...manager, _id: id(999) }), { status: 403 });
});

for (const [field, value, status] of [
  ['locationId', id(999), 400], ['variantId', id(999), 400], ['storageId', id(999), 400],
  ['status', 'sold', 409], ['status', 'renting', 409], ['status', 'reserved', 409], ['status', 'unavailable', 409],
]) test(`rejects item ${field}=${value}`, async () => {
  db.items[2][field] = value;
  const before = copy(db);
  await assert.rejects(select(), { status });
  assert.deepEqual(db, before);
});

for (const state of ['shipped', 'completed', 'cancelled']) test(`cannot select on ${state} order`, async () => {
  db.orders[0].orderStatus = state;
  await assert.rejects(select(), { status: 409 });
});
test('cannot select while carrier creation or outbound shipment is active', async () => {
  db.orders[0].outboundCreationPending = true;
  await assert.rejects(select(), { status: 409 });
  db.orders[0].outboundCreationPending = false;
  db.shipments.push({ orderId: ids.order, orderType: 'sale', shipmentType: 'outbound', shipmentStatus: 'preparing' });
  await assert.rejects(select(), { status: 409 });
});
test('cannot replace previously confirmed items', async () => {
  await select();
  const before = copy(db);
  const changed = assignments(); changed[0].itemCodes = ['ITEM-A'];
  await assert.rejects(select(changed), { status: 409 });
  assert.deepEqual(db, before);
});
test('quantity reservation mismatch blocks selection', async () => {
  db.reservations[0].quantity = 1;
  await assert.rejects(select(), { status: 409 });
});
test('competing item update rolls back every selection write', async () => {
  const before = copy(db);
  const original = InventoryItem.updateOne;
  mock.method(InventoryItem, 'updateOne', (filter, update, options) =>
    filter._id === id(23) ? Promise.resolve({ matchedCount: 0 }) : original(filter, update, options));
  await assert.rejects(select(), { statusCode: 409 });
  assert.deepEqual(db, before);
});

test('missing selection blocks carrier creation before network and blocks manual completion', async () => {
  // Scope helper accepts the order owner here; inventory gate must still block the call.
  await assert.rejects(createOutboundShipment(customer, { orderType: 'sale', orderId: ids.order }), { status: 409 });
  const before = copy(db);
  await assert.rejects(complete(), { status: 409 });
  assert.deepEqual(db, before);
  await assert.rejects(delivery(), { status: 409 });
  assert.deepEqual(db, before);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});
test('missing selection blocks manual dispatch of an existing shipment', async () => {
  db.shipments.push({ _id: id(61), orderId: ids.order, orderType: 'sale', shipmentType: 'outbound', shipmentStatus: 'preparing' });
  await assert.rejects(updateManualShipmentStatus(customer, id(61), 'shipped'), { status: 409 });
  assert.equal(db.shipments[0].shipmentStatus, 'preparing');
});
test('failed local validation releases carrier claim and never invokes provider', async () => {
  const provider = mock.fn(async () => { throw new Error('must not call provider'); });
  await assert.rejects(withSalesShipmentCreation(ids.order, provider, () => assertSalesInventoryReady(order())), { status: 409 });
  assert.equal(provider.mock.callCount(), 0);
  assert.equal(db.orders[0].outboundCreationPending, false);
});

for (const finish of [delivery, complete]) test(`${finish.name} sells selected items once, retaining exact return line mapping`, async () => {
  await select();
  await finish();
  assert.equal(db.orders[0].orderStatus, 'completed');
  assert.equal(db.orders[0].paymentStatus, 'paid');
  assert.deepEqual(db.items.map(row => row.status), ['available', 'sold', 'sold']);
  assert.deepEqual(db.details.map(row => row.itemIds), [[id(23)], [id(22)]]);
  assert.deepEqual(db.details.map(row => row.reservedItemIds), [[], []]);
  assert.equal(db.reservations[0].status, 'consumed');
  assert.equal(db.balances[0].quantityOnHand, 1);
  assert.equal(db.balances[0].quantityReserved, 0);
  assert.deepEqual(db.movements.map(row => row.itemId).sort(), [id(22), id(23)]);
  const before = copy(db);
  await delivery(); await complete();
  assert.deepEqual(db, before);
  const lines = [{ salesOrderDetailId: id(11), itemIds: [id(23)], quantityReturned: 1 }];
  assert.equal(checkReturnLines(lines, {
    detailById: new Map(db.details.map(row => [row._id, row])),
    itemById: new Map(db.items.map(row => [row._id, row])),
  }), lines);
});
test('completion rolls back order, movements, reservation and balance on write failure', async () => {
  await select();
  const before = copy(db);
  mock.method(StockMovement, 'insertMany', async () => { throw new Error('simulated storage failure'); });
  await assert.rejects(delivery(), /simulated storage failure/);
  assert.deepEqual(db, before);
});
test('duplicate GHN delivered webhook uses the same selected stock and never calls carrier APIs', async () => {
  await select();
  db.shipments.push({ _id: id(61), orderId: ids.order, orderType: 'sale', shipmentType: 'outbound',
    shipmentStatus: 'shipped', trackingCode: 'TEST-ONLY-NOT-A-REAL-SHIPMENT', statusHistory: [],
    codAmount: 200, createdBy: ids.manager });
  // Plain mocked shipment has no save(): exercise the existing updateOne fallback.
  const payload = { order_code: 'TEST-ONLY-NOT-A-REAL-SHIPMENT', status: 'delivered' };
  assert.equal((await processGHNWebhook(payload, getWebhookSecret())).success, true);
  assert.equal(db.orders[0].orderStatus, 'completed');
  assert.equal(db.shipments[0].shipmentStatus, 'delivered');
  assert.deepEqual(db.items.map(row => row.status), ['available', 'sold', 'sold']);
  const before = copy(db);
  assert.equal((await processGHNWebhook(payload, getWebhookSecret())).success, true);
  assert.deepEqual(db, before);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});
test('corrupt repeated item IDs and changed physical status block delivery', async () => {
  await select();
  db.details[1].reservedItemIds = [id(23)];
  await assert.rejects(delivery(), { status: 409 });
  db.details[1].reservedItemIds = [id(22)];
  db.items[2].status = 'unavailable';
  await assert.rejects(delivery(), { status: 409 });
});

for (const selected of [false, true]) test(`cancellation releases quantity and items in one transaction (selected=${selected})`, async () => {
  if (selected) await select();
  const start = writes.length;
  await cancel();
  assert.equal(db.orders[0].orderStatus, 'cancelled');
  assert.deepEqual(db.items.map(row => row.status), ['available', 'available', 'available']);
  assert.deepEqual(db.details.map(row => row.reservedItemIds), [[], []]);
  assert.equal(db.balances[0].quantityOnHand, 3);
  assert.equal(db.balances[0].quantityReserved, 0);
  assert.equal(db.reservations[0].status, 'released');
  assert.ok(writes.slice(start).every(write => write.session === sessions.at(-1)));
  const before = copy(db);
  await assert.rejects(cancel(), { status: 409 });
  assert.deepEqual(db, before);
});
test('cancellation rollback restores selected items if releasing balance fails', async () => {
  await select();
  db.balances[0].quantityReserved = 0;
  const before = copy(db);
  await assert.rejects(cancel(), { status: 409 });
  assert.deepEqual(db, before);
});
test('cannot cancel when shipment creation is pending, after outbound creation or after sale', async () => {
  await select();
  db.orders[0].outboundCreationPending = true;
  await assert.rejects(cancel(), { status: 409 });
  db.orders[0].outboundCreationPending = false;
  db.shipments.push({ orderId: ids.order, orderType: 'sale', shipmentType: 'outbound' });
  await assert.rejects(cancel(), { status: 409 });
  db.shipments = [];
  await delivery();
  await assert.rejects(cancel(), { status: 409 });
});
test('shared rental reservation, handover and inspection keep their balance semantics', async () => {
  db.balances[0].quantityReserved = 1;
  await inTransaction(async session => {
    const item = copy(db.items[0]);
    await reserveItemsForOrder([item], session);
    assert.equal(db.balances[0].quantityReserved, 1);
    await handoverItems({ locationId: ids.location, items: [item], reservedByVariant: new Map([[ids.variant, 1]]) }, session);
    assert.equal(db.balances[0].quantityOnHand, 2);
    assert.equal(db.balances[0].quantityReserved, 0);
    assert.equal(db.balances[0].quantityRenting, 1);
    await returnItems([{ item, inspectionResult: 'needs_service' }], session);
    assert.equal(db.balances[0].quantityOnHand, 3);
    assert.equal(db.balances[0].quantityUnavailable, 1);
    assert.equal(db.balances[0].quantityRenting, 0);
  });
});

test('sales return inspection restores only sold selections, separating intact and damaged items', async () => {
  await select();
  await delivery();
  const lines = db.details.map((detail, index) => ({
    salesOrderDetailId: detail._id, quantityReturned: 1, itemIds: detail.itemIds,
    inspectionResults: [{ itemId: detail.itemIds[0], result: index === 0 ? 'ok' : 'needs_service',
      baseAmount: 100, damageFee: index === 0 ? 0 : 25, refundAmount: index === 0 ? 100 : 75 }],
  }));
  await inTransaction(session => restoreSalesReturnStock(order(), copy(db.details), id(99), manager, session, lines));
  assert.deepEqual(db.items.map(row => row.status), ['available', 'unavailable', 'available']);
  assert.equal(db.balances[0].quantityOnHand, 3);
  assert.equal(db.balances[0].quantityUnavailable, 1);
  assert.equal(db.balances[0].quantityReserved, 0);
  assert.deepEqual(db.movements.filter(row => row.movementType === 'sales_return').map(row => row.itemId).sort(), [id(22), id(23)]);
  await assert.rejects(inTransaction(session => restoreSalesReturnStock(order(), copy(db.details), id(99), manager, session, lines)), { status: 409 });
});

test('stock reconciliation recognizes sale holds without double counting reserved quantity', async () => {
  await select();
  mock.method(ProductVariant, 'find', () => query(() => [{ _id: ids.variant }]));
  mock.method(StockRelocation, 'find', () => query(() => []));
  mock.method(StockTransfer, 'find', () => query(() => []));
  mock.method(RentalOrderItem, 'find', () => query(() => []));
  mock.method(InventoryItem, 'aggregate', () => query(() => [
    { _id: { locationId: ids.location, storageId: null, variantId: ids.variant, status: 'available' }, count: 1 },
    { _id: { locationId: ids.location, storageId: null, variantId: ids.variant, status: 'reserved' }, count: 2 },
  ]));
  const result = await computeExpectedIndividualBalances({ variantIds: [ids.variant], locationIds: [ids.location] });
  assert.deepEqual(result.orphanReservedItemIds, []);
  const balance = [...result.expected.values()][0];
  assert.equal(balance.quantityOnHand, 3);
  assert.equal(balance.quantityReserved, 2);
  db.orders[0].orderStatus = 'cancelled'; // Simulated corrupt legacy references must still be reported.
  const orphaned = await computeExpectedIndividualBalances({ variantIds: [ids.variant] });
  assert.deepEqual(orphaned.orphanReservedItemIds.sort(), [id(22), id(23)]);
});
