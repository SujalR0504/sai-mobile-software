import type { DatabaseSync } from "node:sqlite";
import type { Purchase } from "../../../shared/types";
import { uid } from "../../../shared/utils/format";
import type { ValidatedAttachment } from "./attachmentValidation";
import { logAudit } from "./auditService";
import { HttpError } from "./httpError";
import { recordSupplierLedger } from "./ledgerService";
import { getPurchaseById } from "./purchaseService";

export interface CompletePurchaseItemInput {
  productId: string;
  /** Rate per unit, interpreted according to rateMode. */
  rate: number;
  qty?: number;
  gstRate?: number;
  discountAmount?: number;
}

export interface CompletePurchaseInput {
  supplierId: string;
  invoiceNo: string;
  date: string;
  purchaseType?: "GST" | "NON_GST";
  rateMode?: "INCLUSIVE" | "EXCLUSIVE";
  items: CompletePurchaseItemInput[];
  otherCharges?: number;
  roundOff?: number;
  /** Total shown to the user. Completion is refused when it differs from the computed total. */
  total?: number;
  notes?: string;
  attachments?: ValidatedAttachment[];
}

export interface CompletionActor {
  id: string;
  name: string;
  role: string;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

function reject(message: string): never {
  throw new HttpError(message, 400, "VALIDATION_ERROR");
}

function conflict(message: string, code = "PURCHASE_COMPLETION_BLOCKED"): never {
  throw new HttpError(message, 409, code);
}

function numberField(value: unknown, label: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const n = typeof value === "string" && !value.trim() ? NaN : Number(value);
  if (value === null || !Number.isFinite(n) || n < min || n > max) reject(`${label} is invalid.`);
  return n;
}

function validateInvoiceDate(value: unknown): string {
  const date = String(value ?? "").trim();
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    reject("Invoice date must be a valid date (YYYY-MM-DD).");
  }
  // The shop runs on India time, which is ahead of the server's UTC clock.
  const todayInIndia = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (date > todayInIndia) reject("Invoice date cannot be in the future.");
  if (date < "2000-01-01") reject("Invoice date is too old.");
  return date;
}

function gstStateCode(gstin: unknown, stateCode: unknown): string {
  const fromGstin = String(gstin ?? "").trim().match(/^\d{2}/)?.[0];
  const code = String(stateCode ?? "").trim();
  return fromGstin || (/^\d{2}$/.test(code) ? code : "");
}

/** Splits a line's taxable value into per-unit costs that add up to it exactly. */
function splitCost(taxable: number, qty: number): number[] {
  const paise = Math.round(taxable * 100);
  const base = Math.floor(paise / qty);
  const extra = paise - base * qty;
  return Array.from({ length: qty }, (_, i) => (base + (i < extra ? 1 : 0)) / 100);
}

/**
 * Refuses completion when any of this purchase's stock has been used or
 * referenced since inward: those documents already captured the old cost.
 */
