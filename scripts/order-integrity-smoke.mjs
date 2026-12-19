// Node 24+: node scripts/order-integrity-smoke.mjs from the project root.
// Real handlers, reconciliation, quota checks and SDK payloads. Entirely in memory.
import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { pathToFileURL } from "node:url";

const shop = "test-fixture.myshopify.com";
const uid = "fixture-user";
const orderId = "1013";
const money = amount => ({ shopMoney: { amount: String(amount) } });
const log = () => ({
  id: "log", userId: uid, shopifyOrderId: orderId, status: "pending",
  attempts: 0, qboInvoiceId: null, updatedAt: new Date(),
});
let state;
function reset() {
  state = {
    log: log(), user: { id: uid, planTier: "trial", orderQuotaUsed: 0 },
    order: {
      name: "#1013", legacyResourceId: orderId, currencyCode: "USD",
      totalPriceSet: money(10), totalTaxSet: money(0), totalDiscountsSet: money(0),
      totalShippingPriceSet: money(0), totalRefundedSet: money(0),
      cancelledAt: null, taxesIncluded: false, displayFinancialStatus: "PAID",
      lineItems: {
        pageInfo: { hasNextPage: false },
        nodes: [{ variant: { legacyResourceId: "v1" }, title: "Item", quantity: 1,
          originalUnitPriceSet: money(10) }],
      },
    },
    deliveries: new Map(), adjustments: new Map(), queued: [],
    mappings: [{ shopifyVariantId: "v1", qboItemId: "item" }], settings: {},
    receipts: [], created: [], deleted: [], lookups: 0,
  };
}

// Evaluate the Prisma predicates used by the claim and recovery routes.
function matches(row, where) {
  return !!row && Object.entries(where).every(([key, value]) => {
    if (key === "OR") return value.some(clause => matches(row, clause));
    if (key === "userId_shopifyOrderId") return matches(row, value);
    if (value instanceof Date) return +row[key] === +value;
    if (value?.in) return value.in.includes(row[key]);
    if (value?.lt !== undefined) return row[key] < value.lt;
    return row[key] === value;
  });
}
function update(row, data) {
  for (const [key, value] of Object.entries(data)) {
    row[key] = value?.increment ? row[key] + value.increment : value;
  }
  row.updatedAt = data.updatedAt ?? new Date(Math.max(Date.now(), +row.updatedAt + 1 || 0));
  return row;
}
async function readLog({ where }) {
  return matches(state.log, where) ? structuredClone(state.log) : null;
}
globalThis.fixtureDb = {
  $transaction: queries => Promise.all(queries),
  shopifyConnection: { findUnique: async () => ({ shopDomain: shop, userId: uid, accessToken: "dummy" }) },
  qboConnection: { findUniqueOrThrow: async () => ({
    tokenExpiry: new Date(Date.now() + 3600000), realmId: "test", accessToken: "dummy", refreshToken: "dummy",
  }) },
  user: {
    findUnique: async () => structuredClone(state.user),
    update: async ({ data }) => update(state.user, data),
  },
  accountingSettings: { findUnique: async () => state.settings },
  productMapping: { findMany: async () => state.mappings },
  syncLog: {
    findUnique: readLog, findUniqueOrThrow: readLog, findFirst: readLog,
    findMany: async ({ where }) => [state.log].filter(row => matches(row, where)),
    create: async ({ data }) => state.log = { ...log(), ...data },
    update: async ({ where, data }) => {
      assert(matches(state.log, where));
      return update(state.log, data);
    },
    updateMany: async ({ where, data }) => {
      if (!matches(state.log, where)) return { count: 0 };
      update(state.log, data);
      return { count: 1 };
    },
  },
  webhookDelivery: {
    findUnique: async ({ where }) => state.deliveries.get(where.deliveryId),
    create: async ({ data }) => {
      state.deliveries.set(data.deliveryId, data);
      return data;
    },
    update: async ({ where, data }) => update(state.deliveries.get(where.deliveryId), data),
  },
  orderAdjustment: {
    upsert: async ({ create }) => state.adjustments.set(create.shopifyEventId, create),
    findFirst: async ({ where }) => [...state.adjustments.values()].find(row => matches(row, where)),
  },
};
globalThis.fixtureQueue = { add: async (...args) => state.queued.push(args) };
globalThis.fixtureQbo = {
  findSalesReceipts({ DocNumber }, cb) {
    assert.equal(DocNumber, "SS-1013");
    state.lookups++;
    const result = state.receipts.length ? { SalesReceipt: structuredClone(state.receipts) } : {};
    cb(null, { QueryResponse: result });
  },
  createSalesReceipt(payload, cb) {
    state.created.push(payload);
    const subtotal = payload.Line.reduce((sum, line) =>
      sum + (line.DetailType === "DiscountLineDetail" ? -line.Amount : line.Amount), 0);
    const tax = payload.GlobalTaxCalculation === "TaxIncluded" ? 0 : payload.TxnTaxDetail?.TotalTax ?? 0;
    const receipt = { Id: String(state.created.length), DocNumber: payload.DocNumber,
      TotalAmt: state.qboTotal ?? (subtotal + tax).toFixed(2) };
    state.receipts.push(receipt);
    if (state.lostResponse) return cb(new Error("response lost"));
    cb(null, state.noReceiptId ? { TotalAmt: receipt.TotalAmt } : receipt);
  },
  deleteSalesReceipt(receipt, cb) {
    if (state.deleteFails) return cb(new Error("rollback failed"));
    state.deleted.push(receipt.Id);
    state.receipts = state.receipts.filter(row => row.Id !== receipt.Id);
    cb(null, receipt);
  },
};
globalThis.fetch = async (url, options) => {
  assert.equal(url, "https://" + shop + "/admin/api/2026-07/graphql.json");
  const { query, variables } = JSON.parse(options.body);
  assert.equal(variables.id, "gid://shopify/Order/" + orderId);
  const order = structuredClone(state.order);
  for (const key of Object.keys(order)) if (!query.includes(key)) delete order[key];
  if (!query.includes("hasNextPage")) delete order.lineItems.pageInfo;
  return Response.json({ data: { order } });
};

