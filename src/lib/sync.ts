import { getQuotaState } from "./quota";
import { db } from "./db";
import {
  getQboClientForUser,
  createSalesReceipt,
  deleteSalesReceipt,
  findSalesReceiptByDocNumber,
  getSalesReceiptById,
  type ReceiptAdjustmentLine,
} from "./qbo";
import { compareMoneyTotals, reconcileShopifyOrder, type ShopifyOrderForReconciliation } from "./reconciliation";

interface ShopifyOrder extends ShopifyOrderForReconciliation {
  id: number | string;
  name: string;
  financial_status: string | null;
  cancelled_at: string | null;
  total_refunded?: string;
  has_more_lines?: boolean;
  line_items: {
    variant_id?: number | string | null;
    sku?: string | null;
    title: string;
    quantity: number;
    price: string;
  }[];
}

function quickBooksDocNumber(orderId: string | number) {
  return `SS-${String(orderId)}`.slice(0, 21);
}

async function receiptWithTotal(qbo: any, receipt: any) {
  let hydrated = receipt;
  if (hydrated?.TotalAmt == null && hydrated?.Id) {
    hydrated = await getSalesReceiptById(qbo, String(hydrated.Id));
  }

  if (!hydrated?.Id) {
    throw Object.assign(new Error("QuickBooks returned no receipt ID. Review the order before retrying."),
      { code: "SS_RECEIPT_REVIEW" });
  }
  if (hydrated?.TotalAmt == null) {
    throw new Error("QuickBooks Sales Receipt did not return TotalAmt for reconciliation");
  }

  return {
    receipt: hydrated,
    total: String(hydrated.TotalAmt),
  };
}

function qboErrorMessage(error: any) {
  return error?.Fault?.Error?.[0]?.Message || error?.message || "Unknown QBO API error";
}

function positiveAmount(value: string) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/** Runs one order sync end-to-end with mapping, reconciliation, and retry-safe QBO creation. */
export async function processOrderSync(userId: string, order: ShopifyOrder) {
  const shopifyOrderId = String(order.id);
  const log = await db.syncLog.findUnique({
    where: { userId_shopifyOrderId: { userId, shopifyOrderId } },
  });

  if (!log || log.qboInvoiceId) return;

  // A manual retry and queue recovery can run concurrently with different job IDs.
  // Claim this version of the row before any QuickBooks reads or writes.
  // A lease timestamp identifies this particular claimant. Every later write must
  // match it, including the success transaction that increments order usage.
  const owner = {
    id: log.id, userId, status: "processing", qboInvoiceId: null,
    updatedAt: new Date(Math.max(Date.now(), log.updatedAt.getTime() + 1)),
  };
  const claim = await db.syncLog.updateMany({
    where: {
      id: log.id, userId, shopifyOrderId, qboInvoiceId: null, updatedAt: log.updatedAt,
      OR: [
        { status: { in: ["pending", "queue_failed"] } },
        { status: "failed", attempts: { lt: 5 } },
        { status: "processing", updatedAt: { lt: new Date(Date.now() - 15 * 60_000) } },
      ],
    },
    data: { status: "processing", updatedAt: owner.updatedAt },
  });
  if (!claim.count) return;

  try {
    await syncClaimedOrder(userId, order, owner);
  } catch (err: any) {
    const review = err?.code === "SS_RECEIPT_REVIEW";
    const failed = await db.syncLog.updateMany({
      where: owner,
      data: {
        status: review ? "needs_review" : "failed",
        errorMessage: qboErrorMessage(err),
        attempts: { increment: 1 },
      },
    });
    if (failed.count && !review) throw err;
  }
}