function assertNothingDownstream(db: DatabaseSync, purchase: any, items: any[], units: any[]): void {
  const id = purchase.id;
  const count = (sql: string, ...args: any[]) => Number((db.prepare(sql).get(...args) as any).n);

  if (
    Number(purchase.paid || 0) > 0 ||
    count("SELECT COUNT(*) AS n FROM payments WHERE ref_id = ?", id) ||
    count("SELECT COUNT(*) AS n FROM payment_account_transactions WHERE reference_id = ?", id) ||
    count("SELECT COUNT(*) AS n FROM cashbook WHERE reference_id = ?", id)
  ) {
    conflict("Cannot complete: a payment is already recorded against this purchase.");
  }
  if (count("SELECT COUNT(*) AS n FROM supplier_ledger WHERE reference_id = ?", id)) {
    conflict("Cannot complete: this purchase already has a supplier ledger entry.");
  }
  if (
    count("SELECT COUNT(*) AS n FROM returns WHERE type = 'purchase' AND ref_id = ?", id) ||
    count("SELECT COUNT(*) AS n FROM debit_notes WHERE purchase_id = ?", id) ||
    count("SELECT COUNT(*) AS n FROM note_allocations WHERE purchase_id = ? OR target_id = ?", id, id)
  ) {
    conflict("Cannot complete: a return, debit note or note allocation is linked to this purchase.");
  }
  if (count("SELECT COUNT(*) AS n FROM stock_movements WHERE reference_id = ? AND movement_type <> 'PURCHASE'", id)) {
    conflict("Cannot complete: this purchase has other stock movements.");
  }

  for (const unit of units) {
    const label = unit.imei1 || unit.id;
    if (String(unit.status).toLowerCase() !== "available" || unit.sale_id || unit.customer_id || unit.order_id) {
      conflict(`Cannot complete: IMEI ${label} is already sold, reserved or otherwise used, so its cost cannot be changed safely.`);
    }

    for (const [table, name] of [
      ["sale_items", "a sale"],
      ["order_items", "an order"],
      ["return_items", "a return"],
      ["credit_note_items", "a credit note"],
      ["debit_note_items", "a debit note"],
    ] as const) {
      if (count(`SELECT COUNT(*) AS n FROM ${table} WHERE unit_id = ?`, unit.id)) {
        conflict(`Cannot complete: IMEI ${label} is linked to ${name}.`);
      }
    }

    for (const imei of [unit.imei1, unit.imei2, unit.serial].filter(Boolean)) {
      for (const [table, name] of [
        ["sale_items", "a sale"],
        ["order_items", "an order"],
        ["credit_note_items", "a credit note"],
        ["debit_note_items", "a debit note"],
        ["repairs", "a repair"],
        ["emi_accounts", "an EMI account"],
        ["emi_receivables", "an EMI receivable"],
      ] as const) {
        if (count(`SELECT COUNT(*) AS n FROM ${table} WHERE imei = ?`, imei)) {
          conflict(`Cannot complete: IMEI ${label} is linked to ${name}.`);
        }
      }
    }

    if (count(
      "SELECT COUNT(*) AS n FROM stock_movements WHERE unit_id = ? AND NOT (movement_type = 'PURCHASE' AND reference_id = ?)",
      unit.id, id
    )) {
      conflict(`Cannot complete: IMEI ${label} has other stock movements.`);
    }
  }

  // Non-serialized stock is pooled, so any use after this inward may have consumed it.
  for (const item of items.filter((i) => !i.tracked)) {
    const inward = item.movements[0];
    const used =
      count(
        "SELECT COUNT(*) AS n FROM stock_movements WHERE product_id = ? AND movement_type <> 'PURCHASE' AND rowid > ?",
        item.product_id, inward.row_id
      ) ||
      count(
        `SELECT COUNT(*) AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE oi.product_id = ? AND o.created_at >= ?`,
        item.product_id, inward.created_at
      ) ||
      count(
        "SELECT COUNT(*) AS n FROM repair_parts WHERE product_id = ? AND created_at >= ?",
        item.product_id, inward.created_at
      ) ||
      count(
        `SELECT COUNT(*) AS n FROM credit_note_items ci JOIN credit_notes c ON c.id = ci.credit_note_id
         WHERE ci.product_id = ? AND c.created_at >= ?`,
        item.product_id, inward.created_at
      ) ||
      count(
        `SELECT COUNT(*) AS n FROM debit_note_items di JOIN debit_notes d ON d.id = di.debit_note_id
         WHERE di.product_id = ? AND d.created_at >= ?`,
        item.product_id, inward.created_at
      );
    if (used || Number(item.product_qty) < Number(item.qty)) {
      conflict(`Cannot complete: stock of '${item.name}' was sold, used or adjusted after this entry, so its cost cannot be changed safely.`);
    }
  }
}

/**
 * Turns a PENDING Quick Stock entry into a COMPLETED purchase. Only costs and
 * bill details change: units, IMEIs, movement IDs and quantities stay as they are.
 */
