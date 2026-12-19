export const metadata = {
  title: "Documentation — SyncStock",
  description: "Setup and usage documentation for SyncStock's Shopify to QuickBooks Online order sync.",
};

export default function DocsPage() {
  return (
    <main className="container legal-doc">
      <h1>SyncStock Documentation</h1>
      <p className="updated">Shopify → QuickBooks Online order-sync setup</p>

      <h2>1. Open SyncStock from Shopify Admin</h2>
      <p>
        After installation, open <a href="/quickbooks">SyncStock</a> from Apps in Shopify Admin. The embedded App Home
        shows your store connection, QuickBooks connection, current plan, mappings, and recent sync activity.
      </p>

      <h2>2. Connect QuickBooks Online</h2>
      <p>
        Select Connect QuickBooks and sign in as a QuickBooks Online company admin or primary admin.
        Choose the company you want to sync and approve access. If the company is missing, check that
        the Intuit account you used has admin access to that company. If you see Assign admin, confirm
        with the current app admin before continuing. Replacing them can remove their settings.
        Return to SyncStock in Shopify Admin and open Map products to confirm that the QuickBooks catalog loads.
        See <a href="/quickbooks/connect">connection help</a> or <a href="/quickbooks/disconnected">what to check after disconnecting</a>.
      </p>

      <h2>3. Map products</h2>
      <p>
        Open Map products. For each store variant that should sync, choose the matching QuickBooks
        product or service. Leave variants set to Do not sync this variant when they should be excluded.
        Save the mappings before processing an order.
      </p>

      <h2>4. Choose a plan</h2>
      <p>
        Use Manage Shopify plan from App Home. Shopify hosts plan selection and billing. SyncStock does
        not ask merchants to enter payment-card details directly into the app.
      </p>

      <h2>5. Sync paid orders</h2>
      <p>
        SyncStock listens for supported paid-order events. Before writing a record, it checks saved mappings,
        calculates the expected accounting total, and checks whether the order has already been processed.
        Eligible orders are recorded in QuickBooks Online and appear in recent sync activity.
      </p>

      <h2>When an order is blocked</h2>
      <p>
        A missing mapping, unsupported accounting case, provider error, or reconciliation mismatch can stop
        an order from being written. Correct the underlying issue before retrying. SyncStock is designed to
        stop rather than silently create a record whose total cannot be reproduced.
      </p>

      <h2>Duplicate protection</h2>
      <p>
        Repeated webhook deliveries and eligible retries are tracked so the same supported order is not
        blindly written to QuickBooks a second time.
      </p>

      <h2>Billing</h2>
      <p>
        New paid subscriptions use Shopify-hosted App Pricing. Current plan information and plan changes are
        managed through Shopify.
      </p>

      <h2>Privacy</h2>
      <p>
        See the <a href="/privacy">Privacy Policy</a> for the information SyncStock processes, retention,
        service providers, security practices, and deletion options.
      </p>

      <h2>Need help?</h2>
      <p>
        Visit <a href="/support">Support</a> or email
        <a href="mailto:yaussyross@gmail.com"> yaussyross@gmail.com</a>.
      </p>
    </main>
  );
}
