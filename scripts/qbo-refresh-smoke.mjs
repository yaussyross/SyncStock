// Node 22.18+ or 24. Exercise the installed Intuit SDK with fake storage and transport.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import OAuthClient from "intuit-oauth";

const route = new URL("../src/lib/qbo.ts", import.meta.url).href;
const userId = "example";
const conn = {
  id: "link", realmId: "123", accessToken: "sealed:a1", refreshToken: "sealed:r1",
  tokenExpiry: new Date(Date.now() + 3_600_000),
};
let replaced = false;
const writes = [];
globalThis.qboRefreshTest = { qboConnection: {
  findUniqueOrThrow: async ({ where }) => { assert.equal(where.userId, userId); return { ...conn }; },
  updateMany: async ({ where, data }) => {
    assert.deepEqual(where, { id: conn.id, userId, realmId: conn.realmId, refreshToken: conn.refreshToken, accessToken: conn.accessToken });
    if (replaced) return { count: 0 };
    writes.push(data);
    return { count: 1 };
  },
} };
const mocks = new Map([
  ["./db", "export const db = globalThis.qboRefreshTest"],
  ["./crypto", "export const encrypt = value => 'sealed:' + value, decrypt = value => value.slice(7)"],
]);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL !== route || !mocks.has(specifier)) return nextResolve(specifier, context);
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mocks.get(specifier)) };
  },
});
const { getQboClientForUser } = await import(route);
hooks.deregister();
Object.assign(process.env, {
  QBO_CLIENT_ID: "test", QBO_CLIENT_SECRET: "test", QBO_ENVIRONMENT: "sandbox",
  APP_URL: "https://example.invalid",
});

let calls = 0;
let response = { access_token: "a2", refresh_token: "r2", expires_in: 3600 };
OAuthClient.prototype.getTokenRequest = async request => {
  calls++;
  assert.equal(request.method, "POST");
  assert.deepEqual(request.data, { grant_type: "refresh_token", refresh_token: "r1" });
  if (!response) throw new Error("Test grant rejected");
  return { json: response, getJson: () => response };
};

assert.equal((await getQboClientForUser(userId)).token, "a1");
assert.equal(calls, 0);
assert.equal(writes.length, 0);

conn.tokenExpiry = new Date(Date.now() + 60_000);
const start = Date.now();
const client = await getQboClientForUser(userId);
assert.equal(calls, 1);
assert.equal(client.token, "a2");
assert.equal(client.refreshToken, "r2");
assert.equal(client.realmId, conn.realmId);
assert.equal(writes.length, 1);
assert.equal(writes[0].accessToken, "sealed:a2");
assert.equal(writes[0].refreshToken, "sealed:r2");
assert.ok(writes[0].tokenExpiry.getTime() >= start + 3_600_000);

response = { access_token: "a3", expires_in: 3600 };
await assert.rejects(getQboClientForUser(userId), /incomplete token/i);
response = null;
await assert.rejects(getQboClientForUser(userId), /grant rejected/i);
assert.equal(calls, 3);
assert.equal(writes.length, 1);
replaced = true;
response = { access_token: "a4", refresh_token: "r4", expires_in: 3600 };
await assert.rejects(getQboClientForUser(userId), /connection changed/i);
assert.equal(writes.length, 1);
console.log("QuickBooks stored-token refresh, rotation, changed connections and failed grants passed.");