const mock = new Map([
  ["./db", "export const db = globalThis.fixtureDb"],
  ["@/lib/db", "export const db = globalThis.fixtureDb"],
  ["@/lib/queue", "export const syncQueue = globalThis.fixtureQueue"],
  ["./crypto", "export const decrypt = v => v, encrypt = v => v"],
  ["intuit-oauth", "export default class OAuth {constructor(){throw Error('Unexpected token refresh')}}"],
  ["node-quickbooks", "export default class QuickBooks {constructor(){return globalThis.fixtureQbo}}"],
  ["next/server", "export const NextRequest = Request, NextResponse = Response"],
  ["@prisma/client", "export const Prisma = { PrismaClientKnownRequestError: Error }"],
]);
const root = pathToFileURL(process.cwd() + "/");
const local = path => new URL(path, root).href;
registerHooks({
  resolve(specifier, context, next) {
    if (mock.has(specifier)) {
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mock.get(specifier)) };
    }
    if (specifier.startsWith("@/")) return { shortCircuit: true, url: local("src/" + specifier.slice(2) + ".ts") };
    if (specifier.startsWith(".")) {
      return { shortCircuit: true, url: new URL(specifier + ".ts", context.parentURL).href };
    }
    if (!/^(node:|file:|crypto$)/.test(specifier)) throw Error("Unexpected import " + specifier);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.endsWith(".ts")) return next(url, context);
    const source = readFileSync(new URL(url), "utf8");
    return { shortCircuit: true, format: "module", source: stripTypeScriptTypes(source) };
  },
});
process.env.SHOPIFY_API_SECRET = "fixture-secret";
delete process.env.SHOPIFY_API_SECRET_PREVIOUS;
process.env.QBO_ENVIRONMENT = "sandbox";
process.env.SYNCSTOCK_SANDBOX = "true";
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
process.env.WORKER_SIGNING_PUBLIC_KEY_B64 = Buffer.from(
  publicKey.export({ format: "pem", type: "spki" })
).toString("base64");

