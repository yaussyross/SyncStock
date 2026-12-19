// Keep the same default and legacy alias as the embedded QuickBooks callback.
const defaultAppHandle = "syncstock-productionn";
const segment = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function shopifyAppHandle(configured?: string): string {
  const handle = configured?.trim();
  return handle && handle !== "syncstock-production" && segment.test(handle)
    ? handle
    : defaultAppHandle;
}

// Neither the visitor's input nor the current host can change the destination origin.
export function syncStockAdminUrl(input: string, configured?: string): string | null {
  const raw = input.trim();
  if (!/^[A-Za-z0-9.-]+$/.test(raw)) return null;
  const store = raw.toLowerCase().replace(/\.myshopify\.com$/, "");
  if (!segment.test(store)) return null;
  return `https://admin.shopify.com/store/${store}/apps/${shopifyAppHandle(configured)}`;
}

// Set only after approval, production verification and the decision to open installs.
export function publicListing(configured?: string): string | null {
  const value = configured?.trim();
  return value && /^https:\/\/apps\.shopify\.com\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/.test(value)
    ? value
    : null;
}
