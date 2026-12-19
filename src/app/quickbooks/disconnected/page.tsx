export const metadata = {
  title: "After disconnecting QuickBooks — SyncStock",
  robots: { index: false },
  referrer: "no-referrer" as const,
};

// An unauthenticated landing-page visit never changes or proves account state.
export default function Disconnected() {
  return (
    <main className="container legal-doc" style={{ paddingInline: 24 }}>
      <p className="section-kicker">SyncStock / QuickBooks Online</p>
      <h1>After disconnecting QuickBooks</h1>
      <p>
        Check <strong>Manage integrations</strong> in QuickBooks to confirm which app and company you disconnected.
        Visiting this page alone makes no changes.
      </p>
      <p>Once Intuit revokes access, SyncStock needs fresh authorization to post more receipts. Receipts already recorded stay in QuickBooks.</p>
      <h2>Keeping SyncStock?</h2>
      <p>Reconnect the same company and compare recent Shopify orders with QuickBooks receipts before retrying a sync.</p>
      <a className="btn" href="/quickbooks/connect">Reconnect QuickBooks</a>
      <h2>Leaving SyncStock?</h2>
      <p>Disconnecting QuickBooks does not cancel Shopify app billing. Manage the app in <a href="https://admin.shopify.com/" rel="noreferrer">Shopify Admin</a>.</p>
      <p><a href="/support">Contact support</a> · <a href="/privacy">Privacy and data removal</a></p>
    </main>
  );
}