const load = path => import(local("src/app/api/" + path + "/route.ts"));
const paid = await load("webhooks/shopify/orders");
const lifecycle = await load("webhooks/shopify/lifecycle");
const worker = await load("internal/process-order");
const recovery = await load("internal/recover-pending");
async function internal(route = worker) {
  const body = JSON.stringify({ userId: uid, syncLogId: "log" });
  const timestamp = String(Date.now());
  const signature = sign(null, Buffer.from(timestamp + "." + body), privateKey).toString("base64url");
  const response = await route.POST(new Request("https://fixture.invalid/", { method: "POST", body, headers: {
    "x-syncstock-worker-timestamp": timestamp, "x-syncstock-worker-signature": signature,
  } }));
  assert.equal(response.status, 200);
  return response.json();
}
async function webhook(topic = "orders/paid", delivery = "w1", valid = true) {
  const body = JSON.stringify(topic === "refunds/create"
    ? { order_id: orderId, transactions: [{ kind: "refund", status: "success", amount: "2.50", currency: "USD" }] }
    : { id: orderId, name: "#1013" });
  const hmac = createHmac("sha256", process.env.SHOPIFY_API_SECRET).update(body).digest("base64");
  const route = topic === "orders/paid" ? paid : lifecycle;
  const response = await route.POST(new Request("https://fixture.invalid/", { method: "POST", body, headers: {
    "x-shopify-shop-domain": shop, "x-shopify-topic": topic, "x-shopify-webhook-id": delivery,
    "x-shopify-event-id": "event-" + topic, "x-shopify-hmac-sha256": valid ? hmac : "bad",
  } }));
  assert.equal(response.status, valid ? 200 : 400);
  return response.json();
}

