// Node 22.18+ or 24. Local checks only. No live Shopify or Intuit requests.
import assert from "node:assert/strict";
import fs from "node:fs";
import { publicListing, shopifyAppHandle, syncStockAdminUrl } from "../src/lib/shopify-admin-link.ts";

const root = "https://admin.shopify.com/store/";
const app = "syncstock-productionn";
const valid = ["sample-shop", " SAMPLE-SHOP.myshopify.com ", "sample-shop.MYSHOPIFY.COM"];
for (const store of valid) {
  assert.equal(syncStockAdminUrl(store), root + "sample-shop/apps/" + app);
}
for (const store of ["x", "abc123", "x".repeat(63)]) {
  assert.equal(syncStockAdminUrl(store), root + store + "/apps/" + app);
}
const invalid = [
  "", " ", "-bad", "bad-", "shop_name", "https://example.com", "store.com", "a/b", "a?foo", "a#b",
  "..", "a.b.myshopify.com", "a".repeat(64), "store.myshopify.com.attacker.test", "store.myshopify.com.",
  "a@b", "a%2Fb", "a\\b", "sho p", "sho\np", "K", "//attacker.test", "myshopify.com",
];
for (const store of invalid) assert.equal(syncStockAdminUrl(store), null, store);

for (const handle of [undefined, "", "syncstock-production", "../bad", "a/b", "a?b", "//example.com"]) {
  assert.equal(shopifyAppHandle(handle), app);
  assert.equal(syncStockAdminUrl("x", handle), root + "x/apps/" + app);
}
assert.equal(syncStockAdminUrl("x", " merchant-app "), root + "x/apps/merchant-app");

const read = path => fs.readFileSync(new URL("../src/app/" + path, import.meta.url), "utf8");
const launch = read("quickbooks/page.tsx");
const connect = read("quickbooks/connect/page.tsx");
const disconnected = read("quickbooks/disconnected/page.tsx");
const form = read("quickbooks/OpenStore.tsx");
for (const page of [launch, connect, disconnected]) {
  assert.match(page, /href="\/support"/);
  assert.match(page, /referrer: "no-referrer"/);
  assert.match(page, /index: false/);
}
for (const page of [launch, connect, disconnected, form]) {
  assert.doesNotMatch(page, /\bfetch\(|searchParams|dangerouslySetInnerHTML|\/api\/auth|localStorage|document\.cookie/);
  for (const [, path] of page.matchAll(/href="(\/[^"]*)"/g)) {
    assert.ok(read(path.slice(1) + "/page.tsx"), "Missing destination: " + path);
  }
}
for (const page of [launch, connect]) assert.match(page, /shopifyAppHandle\(process\.env\.SHOPIFY_APP_HANDLE\)/);
assert.match(form, /action="https:\/\/admin\.shopify\.com\/"/);
assert.match(form, /syncStockAdminUrl\(store\.current/);
assert.match(form, /window\.location\.assign\(destination\)/);
assert.match(form, /role="alert"/);
assert.match(disconnected, /Visiting this page alone makes no changes/);
assert.match(disconnected, /href="\/quickbooks\/connect"/);
assert.match(disconnected, /does not cancel Shopify app billing/);
assert.match(connect, /Reconnect QuickBooks/);
assert.match(connect, /get permission/);
assert.match(read("docs/page.tsx"), /href="\/quickbooks\/connect"/);
assert.doesNotMatch(read("docs/page.tsx"), /support@syncstock\.app/);
console.log(`Passed 6 valid stores, ${invalid.length} invalid stores, 8 app handle cases and three landing page source checks.`);

const listing = "https://apps.shopify.com/example-store-app";
assert.equal(publicListing(listing), listing);
for (const url of [undefined, "", "http://apps.shopify.com/app", "https://apps.shopify.com.evil.test/app",
  "https://apps.shopify.com@evil.test/app", listing + "/other", listing + "?next=evil", "javascript:alert(1)"]) {
  assert.equal(publicListing(url), null);
}
assert.match(read("page.tsx"), /Shopify App Store review in progress/);
assert.match(read("page.tsx"), /publicListing\(process\.env\.SHOPIFY_APP_STORE_URL\)/);
assert.doesNotMatch(read("page.tsx"), /accepting merchants|href="\/signup/);
assert.doesNotMatch(read("../components/BookkeepingCalculator.tsx"), /href="\/signup/);
console.log("Prelaunch and Shopify listing checks passed.");
