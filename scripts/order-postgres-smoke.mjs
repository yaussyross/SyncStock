// Run with node scripts/order-postgres-smoke.mjs after CI applies migrations.
// Only the GitHub Actions PostgreSQL service is permitted, with no URL fallback.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInThisContext } from "node:vm";

const ciUrl = "postgresql://syncstock:syncstock@127.0.0.1:5432/syncstock?schema=public";
if (process.env.CI !== "true" || process.env.GITHUB_ACTIONS !== "true" ||
    process.env.POSTGRES_PRISMA_URL !== ciUrl || process.env.POSTGRES_URL_NON_POOLING !== ciUrl ||
    process.env.QBO_ENVIRONMENT !== "sandbox") {
  throw Error("Order integration tests require the disposable GitHub Actions PostgreSQL service and sandbox settings");
}
const require = createRequire(import.meta.url);
const { PrismaClient } = require("@prisma/client");
const ts = require("typescript");
const db = new PrismaClient({ datasources: { db: { url: ciUrl } } });
const userId = "order-ci-" + randomUUID();
const id = "7030405";
const where = { userId_shopifyOrderId: { userId, shopifyOrderId: id } };
const staleAt = new Date("2020-01-01T00:00:00Z");
const wait = () => {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
};
const started = wait();
const resume = wait();
let pause = false;
let creates = 0;
let lookups = 0;
let missing = true;
const receipt = { Id: "fixture-receipt", TotalAmt: "10.00", DocNumber: "SS-" + id };
const quickbooks = {
  getQboClientForUser: async uid => { assert.equal(uid, userId); return {}; },
  findSalesReceiptByDocNumber: async (_, number) => {
    assert.equal(number, receipt.DocNumber);
    lookups++;
    const snapshot = missing ? null : receipt;
    if (pause) {
      pause = false;
      started.release();
      await resume.promise;
    }
    return snapshot;
  },
  createSalesReceipt: async (_, number) => {
    assert.equal(number, receipt.DocNumber);
    creates++;
    missing = false;
    return receipt;
  },
  deleteSalesReceipt: async () => assert.fail("Unexpected deletion"),
};
async function shopifyFetch(url, init) {
  assert.equal(url, "https://fixture.myshopify.com/admin/api/2026-07/graphql.json");
  const { query, variables } = JSON.parse(init.body);
  assert.equal(variables.id, "gid://shopify/Order/" + id);
  for (const field of ["displayFinancialStatus", "cancelledAt", "totalRefundedSet", "taxesIncluded", "hasNextPage"]) {
    assert.ok(query.includes(field), "Missing " + field);
  }
  const money = amount => ({ shopMoney: { amount } });
  return Response.json({ data: { order: {
    legacyResourceId: id, name: "#7030405", currencyCode: "USD", displayFinancialStatus: "PAID",
    cancelledAt: null, taxesIncluded: false, totalRefundedSet: money("0"), totalPriceSet: money("10"),
    totalTaxSet: money("0"), totalDiscountsSet: money("0"), totalShippingPriceSet: money("0"),
    lineItems: {
      pageInfo: { hasNextPage: false },
      nodes: [{ variant: { legacyResourceId: "v1" }, title: "Test item", quantity: 1, originalUnitPriceSet: money("10") }],
    },
  } } });
}

// Execute the actual TypeScript modules. The import allowlist excludes real SDKs,
// token exchange, application database clients and all production configuration.
const modules = new Map([
  ["./db", { db }], ["./qbo", quickbooks], ["./crypto", { decrypt: x => x }],
]);
function load(name) {
  if (modules.has(name)) return modules.get(name);
  assert.ok(["./shopify", "./sync", "./reconciliation", "./quota", "./plans"].includes(name), "Unexpected dependency " + name);
  const file = "src/lib/" + name.slice(2) + ".ts";
  const js = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  runInThisContext("(function(exports,require,fetch){" + js + "\n})", { filename: file })(exports, load, shopifyFetch);
  modules.set(name, exports);
  return exports;
}
const { processOrderSync } = load("./sync");
const { fetchShopifyOrderForRetry } = load("./shopify");
async function worker() {
  const order = await fetchShopifyOrderForRetry("fixture.myshopify.com", "fixture", id);
  await processOrderSync(userId, order);
}
async function check(status, expectedQuota, expectedCreates, expectedLookups) {
  const job = await db.syncLog.findUniqueOrThrow({ where });
  const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
  assert.equal(job.status, status);
  assert.equal(job.qboInvoiceId, status === "success" ? receipt.Id : null);
  assert.equal(user.orderQuotaUsed, expectedQuota);
  assert.equal(creates, expectedCreates);
  assert.equal(lookups, expectedLookups);
}
async function reset(status, updatedAt) {
  creates = lookups = 0;
  await db.syncLog.update({ where, data: { status, updatedAt, qboInvoiceId: null, errorMessage: null } });
  await db.user.update({ where: { id: userId }, data: { orderQuotaUsed: 0 } });
}
async function race() {
  const results = await Promise.allSettled(Array.from({ length: 8 }, worker));
  for (const result of results) if (result.status === "rejected") throw result.reason;
}
let seeded = false;
try {
  await db.user.create({ data: {
    id: userId, email: userId + "@example.invalid",
    productMappings: { create: { shopifyVariantId: "v1", qboItemId: "item" } },
    syncLogs: { create: { shopifyOrderId: id, status: "pending" } },
  } });
  seeded = true;
  await race();
  await worker();
  await check("success", 1, 1, 1);
  console.log("PASS concurrent PostgreSQL claims and replay");
  await reset("processing", new Date());
  await race();
  await check("processing", 0, 0, 0);
  console.log("PASS active lease excluded");
  await reset("processing", staleAt);
  await race();
  await check("success", 1, 0, 1);
  console.log("PASS expired lease and existing receipt recovery");

  await reset("pending", new Date());
  missing = true;
  pause = true;
  const oldWorker = worker();
  try {
    await Promise.race([started.promise, oldWorker.then(() => assert.fail("First worker stopped before receipt lookup"))]);
    await db.syncLog.update({ where, data: { updatedAt: staleAt } });
    await race();
    await check("success", 1, 1, 2);
  } finally {
    resume.release();
    await oldWorker;
  }
  await check("success", 1, 1, 2);
  console.log("PASS resumed older worker cannot duplicate a receipt or alter completed work");
} finally {
  try {
    if (seeded) await db.$transaction([
      db.syncLog.deleteMany({ where: { userId } }),
      db.productMapping.deleteMany({ where: { userId } }),
      db.user.delete({ where: { id: userId } }),
    ]);
  } finally {
    await db.$disconnect();
  }
}