let passed = 0, failed = 0;
async function test(name, action) {
  reset();
  try { await action(); passed++; console.log("PASS", name); }
  catch (err) { failed++; console.error("FAIL", name, err.message, err.stack?.split("\n")[1]); }
}
function check(status, creates = 0, used = 0, deletes = 0) {
  assert.deepEqual([state.log.status, state.created.length, state.user.orderQuotaUsed, state.deleted.length],
    [status, creates, used, deletes]);
}
await test("paid webhook, re-delivery, second delivery and sequential worker replay", async () => {
  state.log = null;
  assert.equal((await webhook()).queued, true);
  assert.equal((await webhook()).duplicate, true);
  assert.equal((await webhook("orders/paid", "w2")).duplicate, true);
  assert.equal(state.queued.length, 1);
  await internal(); await internal();
  check("success", 1, 1);
  assert.equal(state.log.qboInvoiceId, "1");
});
await test("rejected webhook has no side effects", async () => {
  await webhook("orders/paid", "bad", false);
  assert.equal(state.deliveries.size + state.queued.length, 0);
});
await test("concurrent workers claim one order only once", async () => {
  await Promise.all([internal(), internal(), internal()]);
  check("success", 1, 1);
  assert.equal(state.lookups, 1);
});
await test("recovery ignores fresh in-flight work", async () => {
  state.log.status = "processing";
  assert.equal((await internal(recovery)).jobs.length, 0);
  await internal();
  check("processing");
});
await test("recovery finds expired claim and reuses receipt", async () => {
  state.log.status = "processing";
  state.log.updatedAt = new Date(Date.now() - 20 * 60000);
  state.receipts = [{ Id: "old", TotalAmt: 10 }];
  const jobs = (await internal(recovery)).jobs;
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].version, +state.log.updatedAt);
  await internal();
  check("success", 0, 1);
  assert.equal(state.log.qboInvoiceId, "old");
});
await test("zero new receipts after lost QuickBooks response", async () => {
  state.lostResponse = true;
  await assert.rejects(internal(), /response lost/);
  check("failed", 1);
  state.lostResponse = false;
  await internal();
  check("success", 1, 1);
});
await test("mapped shipping and discount", async () => {
  state.settings.shippingQboItemId = "shipping";
  Object.assign(state.order, { totalShippingPriceSet: money(2), totalDiscountsSet: money(3), totalPriceSet: money(9) });
  await internal(); check("success", 1, 1);
  assert.deepEqual(state.created[0].Line.map(line => line.Amount), [10, 2, 3]);
  assert.equal(state.created[0].Line.at(-1).DiscountLineDetail.PercentBased, false);
});
await test("unmapped shipping blocks posting", async () => {
  Object.assign(state.order, { totalShippingPriceSet: money(2), totalPriceSet: money(12) });
  await internal(); check("blocked_reconciliation");
});
await test("tax included in prices is not added twice", async () => {
  Object.assign(state.order, { taxesIncluded: true, totalTaxSet: money("0.80") });
  await internal(); check("success", 1, 1);
  assert.equal(state.created[0].GlobalTaxCalculation, "TaxIncluded");
});
await test("tax excluded is added once", async () => {
  Object.assign(state.order, { totalTaxSet: money("0.80"), totalPriceSet: money("10.80") });
  await internal(); check("success", 1, 1);
  assert.equal(state.created[0].GlobalTaxCalculation, "TaxExcluded");
});
for (const [name, data] of [
  ["cancelled", { cancelledAt: new Date().toISOString() }],
  ["fully refunded", { displayFinancialStatus: "REFUNDED", totalRefundedSet: money(10) }],
  ["partially refunded", { displayFinancialStatus: "PARTIALLY_REFUNDED", totalRefundedSet: money(2) }],
  ["paid but positive refund amount", { totalRefundedSet: money(1) }],
  ["financial status missing", { displayFinancialStatus: null }],
  ["missing refund data", { totalRefundedSet: null }],
  ["pending", { displayFinancialStatus: "PENDING" }],
]) {
  await test("hold " + name + " order", async () => {
    Object.assign(state.order, data);
    await internal(); check("needs_review");
    assert.equal(state.lookups, 0);
  });
}
await test("truncated line items require review", async () => {
  state.order.lineItems.pageInfo.hasNextPage = true;
  await internal(); check("needs_review");
});
for (const topic of ["refunds/create", "orders/cancelled"]) {
  await test(topic + " blocks stale order data, duplicate event recorded once", async () => {
    await webhook(topic); await webhook(topic, "w2");
    assert.equal(state.adjustments.size, 1);
    if (topic === "refunds/create") assert.equal([...state.adjustments.values()][0].amount, "2.50");
    await internal(); check("needs_review");
  });
}
await test("two existing receipts must not be picked arbitrarily", async () => {
  state.receipts = [{ Id: "a", TotalAmt: 10 }, { Id: "b", TotalAmt: 10 }];
  await internal(); check("needs_review");
});
await test("missing receipt ID blocks replay", async () => {
  state.noReceiptId = true;
  await internal(); await internal(); check("needs_review", 1);
  assert.equal(state.log.qboInvoiceId, null);
});
await test("preserve mismatched existing receipt", async () => {
  state.receipts = [{ Id: "old", TotalAmt: 99 }];
  await internal(); check("reconciliation_failed_qbo");
  assert.equal(state.log.qboInvoiceId, "old");
});
await test("roll back only a newly created mismatched receipt", async () => {
  state.qboTotal = 12;
  await internal(); check("blocked_reconciliation", 1, 0, 1);
});
await test("failed rollback keeps receipt ID and prevents duplicate processing", async () => {
  state.qboTotal = 12; state.deleteFails = true;
  await internal(); await internal(); check("reconciliation_failed_qbo", 1);
  assert.equal(state.log.qboInvoiceId, "1");
  assert.equal(state.lookups, 1);
});
await test("trial quota exhausted", async () => {
  state.user.orderQuotaUsed = 20;
  await internal(); check("skipped_quota_exceeded", 0, 20);
});
await test("unmapped product", async () => {
  state.mappings = [];
  await internal(); check("skipped_no_mapping");
});
await test("Shopify returns unrelated order", async () => {
  state.order.legacyResourceId = "another-order";
  await assert.rejects(internal(), /different order/);
  check("pending");
});
for (const name of ["shopify-billing", "reconciliation", "queue-recovery"]) {
  await test(name + " existing regression suite", () => import(local("scripts/" + name + "-smoke.ts")));
}
console.log({ passed, failed });
if (failed) process.exitCode = 1;
