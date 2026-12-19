// Run with Node 22.18+ or 24: node scripts/qbo-consent-smoke.mjs
// Execute the embedded callback with isolated dependencies and no network or database access.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

const route = new URL("../src/app/api/auth/qbo/callback/route.ts", import.meta.url).href;
const home = "https://admin.shopify.com/store/review-test/apps/syncstock-productionn";
const domain = "review-test.myshopify.com";
let shopDomain = domain;
let tokenExchanges = 0;
let writes = 0;
let tokenResult = "ok";
Object.assign(process.env, {
  NEXTAUTH_SECRET: "isolated-test", APP_URL: "https://example.invalid", SHOPIFY_APP_HANDLE: "",
  SYNCSTOCK_SANDBOX: "true", SANDBOX_QBO_REALM_ID: "test-company", QBO_ENVIRONMENT: "sandbox",
});
globalThis.qboTest = {
  verify(state, key, options) {
    assert.equal(key, "isolated-test");
    assert.equal(options.issuer, "syncstock-qbo-embedded");
    if (state !== "test-state") throw new Error("Invalid test state");
    return { userId: "test", shopDomain: domain, embedded: true };
  },
  db: {
    user: { findUnique: async () => ({ id: "test" }) },
    shopifyConnection: { findUnique: async () => ({ shopDomain }) },
    qboConnection: { upsert: async () => { writes++; } },
  },
  OAuthClient: class {
    async createToken() {
      tokenExchanges++;
      if (tokenResult === "rejected") throw new Error("Sensitive provider detail");
      if (tokenResult === "partial") return { getJson: () => ({ expires_in: 3600 }) };
      return { getJson: () => ({ access_token: "a", refresh_token: "r", expires_in: 3600 }) };
    }
  },
};
const stubs = new Map([
  ["next/server", `export class NextRequest {}
    export const NextResponse = { json: Response.json, redirect: url => {
      const res = new Response(null, { status: 307, headers: { location: String(url) } });
      res.cookies = { delete() {} };
      return res;
    }};`],
  ["intuit-oauth", "export default globalThis.qboTest.OAuthClient"],
  ["jsonwebtoken", "export default { verify: globalThis.qboTest.verify }"],
  ["@/lib/db", "export const db = globalThis.qboTest.db"],
  ["@/lib/crypto", "export const encrypt = () => 'test-only'"],
  ["@/lib/session", "export const getCurrentUser = async () => null"],
]);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL !== route) return nextResolve(specifier, context);
    assert.ok(stubs.has(specifier), "Unexpected callback dependency: " + specifier);
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(stubs.get(specifier)) };
  },
});
const { GET } = await import(route);
hooks.deregister();
function run(query) {
  const nextUrl = new URL("https://example.invalid/api/auth/qbo/callback?" + query);
  return GET({ nextUrl, url: nextUrl.href, cookies: { get: () => undefined } });
}
assert.equal((await run("error=access_denied")).status, 400);
assert.equal((await run("state=invalid&error=access_denied")).status, 400);
shopDomain = "different.myshopify.com";
assert.equal((await run("state=test-state&error=access_denied")).status, 403);
shopDomain = domain;
for (const [query, result] of [
  ["error=access_denied&error_description=private", "cancelled"],
  ["error=access_denied&code=ignore&realmId=test-company", "cancelled"],
  ["error=invalid_scope", "incomplete"],
  ["code=missing-company", "incomplete"],
  ["realmId=test-company", "incomplete"],
]) {
  const res = await run("state=test-state&" + query);
  assert.equal(res.status, 307, query);
  assert.equal(res.headers.get("location"), home + "?syncstock_qbo=" + result);
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.equal(res.headers.get("cache-control"), "no-store");
}
assert.equal((await run("state=test-state&code=ok&realmId=other")).status, 403);
// A declined connection must also be safe when the optional sandbox guard is off.
delete process.env.SYNCSTOCK_SANDBOX;
const declined = await run("state=test-state&error=access_denied&error_description=private");
assert.equal(declined.headers.get("location"), home + "?syncstock_qbo=cancelled");
assert.equal(declined.status, 307);
const missing = await run("state=test-state");
assert.equal(missing.headers.get("location"), home + "?syncstock_qbo=incomplete");
assert.equal(missing.status, 307);
assert.equal(tokenExchanges, 0);
assert.equal(writes, 0);
for (tokenResult of ["rejected", "partial"]) {
  const failure = await run("state=test-state&code=bad&realmId=test-company");
  assert.equal(failure.status, 307);
  assert.equal(failure.headers.get("location"), home + "?syncstock_qbo=exchange");
  assert.equal(failure.headers.get("referrer-policy"), "no-referrer");
  assert.equal(failure.headers.get("cache-control"), "no-store");
  assert.equal(writes, 0);
}
tokenResult = "ok";
const success = await run("state=test-state&code=ok&realmId=test-company");
assert.equal(success.headers.get("location"), home);
assert.equal(tokenExchanges, 3);
assert.equal(success.headers.get("referrer-policy"), "no-referrer");
assert.equal(success.headers.get("cache-control"), "no-store");
assert.equal(writes, 1);
const app = readFileSync(new URL("../src/app/shopify/app/page.tsx", import.meta.url), "utf8");
assert.match(app, /QuickBooks Online company admin/);
assert.match(app, /get\("syncstock_qbo"\)/);
assert.match(app, /permission to replace the current one/);
console.log("Passed 14 embedded callback scenarios and admin guidance checks.");