async function syncClaimedOrder(userId: string, order: ShopifyOrder, owner: {
  id: string; userId: string; status: string; qboInvoiceId: null; updatedAt: Date;
}) {
  async function renewBeforeExternalWrite() {
    const updatedAt = new Date(Math.max(Date.now(), owner.updatedAt.getTime() + 1));
    const renewed = await db.syncLog.updateMany({ where: owner, data: { updatedAt } });
    if (!renewed.count) return false;
    owner.updatedAt = updatedAt;
    return true;
  }

  const shopifyOrderId = String(order.id);
  // Jobs can wait past cancellation or period expiry. Recheck at execution time.
  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user || !getQuotaState(user).allowed) {
    await db.syncLog.update({ where: owner, data: {
      status: "skipped_quota_exceeded", errorMessage: "Sync paused: subscription or order allowance is unavailable.",
    } });
    return;
  }

  // Shopify totals can still describe the original sale after a refund or cancellation.
  const incomplete = order.has_more_lines !== false || !order.line_items.length ||
    typeof order.taxes_included !== "boolean" || !order.total_refunded?.trim();
  if (incomplete || order.cancelled_at !== null || order.financial_status !== "PAID" ||
      Number(order.total_refunded) !== 0) {
    await db.syncLog.update({
      where: owner,
      data: {
        status: "needs_review",
        errorMessage: incomplete
          ? "Incomplete Shopify order details. Review the order before posting to QuickBooks."
          : "Shopify reports cancellation, a refund, or an order that is not fully paid. Review before posting to QuickBooks.",
      },
    });
    return;
  }

  const [mappings, accountingSettings] = await Promise.all([
    db.productMapping.findMany({ where: { userId } }),
    db.accountingSettings.findUnique({ where: { userId } }),
  ]);

  const mappingByVariantId = new Map(
    mappings
      .filter((mapping) => !mapping.shopifyVariantId.startsWith("legacy:"))
      .map((mapping) => [mapping.shopifyVariantId, mapping.qboItemId] as const)
  );
  const legacyMappingBySku = new Map(
    mappings
      .filter((mapping) => mapping.shopifySku)
      .map((mapping) => [mapping.shopifySku!, mapping.qboItemId] as const)
  );

  const unmapped: string[] = [];
  const lineItems = order.line_items.map((li) => {
    const variantId = li.variant_id == null ? null : String(li.variant_id);
    const sku = li.sku?.trim() || null;
    const qboItemId =
      (variantId ? mappingByVariantId.get(variantId) : undefined) ||
      (sku ? legacyMappingBySku.get(sku) : undefined);

    if (!qboItemId) {
      unmapped.push(sku ? `${li.title} (${sku})` : `${li.title} (no SKU)`);
    }

    return {
      qboItemId: qboItemId!,
      quantity: li.quantity,
      unitPrice: parseFloat(li.price),
      description: li.title,
    };
  });

  if (unmapped.length > 0) {
    await db.syncLog.update({
      where: owner,
      data: {
        status: "skipped_no_mapping",
        errorMessage: `Map these Shopify variants before retrying: ${unmapped.join(", ")}.`,
      },
    });
    return;
  }

  const reconciliationOptions = {
    includeShipping: Boolean(accountingSettings?.shippingQboItemId),
    // QuickBooks supports a native transaction-level discount line, so discounts
    // do not require a merchant-selected accounting item.
    includeDiscounts: true,
    includeDuties: Boolean(accountingSettings?.dutiesQboItemId),
    includeAdditionalFees: Boolean(accountingSettings?.additionalFeeQboItemId),
    includeTips: Boolean(accountingSettings?.tipsQboItemId),
  };

  let preflight;
  try {
    preflight = reconcileShopifyOrder(order, reconciliationOptions);
  } catch (error: any) {
    await db.syncLog.update({
      where: owner,
      data: {
        status: "blocked_reconciliation",
        currency: order.currency?.trim() || null,
        errorMessage: `Reconciliation blocked before QuickBooks creation: ${error?.message || "Shopify totals could not be validated"}.`,
      },
    });
    return;
  }

  await db.syncLog.update({
    where: owner,
    data: {
      updatedAt: owner.updatedAt,
      currency: preflight.currency === "shop currency" ? null : preflight.currency,
      shopifyTotal: preflight.expectedTotal,
      qboDraftTotal: preflight.actualTotal,
      qboActualTotal: null,
      reconciliationDifference: preflight.difference,
    },
  });

  if (!preflight.matches) {
    await db.syncLog.update({
      where: owner,
      data: {
        status: "blocked_reconciliation",
        qboInvoiceId: null,
        errorMessage: preflight.message,
      },
    });
    return;
  }

  const adjustmentLines: ReceiptAdjustmentLine[] = [];
  const addAdjustment = (qboItemId: string | null | undefined, amount: string, description: string) => {
    const numericAmount = positiveAmount(amount);
    if (qboItemId && numericAmount > 0) {
      adjustmentLines.push({ qboItemId, amount: numericAmount, description });
    }
  };

  addAdjustment(accountingSettings?.shippingQboItemId, preflight.adjustments.shipping, "Shopify shipping");
  addAdjustment(accountingSettings?.dutiesQboItemId, preflight.adjustments.duties, "Shopify duties");
  addAdjustment(accountingSettings?.additionalFeeQboItemId, preflight.adjustments.additionalFees, "Shopify additional fees");
  addAdjustment(accountingSettings?.tipsQboItemId, preflight.adjustments.tips, "Shopify tips");

  const qbo = await getQboClientForUser(userId);
  const docNumber = quickBooksDocNumber(order.id);
  let receipt = await findSalesReceiptByDocNumber(qbo, docNumber);

  if (receipt) {
    // Recovery path: never delete a receipt that existed before this attempt.
    const verified = await receiptWithTotal(qbo, receipt);
    const comparison = compareMoneyTotals(preflight.expectedTotal, verified.total);

    if (!comparison.matches) {
      await db.syncLog.update({
        where: owner,
        data: {
          status: "reconciliation_failed_qbo",
          qboInvoiceId: String(verified.receipt.Id),
          qboActualTotal: comparison.actualTotal,
          reconciliationDifference: comparison.difference,
          errorMessage: `QuickBooks already contains ${docNumber} with total ${comparison.actualTotal}, but Shopify total is ${comparison.expectedTotal}. SyncStock did not modify or delete the existing QuickBooks transaction. Manual review is required.`,
        },
      });
      return;
    }

    receipt = verified.receipt;
    await db.syncLog.update({
      where: owner,
      data: {
        updatedAt: owner.updatedAt,
        qboActualTotal: comparison.actualTotal,
        reconciliationDifference: comparison.difference,
      },
    });
  } else {
    // Recheck lifecycle events after the Shopify read, immediately before creation.
    const adjustment = await db.orderAdjustment.findFirst({
      where: { userId, shopifyOrderId, status: "needs_review" }, select: { id: true },
    });
    if (adjustment) {
      await db.syncLog.update({
        where: owner,
        data: { status: "needs_review", errorMessage: "A refund or cancellation needs review before posting this order." },
      });
      return;
    }
    if (!(await renewBeforeExternalWrite())) return;
    const created = await createSalesReceipt(
      qbo,
      docNumber,
      lineItems,
      parseFloat(order.current_total_tax ?? order.total_tax ?? "0"),
      {
        adjustmentLines,
        discountAmount: positiveAmount(preflight.adjustments.discounts),
        taxesIncluded: preflight.taxesIncluded,
      }
    );
    const verified = await receiptWithTotal(qbo, created);
    const comparison = compareMoneyTotals(preflight.expectedTotal, verified.total);

    if (!comparison.matches) {
      const createdId = verified.receipt?.Id ? String(verified.receipt.Id) : null;

      try {
        // This receipt was created by the current attempt and has already failed
        // reconciliation, so remove it immediately instead of leaving bad books.
        if (!(await renewBeforeExternalWrite())) return;
        await deleteSalesReceipt(qbo, verified.receipt);
        await db.syncLog.update({
          where: owner,
          data: {
            status: "blocked_reconciliation",
            qboInvoiceId: null,
            qboActualTotal: comparison.actualTotal,
            reconciliationDifference: comparison.difference,
            errorMessage: `QuickBooks recalculated ${docNumber} to ${comparison.actualTotal}, but Shopify total is ${comparison.expectedTotal}. SyncStock rolled back the newly created QuickBooks Sales Receipt and stopped the sync.`,
          },
        });
      } catch (rollbackError: any) {
        await db.syncLog.update({
          where: owner,
          data: {
            status: "reconciliation_failed_qbo",
            qboInvoiceId: createdId,
            qboActualTotal: comparison.actualTotal,
            reconciliationDifference: comparison.difference,
            errorMessage: `QuickBooks recalculated ${docNumber} to ${comparison.actualTotal}, but Shopify total is ${comparison.expectedTotal}. Automatic rollback failed: ${qboErrorMessage(rollbackError)}. Do not retry until the QuickBooks transaction is reviewed.`,
          },
        });
      }

      return;
    }

    receipt = verified.receipt;
    await db.syncLog.update({
      where: owner,
      data: {
        updatedAt: owner.updatedAt,
        qboActualTotal: comparison.actualTotal,
        reconciliationDifference: comparison.difference,
      },
    });
  }

  // Success and usage are one commit. A failed commit is recoverable by document number.
  await db.$transaction([
    db.syncLog.update({
      where: owner,
      data: {
        status: "success",
        qboInvoiceId: String(receipt.Id),
        errorMessage: null,
      },
    }),
    db.user.update({ where: { id: userId }, data: { orderQuotaUsed: { increment: 1 } } }),
  ]);
}
