import { shopifyAppHandle } from "@/lib/shopify-admin-link";
import OpenStore from "../OpenStore";

export const metadata = {
  title: "Connect QuickBooks Online to SyncStock",
  robots: { index: false },
  referrer: "no-referrer" as const,
};

export default function Connect() {
  return (
    <main className="container legal-doc" style={{ paddingInline: 24 }}>
      <p className="section-kicker">SyncStock / QuickBooks Online</p>
      <h1>Connect or reconnect QuickBooks</h1>
      <p>Use a QuickBooks Online company admin or primary admin account for the company that belongs to this Shopify store.</p>
      <ol style={{ paddingLeft: 20 }}>
        <li>Open your store below. In SyncStock, select <strong>Connect QuickBooks</strong> or <strong>Reconnect QuickBooks</strong>.</li>
        <li>Sign in at Intuit and check the company name before approving access. When reconnecting, use the same company as before.</li>
        <li>Back in Shopify, select <strong>Map products</strong> and confirm your QuickBooks items load. Check mappings and existing receipts before retrying orders.</li>
      </ol>
      <OpenStore appHandle={shopifyAppHandle(process.env.SHOPIFY_APP_HANDLE)} />
      <p>
        If Intuit asks you to assign a new app admin, get permission from the current app admin first.
        Replacing them can remove their settings.
      </p>
      <p>Missing a company or stuck signing in? <a href="/support">Contact support</a>. Keep your password and verification codes private.</p>
    </main>
  );
}
