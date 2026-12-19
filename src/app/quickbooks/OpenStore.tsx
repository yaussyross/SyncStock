"use client";

import { useRef, useState, type FormEvent } from "react";
import { syncStockAdminUrl } from "@/lib/shopify-admin-link";

export default function OpenStore({ appHandle }: { appHandle: string }) {
  const store = useRef<HTMLInputElement>(null);
  const [invalid, setInvalid] = useState(false);

  function openShop(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const destination = syncStockAdminUrl(store.current?.value ?? "", appHandle);
    if (!destination) {
      setInvalid(true);
      store.current?.focus();
      return;
    }
    window.location.assign(destination);
  }

  return (
    <form className="card" style={{ marginTop: 22 }} action="https://admin.shopify.com/" onSubmit={openShop}>
      <label htmlFor="shop-domain" style={{ display: "block", fontWeight: 700 }}>Shopify store domain</label>
      <input
        id="shop-domain"
        ref={store}
        required
        autoComplete="off"
        spellCheck={false}
        autoCapitalize="none"
        style={{ margin: "10px 0 14px", fontSize: 16 }}
        placeholder="your-store.myshopify.com"
        aria-invalid={invalid}
        aria-describedby={invalid ? "store-error store-tip" : "store-tip"}
        onChange={() => setInvalid(false)}
      />
      {invalid && (
        <p id="store-error" role="alert" style={{ color: "var(--gold-bright)" }}>
          Enter a store handle such as your-store or its full your-store.myshopify.com domain.
        </p>
      )}
      <p id="store-tip">Use your original .myshopify.com domain. Shopify may ask you to sign in.</p>
      <button type="submit" className="btn" style={{ width: "100%" }}>Open SyncStock in Shopify</button>
      <p style={{ margin: "18px 0 0" }}>
        Use a custom domain? Open <a href="https://admin.shopify.com/" rel="noreferrer">Shopify Admin</a>,
        choose your store and select <strong>Apps → RAUS SyncStock</strong>.
      </p>
    </form>
  );
}