export function completePendingPurchase(
  db: DatabaseSync,
  purchaseId: string,
  input: CompletePurchaseInput,
  actor: CompletionActor
): Purchase {
  if (!["OWNER", "ADMIN"].includes(String(actor?.role || "").toUpperCase())) {
    throw new HttpError("Only OWNER or ADMIN can complete pending purchases.", 403, "FORBIDDEN");
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    const purchase = db.prepare("SELECT * FROM purchases WHERE id = ?").get(purchaseId) as any;
    if (!purchase) throw new HttpError("Purchase not found.", 404, "NOT_FOUND");
    if (purchase.details_status !== "PENDING") {
      conflict("This purchase is already completed.", "PURCHASE_ALREADY_COMPLETED");
    }
    if (["VOID", "CANCELLED"].includes(String(purchase.status).toUpperCase())) {
      conflict("A cancelled purchase cannot be completed.");
    }

    // --- Bill details ---
    const supplierId = String(input.supplierId || "").trim();
    if (!supplierId || supplierId === "sup_none") reject("Select the dealer for this bill.");
    const supplier = db.prepare("SELECT * FROM suppliers WHERE id = ?").get(supplierId) as any;
    if (!supplier) reject("Selected dealer was not found.");

    const invoiceNo = String(input.invoiceNo || "").trim();
    if (!invoiceNo || invoiceNo.length > 100) reject("A valid invoice number is required.");
    if (/^NO-BILL-/i.test(invoiceNo)) reject("Enter the dealer's actual invoice number.");
    if (db.prepare(
      "SELECT id FROM purchases WHERE supplier_id = ? AND LOWER(TRIM(invoice_no)) = LOWER(?) AND id <> ?"
    ).get(supplierId, invoiceNo, purchaseId)) {
      conflict("This invoice number already exists for the selected dealer.", "DUPLICATE_INVOICE");
    }

    const date = validateInvoiceDate(input.date);
    const purchaseType = input.purchaseType ?? "NON_GST";
    if (purchaseType !== "GST" && purchaseType !== "NON_GST") reject("Purchase type is invalid.");
    const rateMode = input.rateMode ?? "EXCLUSIVE";
    if (rateMode !== "INCLUSIVE" && rateMode !== "EXCLUSIVE") reject("Rate mode is invalid.");

    const settings = db.prepare("SELECT gstin, state_code FROM settings LIMIT 1").get() as any;
    const businessState = gstStateCode(settings?.gstin, settings?.state_code) || "23";
    const supplierState = gstStateCode(supplier.gstin, supplier.state_code);
    if (purchaseType === "GST" && !supplierState) {
      reject("The dealer needs a valid GSTIN or state code to calculate GST.");
    }
    const intrastate = businessState === supplierState;

    // --- Existing stock created by the Quick Stock entry ---
    const units = db.prepare("SELECT * FROM units WHERE purchase_id = ? ORDER BY rowid").all(purchaseId) as any[];
    const items = (db.prepare(`
      SELECT pi.*, p.tracked, p.qty AS product_qty, p.gst AS product_gst
      FROM purchase_items pi JOIN products p ON p.id = pi.product_id
      WHERE pi.purchase_id = ? ORDER BY pi.rowid
    `).all(purchaseId) as any[]).map((item) => ({
      ...item,
      units: units.filter((u) => u.product_id === item.product_id),
      movements: db.prepare(`
        SELECT rowid AS row_id, id, unit_id, quantity, created_at FROM stock_movements
        WHERE reference_id = ? AND product_id = ? AND movement_type = 'PURCHASE'
      `).all(purchaseId, item.product_id) as any[],
    }));

    const itemCount = Number((db.prepare(
      "SELECT COUNT(*) AS n FROM purchase_items WHERE purchase_id = ?"
    ).get(purchaseId) as any).n);
    if (!items.length || items.length !== itemCount || new Set(items.map((i) => i.product_id)).size !== items.length) {
      conflict("Cannot complete: the products on this entry are inconsistent.");
    }
    for (const item of items) {
      const consistent = item.tracked
        ? item.units.length === item.qty &&
          item.movements.length === item.qty &&
          item.units.every((u: any) => item.movements.some((m: any) => m.unit_id === u.id))
        : item.units.length === 0 && item.movements.length === 1 && item.movements[0].quantity === item.qty;
      if (!consistent) conflict(`Cannot complete: stock records for '${item.name}' do not match the entry.`);
    }

    assertNothingDownstream(db, purchase, items, units);

    // --- Amounts ---
    const lines = Array.isArray(input.items) ? input.items : [];
    if (lines.length !== items.length || new Set(lines.map((l) => l?.productId)).size !== lines.length) {
      reject("Enter exactly one rate for every product on this entry.");
    }
    const priced = items.map((item) => {
      const line = lines.find((l) => l?.productId === item.product_id);
      if (!line) reject(`Purchase rate for '${item.name}' is required.`);
      const qty = Number(item.qty);
      if (line.qty !== undefined && Number(line.qty) !== qty) {
        reject(`Quantity of '${item.name}' is ${qty} and cannot be changed while completing the bill.`);
      }

      const rate = round2(numberField(line.rate, `Purchase rate for '${item.name}'`, 0.01));
      const gstRate = purchaseType === "GST"
        ? numberField(line.gstRate ?? item.product_gst, `GST rate for '${item.name}'`, 0, 100)
        : 0;
      const gross = round2(rate * qty);
      const discountAmount = round2(numberField(line.discountAmount ?? 0, `Discount for '${item.name}'`, 0));
      if (discountAmount >= gross) reject(`Discount for '${item.name}' must be less than its value.`);

      const net = round2(gross - discountAmount);
      const taxable = rateMode === "INCLUSIVE" ? round2(net / (1 + gstRate / 100)) : net;
      const tax = rateMode === "INCLUSIVE" ? round2(net - taxable) : round2((taxable * gstRate) / 100);
      const cgst = intrastate ? round2(tax / 2) : 0;
      const sgst = intrastate ? round2(tax - cgst) : 0;
      const igst = intrastate ? 0 : tax;
      const unitCosts = splitCost(taxable, qty);
      if (unitCosts.some((c) => c <= 0)) reject(`Purchase rate for '${item.name}' is too low.`);

      return {
        item, qty, gstRate, discountAmount, taxable, cgst, sgst, igst, unitCosts,
        discountPct: round2((discountAmount / gross) * 100),
        unitCost: round2(taxable / qty),
        listRate: rateMode === "INCLUSIVE" ? round2(rate / (1 + gstRate / 100)) : rate,
        rateIncludingTax: rateMode === "INCLUSIVE" ? rate : round2(rate * (1 + gstRate / 100)),
        splitPct: gstRate / 2,
        total: round2(taxable + tax),
      };
    });

    const sum = (key: "taxable" | "cgst" | "sgst" | "igst" | "discountAmount") =>
      round2(priced.reduce((s, l) => s + l[key], 0));
    const taxableValue = sum("taxable");
    const cgst = sum("cgst");
    const sgst = sum("sgst");
    const igst = sum("igst");
    const tax = round2(cgst + sgst + igst);
    const otherCharges = round2(numberField(input.otherCharges ?? 0, "Other charges", 0));
    const roundOff = round2(numberField(input.roundOff ?? 0, "Round off", -10, 10));
    const total = round2(taxableValue + tax + otherCharges + roundOff);
    if (total <= 0) reject("Purchase total must be greater than zero.");
    if (input.total !== undefined && Math.abs(numberField(input.total, "Total", 0) - total) > 0.01) {
      reject(`Total does not match: the bill works out to ${total.toFixed(2)}.`);
    }

    const productQty = () => JSON.stringify(items.map((i) =>
      db.prepare("SELECT qty FROM products WHERE id = ?").get(i.product_id)));
    const qtyBefore = productQty();

    // --- Writes ---
    const notes = String(input.notes || "").trim();
    db.prepare(`
      UPDATE purchases SET
        invoice_no = ?, purchase_type = ?, rate_mode = ?, date = ?, supplier_id = ?,
        original_invoice_no = ?, original_invoice_date = ?, place_of_supply = ?, state_code = ?,
        other_references = ?, taxable_value = ?, cgst_amount = ?, sgst_amount = ?, igst_amount = ?,
        other_charges = ?, round_off = ?, discount = ?, subtotal = ?, tax = ?, total = ?,
        paid = 0, due_amount = ?, status = 'UNPAID'
      WHERE id = ?
    `).run(
      invoiceNo, purchaseType, rateMode, date, supplierId,
      invoiceNo, date, supplier.state || (intrastate ? "Madhya Pradesh" : "Other"), supplierState || "23",
      [purchase.other_references, notes].filter(Boolean).join(" | ") || null,
      taxableValue, cgst, sgst, igst,
      otherCharges, roundOff, sum("discountAmount"), taxableValue, tax, total,
      total, purchaseId
    );

    for (const line of priced) {
      const { item } = line;
      db.prepare(`
        UPDATE purchase_items SET
          price = ?, cost_price = ?, gst = ?, gst_rate = ?, rate_including_tax = ?, rate_excluding_tax = ?,
          discount_pct = ?, discount_amount = ?, taxable_amount = ?,
          cgst_pct = ?, cgst_amount = ?, sgst_pct = ?, sgst_amount = ?,
          igst_pct = ?, igst_amount = ?, total_amount = ?
        WHERE id = ?
      `).run(
        line.unitCost, line.unitCost, line.gstRate, line.gstRate, line.rateIncludingTax, line.listRate,
        line.discountPct, line.discountAmount, line.taxable,
        intrastate ? line.splitPct : 0, line.cgst, intrastate ? line.splitPct : 0, line.sgst,
        intrastate ? 0 : line.gstRate, line.igst, line.total, item.id
      );

      if (item.tracked) {
        item.units.forEach((unit: any, i: number) => {
          const cost = line.unitCosts[i]!;
          db.prepare(
            "UPDATE units SET purchase_price = ?, cost_price = ?, original_purchase_rate = ? WHERE id = ?"
          ).run(cost, cost, line.listRate, unit.id);
          db.prepare("UPDATE stock_movements SET cost_per_unit = ? WHERE id = ?")
            .run(cost, item.movements.find((m: any) => m.unit_id === unit.id).id);
        });

        // Weighted average over in-stock units, leaving out pending units whose cost is still unknown.
        const stock = db.prepare(`
          SELECT COUNT(*) AS n,
                 SUM(CASE WHEN u.cost_price > 0 THEN u.cost_price ELSE u.purchase_price END) AS cost
          FROM units u LEFT JOIN purchases p ON p.id = u.purchase_id
          WHERE u.product_id = ? AND u.status = 'available'
            AND NOT (COALESCE(p.details_status, '') = 'PENDING' AND u.cost_price <= 0 AND u.purchase_price <= 0)
        `).get(item.product_id) as any;
        db.prepare("UPDATE products SET purchase_price = ? WHERE id = ?")
          .run(round2(stock.cost / stock.n), item.product_id);
      } else {
        db.prepare("UPDATE stock_movements SET cost_per_unit = ? WHERE id = ?")
          .run(line.unitCost, item.movements[0].id);
        // These products carry their latest purchase cost, so a newer costed purchase wins.
        const newer = db.prepare(`
          SELECT 1 FROM stock_movements
          WHERE product_id = ? AND movement_type = 'PURCHASE' AND rowid > ? AND cost_per_unit > 0
        `).get(item.product_id, item.movements[0].row_id);
        if (!newer) {
          db.prepare("UPDATE products SET purchase_price = ? WHERE id = ?").run(line.unitCost, item.product_id);
        }
      }
    }

    recordSupplierLedger(
      db, supplierId, "PURCHASE", purchaseId, 0, total,
      `Purchase Invoice ${invoiceNo} (${purchaseType})`,
      undefined, undefined, undefined, date
    );

    const attachments = input.attachments ?? [];
    for (const att of attachments) {
      db.prepare(`
        INSERT INTO purchase_attachments (id, purchase_id, file_name, file_type, file_size, file_data, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(uid("att"), purchaseId, att.fileName, att.fileType, att.fileSize, att.fileData, new Date().toISOString());
    }

    // --- Checks before commit ---
    const auditCount = () => Number((db.prepare(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'PURCHASE_COMPLETE' AND record_id = ?"
    ).get(purchaseId) as any).n);
    const auditsBefore = auditCount();
    logAudit(db, {
      userId: actor.id,
      userName: actor.name,
      action: "PURCHASE_COMPLETE",
      module: "PURCHASES",
      recordId: purchaseId,
      oldValue: {
        invoiceNo: purchase.invoice_no, date: purchase.date, supplierId: purchase.supplier_id, total: purchase.total,
        items: items.map((i) => ({ productId: i.product_id, qty: i.qty, costPrice: i.cost_price })),
      },
      newValue: {
        invoiceNo, date, supplierId, purchaseType, rateMode, total, attachments: attachments.length,
        items: priced.map((l) => ({ productId: l.item.product_id, qty: l.qty, costPrice: l.unitCost })),
      },
      reason: `Completed Quick Stock entry ${purchase.invoice_no} as invoice ${invoiceNo}`,
    });
    // logAudit reports failures only to the console, so confirm the row exists.
    if (auditCount() !== auditsBefore + 1) {
      throw new HttpError("The audit record could not be saved. Nothing was changed.", 500, "AUDIT_FAILED");
    }

    const ledger = db.prepare(
      "SELECT COUNT(*) AS n, SUM(credit) AS credit FROM supplier_ledger WHERE reference_id = ?"
    ).get(purchaseId) as any;
    if (Number(ledger.n) !== 1 || Math.abs(Number(ledger.credit) - total) > 0.001 || productQty() !== qtyBefore) {
      throw new HttpError("Stock or ledger verification failed. Nothing was changed.", 500, "INTEGRITY_CHECK_FAILED");
    }

    const done = db.prepare(
      "UPDATE purchases SET details_status = 'COMPLETED' WHERE id = ? AND details_status = 'PENDING'"
    ).run(purchaseId);
    if (Number(done.changes) !== 1) {
      conflict("This purchase is already completed.", "PURCHASE_ALREADY_COMPLETED");
    }

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  return getPurchaseById(db, purchaseId)!;
}
