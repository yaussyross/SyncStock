import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const src = readFileSync("src/app/api/shopify/embedded/status/route.ts", "utf8")
  .replace(/^import .*;$/gm, "")
  .replace(/^export /gm, "");

const user = { id: "test-user", planTier: "trial", orderQuotaUsed: 0 };
const fakeError = Object.assign(new Error("fixture-private"), {
  authResponse: { token: { access_token: "fixture-access", refresh_token: "fixture-refresh" } },
  response: { config: { headers: { Authorization: "fixture-header" } } },
});
const merchant = { id: "store", shopDomain: "example.myshopify.com" };
const conn = { id: "link", realmId: "test-only", grantVersion: 1 };
for (const [signedIn, billingFails, oauthFails, connected] of [
  [false, false, false, false], [true, false, false, true],
  [true, true, false, true], [true, false, true, true],
  [true, true, true, true], [true, false, false, false],
]) {
  const lines = [];
  const log = (...args) => lines.push(args);
  const ctx = {
    console: { warn: log, log, info: log, error: log, debug: log },
    NextResponse: { json: (body, opts) => ({ body, status: opts?.status ?? 200 }) },
    getCurrentUser: async () => signedIn ? user : null,
    refreshShopifyBillingForUser: async () => { if (billingFails) throw fakeError; },
    getQboClientForUser: async () => { if (oauthFails) throw fakeError; },
    PLAN_LIMITS: { trial: 20 }, PLAN_LABELS: { trial: "Trial" },
    db: {
      user: { findUnique: async () => user },
      shopifyConnection: { findUnique: async () => merchant },
      qboConnection: { findUnique: async () => connected ? conn : null },
      syncLog: { findMany: async () => [] },
      productMapping: { count: async () => 0 }, orderAdjustment: { count: async () => 0 },
    },
  };
  const result = await runInNewContext(src + "\nGET()", ctx);
  assert.equal(result.status, signedIn ? 200 : 401);
  if (signedIn) {
    assert.equal(result.body.quickbooks.connected, connected && !oauthFails);
    assert.equal(result.body.quickbooks.requiresReconnect, oauthFails);
  }
  const expected = [];
  if (billingFails) expected.push(["[embedded billing] Could not refresh Shopify billing state"]);
  if (oauthFails) expected.push(["[embedded qbo] QuickBooks authorization requires reconnect"]);
  assert.deepEqual(lines, expected);
  assert.doesNotMatch(JSON.stringify(result), /fixture-/);
}
console.log("Passed six isolated embedded status logging cases.");
