import { shopifyAppHandle } from "@/lib/shopify-admin-link";
import OpenStore from "./OpenStore";

export const metadata = {
  title: "Open SyncStock in Shopify",
  robots: { index: false },
  referrer: "no-referrer" as const,
};

export default function OpenSyncStock() {
  return (
    <main className="container legal-doc" style={{ paddingInline: 24 }}>
      <p className="section-kicker">SyncStock / QuickBooks Online</p>
      <h1>Open your Shopify store</h1>
      <p>Choose the store where you installed SyncStock to review paid orders, check receipt totals and manage product mappings.</p>
      <OpenStore appHandle={shopifyAppHandle(process.env.SHOPIFY_APP_HANDLE)} />
      <p><a href="/quickbooks/connect">Connect or reconnect QuickBooks</a> · <a href="/support">Get support</a></p>
    </main>
  );
}
