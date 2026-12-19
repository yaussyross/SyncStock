// Run from a SyncStock checkout after npm ci. Uses only synthetic data.
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const load = createRequire(path.resolve(process.argv[2] || ".", "package.json"));
const { z } = load("zod");

function schema(route, name = "schema") {
  const source = fs.readFileSync("src/app/api/" + route + "/route.ts", "utf8");
  const definitions = source.split("\nexport ")[0].replace(/^import .*;$/gm, "");
  return vm.runInNewContext(definitions + "\n" + name, { z });
}

for (const route of ["signup", "login", "mobile-login"]) {
  const auth = schema("auth/" + route);
  const email = "test@example.com";
  const password = "x".repeat(route === "signup" ? 12 : 1);
  assert(auth.safeParse({ email, password }).success);
  assert(!auth.safeParse({ email: "bad", password }).success);
  assert(!auth.safeParse({ email, password: password.slice(1) }).success);
  assert(!auth.safeParse({ email, password: "x".repeat(129) }).success);
}
const feedback = schema("feedback", "feedbackSchema");
assert.equal(feedback.parse({ message: "  Hello! " }).category, "feedback");
assert.equal(feedback.parse({ message: "  Hello! " }).message, "Hello!");
assert(!feedback.safeParse({ message: "Hello", rating: 6 }).success);
const settings = schema("accounting-settings");
assert.equal(settings.parse({ tipsQboItemId: " 42 " }).tipsQboItemId, "42");
assert(settings.safeParse({ tipsQboItemId: null }).success);
assert(!settings.safeParse({ tipsQboItemId: " " }).success);
const batch = schema("mappings", "mappingBatchSchema");
const mappings = Array(500).fill({ shopifyVariantId: "2", qboItemId: "1" });
assert.equal(batch.parse({ mappings }).removeVariantIds.length, 0);
const excess = batch.safeParse({ mappings: [...mappings, mappings[0]] });
assert.equal(excess.success, false);
assert(excess.error.flatten().fieldErrors.mappings.length > 0);
console.log("Six route schemas passed, including mapping limits and validation errors.");

const config = createRequire(load.resolve("@vercel/oidc"))("@vercel/cli-config");
assert(config.authConfigSchema.safeParse({ token: "dummy-token" }).success);
assert(!config.authConfigSchema.safeParse({ token: 12 }).success);
assert.equal(typeof load("@vercel/oidc").getVercelOidcToken, "function");
console.log("Vercel OIDC import and CLI config schemas passed.");

async function oauth() {
  const OAuthClient = load("intuit-oauth");
  const redirectUri = "https://test.invalid/api/auth/qbo/callback";
  const options = { clientId: "test", clientSecret: "offline", environment: "sandbox", redirectUri };
  const q = new OAuthClient(options);
  const state = "opaque+state/=:" + "a".repeat(128);
  const code = "x+y /:&=?%";
  const realmId = "9000000000000001";
  const url = new URL(q.authorizeUri({ scope: [OAuthClient.scopes.Accounting], state }));
  assert.equal(url.origin, "https://appcenter.intuit.com");
  assert.equal(url.searchParams.get("scope"), "com.intuit.quickbooks.accounting");
  assert.equal(url.searchParams.get("redirect_uri"), redirectUri);
  assert.equal(url.searchParams.get("state"), state);
  const calls = [];
  q.getTokenRequest = async (request) => {
    calls.push(request.data);
    assert.equal(request.method, "POST");
    const json = { access_token: "a", refresh_token: "r", expires_in: 3600, x_refresh_token_expires_in: 86400 };
    return { json, getJson() { return json; } };
  };
  const result = await q.createToken(redirectUri + "?" + new URLSearchParams({ code, realmId, state }));
  assert.equal(result.getJson().access_token, "a");
  assert.equal(q.token.realmId, realmId);
  assert.equal(q.token.state, state);
  assert.deepEqual(calls[0], { grant_type: "authorization_code", code, redirect_uri: redirectUri });
  await q.refresh();
  assert.deepEqual(calls[1], { grant_type: "refresh_token", refresh_token: "r" });
  const restored = new OAuthClient(options);
  restored.getTokenRequest = q.getTokenRequest;
  await restored.refreshUsingToken("saved");
  assert.deepEqual(calls[2], { grant_type: "refresh_token", refresh_token: "saved" });
  console.log("Intuit authorize URL, mocked callback, and refresh grants passed.");
}

async function quickbooks() {
  const axios = createRequire(load.resolve("node-quickbooks"))("axios");
  const ids = new Set();
  axios.defaults.adapter = async (request) => {
    assert.equal(request.headers.Authorization, "Bearer example");
    const id = request.headers["Request-Id"];
    assert.match(id, /^[\da-f]{8}-[\da-f]{4}-1[\da-f]{3}-[\da-f]{4}-[\da-f]{12}$/i);
    assert(!ids.has(id));
    ids.add(id);
    const data = request.url.includes("reconnect")
      ? "<ReconnectResponse><ErrorCode>0</ErrorCode><Message>ok</Message></ReconnectResponse>"
      : { Item: { Id: "1" } };
    return { data, headers: {}, status: 200 };
  };
  const QuickBooks = load("node-quickbooks");
  const client = new QuickBooks("test", "test", "example", false, "123", true, false, 75, "2.0", "dummy");
  const call = (method, ...args) => new Promise((resolve, reject) => {
    client[method](...args, (err, result) => err ? reject(err) : resolve(result));
  });
  assert.equal((await call("getItem", "1")).Id, "1");
  assert.equal((await call("reconnect")).Message, "ok");
  assert.equal(ids.size, 2);
  assert.equal(typeof load("bullmq").Queue, "function");
  assert.equal(typeof load("next/server").NextRequest, "function");
  console.log("Mocked QuickBooks request IDs and XML response parsing, BullMQ and Next.js imports passed.");
}
oauth().then(quickbooks).catch((error) => { console.error(error); process.exitCode = 1; });
