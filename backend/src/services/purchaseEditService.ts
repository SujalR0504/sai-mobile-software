import type { DatabaseSync } from "node:sqlite";
import { uid, todayISO } from "../../../shared/utils/format";
import { logAudit } from "./auditService";
import { recordStockMovement } from "./stockMovementService";

export function updatePurchase(
  db: DatabaseSync,
  id: string,
  input: any,
  user: { id: string; name: string }
) {
  const changeSummary = String(input.changeSummary || "").trim();
  const reason = String(input.reason || "").trim();

  if (!changeSummary || !reason) {
    throw new Error("What changed and Why changed are mandatory.");
  }
  if (!Array.isArray(input.items) || !input.items.length) {
    throw new Error("Purchase must contain at least one product.");
  }
  if (Number(input.paid || 0) > 0) {
    throw new Error("Payment cannot be added while editing a purchase.");
  }

  const purchase = db.prepare(
    "SELECT * FROM purchases WHERE id = ?"
  ).get(id) as any;

  if (!purchase) throw new Error("Purchase not found.");
  if (purchase.details_status === "PENDING") {
    throw new Error("Complete the pending purchase details before editing this purchase.");
  }

  db.exec("BEGIN IMMEDIATE");

  try {
    const paymentCount = db.prepare(
      "SELECT COUNT(*) AS n FROM payments WHERE ref_id = ?"
    ).get(id) as any;

    const returnCount = db.prepare(
      "SELECT COUNT(*) AS n FROM returns WHERE type = 'purchase' AND ref_id = ?"
    ).get(id) as any;

    const debitCount = db.prepare(
      "SELECT COUNT(*) AS n FROM debit_notes WHERE purchase_id = ?"
    ).get(id) as any;

    const allocationCount = db.prepare(
      "SELECT COUNT(*) AS n FROM note_allocations WHERE purchase_id = ?"
    ).get(id) as any;

    const accountCount = db.prepare(
      "SELECT COUNT(*) AS n FROM payment_account_transactions WHERE reference_id = ? AND reference_type = 'PURCHASE'"
    ).get(id) as any;

    const cashbookCount = db.prepare(
      "SELECT COUNT(*) AS n FROM cashbook WHERE reference_id = ?"
    ).get(id) as any;

    const ledgerCount = db.prepare(
      "SELECT COUNT(*) AS n FROM supplier_ledger WHERE reference_id = ? AND type <> 'PURCHASE'"
    ).get(id) as any;

    const purchaseLedger = db.prepare(
      "SELECT * FROM supplier_ledger WHERE reference_id = ? AND type = 'PURCHASE'"
    ).all(id) as any[];

    if (
      Number(purchase.paid || 0) > 0 ||
      paymentCount.n || returnCount.n || debitCount.n ||
      allocationCount.n || accountCount.n || cashbookCount.n ||
      ledgerCount.n || purchaseLedger.length !== 1
    ) {
      throw new Error(
        "Edit blocked: this purchase has payment, ledger, return, debit-note or other financial history."
      );
    }

    const latestSupplierLedger = db.prepare(`
      SELECT id, balance
      FROM supplier_ledger
      WHERE supplier_id = ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1
    `).get(purchase.supplier_id) as any;

    if (!latestSupplierLedger || latestSupplierLedger.id !== purchaseLedger[0].id) {
      throw new Error(
        "Edit blocked: this purchase is not the latest supplier ledger entry. Later ledger history must be preserved."
      );
    }

    const previousSupplierLedger = db.prepare(`
      SELECT balance
      FROM supplier_ledger
      WHERE supplier_id = ? AND id <> ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1
    `).get(purchase.supplier_id, purchaseLedger[0].id) as any;

    const previousSupplierBalance = Number(previousSupplierLedger?.balance || 0);

    const otherMovements = db.prepare(
      "SELECT COUNT(*) AS n FROM stock_movements WHERE reference_id = ? AND movement_type <> 'PURCHASE'"
    ).get(id) as any;

    if (otherMovements.n) {
      throw new Error("Edit blocked: this purchase has downstream stock movements.");
    }

    const oldItems = db.prepare(
      "SELECT * FROM purchase_items WHERE purchase_id = ?"
    ).all(id) as any[];

    const oldUnits = db.prepare(
      "SELECT * FROM units WHERE purchase_id = ?"
    ).all(id) as any[];

    // Block edits if purchased units/IMEIs are referenced by downstream modules.
    const oldUnitIds = oldUnits.map((u: any) => String(u.id || "")).filter(Boolean);
    const oldImeis = [...new Set(oldUnits.flatMap((u: any) =>
      [u.imei1, u.imei2, u.serial].map((v: any) => String(v || "").trim()).filter(Boolean)
    ))];

    const countReferences = (table: string, column: string, values: string[]) => {
      if (!values.length) return 0;
      const placeholders = values.map(() => "?").join(",");
      const result = db.prepare(
        `SELECT COUNT(*) AS n FROM ${table} WHERE ${column} IN (${placeholders})`
      ).get(...values) as any;
      return Number(result?.n || 0);
    };

    const linkedReferences = [
      countReferences("repairs", "imei", oldImeis),
      countReferences("emi_accounts", "imei", oldImeis),
      countReferences("emi_receivables", "imei", oldImeis),
      countReferences("order_items", "unit_id", oldUnitIds),
      countReferences("order_items", "imei", oldImeis),
      countReferences("credit_note_items", "unit_id", oldUnitIds),
      countReferences("credit_note_items", "imei", oldImeis),
      countReferences("sale_items", "unit_id", oldUnitIds),
      countReferences("sale_items", "imei", oldImeis),
      countReferences("return_items", "unit_id", oldUnitIds),
    ].reduce((sum, count) => sum + count, 0);

    if (linkedReferences > 0) {
      throw new Error(
        "Edit blocked: purchased IMEI/unit is linked to a repair, EMI, order, sale, return or credit note."
      );
    }

    const affectedProductIds = [...new Set(oldItems.map((item: any) => item.product_id))];

    for (const productId of affectedProductIds) {
      const downstream = db.prepare(`
        SELECT COUNT(*) AS n
        FROM stock_movements
        WHERE product_id = ?
          AND reference_id <> ?
          AND movement_type <> 'PURCHASE'
      `).get(productId, id) as any;

      if (Number(downstream.n) > 0) {
        throw new Error(
          "Edit blocked: an affected product has other stock movements. Inventory cannot safely be reconciled."
        );
      }
    }

    if (oldUnits.some((u: any) =>
      !["available", "in_stock"].includes(String(u.status || "").toLowerCase()) ||
      u.sale_id || u.customer_id || u.order_id
    )) {
      throw new Error("Edit blocked: one or more purchased IMEIs are already used or reserved.");
    }

    const oldTrackedQty = db.prepare(`
      SELECT COALESCE(SUM(pi.qty), 0) AS qty
      FROM purchase_items pi
      JOIN products p ON p.id = pi.product_id
      WHERE pi.purchase_id = ? AND COALESCE(p.tracked, 0) = 1
    `).get(id) as any;

    if (Number(oldTrackedQty.qty) !== oldUnits.length) {
      throw new Error("Edit blocked: existing IMEI quantity does not match purchase quantity.");
    }

    const supplierId = String(input.supplierId || input.dealerId || purchase.supplier_id);
    const supplier = db.prepare(
      "SELECT id, state_code, gstin FROM suppliers WHERE id = ?"
    ).get(supplierId) as any;

    if (!supplier) throw new Error("Selected supplier not found.");

    if (supplierId !== purchase.supplier_id) {
      const newSupplierHistory = db.prepare(
        "SELECT COUNT(*) AS n FROM supplier_ledger WHERE supplier_id = ?"
      ).get(supplierId) as any;

      if (Number(newSupplierHistory.n) > 0) {
        throw new Error(
          "Edit blocked: selected supplier already has ledger history. Supplier cannot be changed safely."
        );
      }
    }

    const invoiceNo = String(input.invoiceNo || "").trim();
    if (!invoiceNo) throw new Error("Invoice number is required.");

    const duplicate = db.prepare(`
      SELECT id FROM purchases
      WHERE supplier_id = ?
        AND LOWER(TRIM(invoice_no)) = LOWER(TRIM(?))
        AND id <> ?
    `).get(supplierId, invoiceNo, id) as any;

    if (duplicate) throw new Error("This invoice number already exists for the supplier.");

    const purchaseType = input.purchaseType === "NON_GST" ? "NON_GST" : "GST";
    const rateMode = input.rateMode === "INCLUSIVE" ? "INCLUSIVE" : "EXCLUSIVE";

    const businessSettings = db.prepare(
      "SELECT gstin, state_code FROM settings LIMIT 1"
    ).get() as any;

    const businessGSTIN = String(businessSettings?.gstin || "").trim().toUpperCase();
    const supplierGSTIN = String(supplier.gstin || "").trim().toUpperCase();

    const businessStateCode = businessGSTIN.match(/^\d{2}/)?.[0]
      || (/^\d{2}$/.test(String(businessSettings?.state_code || "").trim())
        ? String(businessSettings.state_code).trim()
        : "");

    const stateCode = String(
      input.stateCode || supplierGSTIN.match(/^\d{2}/)?.[0] || supplier.state_code || ""
    ).trim();

    const supplierStateCode = supplierGSTIN.match(/^\d{2}/)?.[0]
      || (/^\d{2}$/.test(stateCode) ? stateCode : "");

    if (purchaseType === "GST" && (!businessStateCode || !supplierStateCode)) {
      throw new Error("Cannot calculate GST: valid business and supplier GST state codes are required.");
    }

    const intrastate = businessStateCode === supplierStateCode;

    const items = input.items.map((raw: any) => {
      const product = db.prepare(
        "SELECT id, name, tracked, gst, hsn, selling_price FROM products WHERE id = ?"
      ).get(raw.productId) as any;

      if (!product) throw new Error(`Product not found: ${raw.productId}`);

      const qty = Number(raw.qty);
      const enteredRate = Number(
        rateMode === "INCLUSIVE"
          ? (raw.rateIncludingTax ?? raw.price ?? 0)
          : (raw.rateExcludingTax ?? raw.price ?? raw.costPrice ?? 0)
      );
      const gstRate = purchaseType === "NON_GST" ? 0 : Number(raw.gstRate ?? raw.gst ?? product.gst ?? 18);
      const discountPct = Number(raw.discountPct ?? 0);
      const imeiRates = Array.isArray(raw.imeiPurchaseRates) ? raw.imeiPurchaseRates : [];
      const enteredTotal = imeiRates.length === Number(raw.qty)
        ? imeiRates.reduce((sum: number, r: any) => sum + Number(r.originalPurchaseRate ?? enteredRate), 0)
        : enteredRate * Number(raw.qty);
      const rawDiscountAmount = raw.discountAmount == null || raw.discountAmount === ""
        ? enteredTotal * discountPct / 100
        : Number(raw.discountAmount);

      if (!Number.isSafeInteger(qty) || qty < 1) throw new Error(`${product.name}: quantity must be a positive whole number.`);
      if (!Number.isFinite(enteredRate) || enteredRate < 0) throw new Error(`${product.name}: invalid purchase rate.`);
      if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 100) throw new Error(`${product.name}: invalid GST rate.`);
      if (!Number.isFinite(discountPct) || discountPct < 0 || discountPct > 100) throw new Error(`${product.name}: invalid discount percentage.`);
      if (!Number.isFinite(rawDiscountAmount) || rawDiscountAmount < 0 || rawDiscountAmount > enteredTotal) throw new Error(`${product.name}: invalid discount amount.`);

      const discountAmount = rawDiscountAmount;
      const discountedTotal = Math.max(0, enteredTotal - discountAmount);
      const taxable = Math.round(
        (rateMode === "INCLUSIVE" && gstRate > 0
          ? discountedTotal / (1 + gstRate / 100)
          : discountedTotal) * 100
      ) / 100;
      const rate = taxable / qty;
      if (!(rate > 0) || imeiRates.some((r: any) => r.purchaseRate !== undefined && !(Number(r.purchaseRate) > 0))) {
        throw new Error(`${product.name}: purchase rate must be greater than zero.`);
      }
      const rateIncludingTax = rateMode === "INCLUSIVE"
        ? enteredTotal / qty
        : rate * (1 + gstRate / 100);

      const cgstPct = purchaseType === "GST" && intrastate ? gstRate / 2 : 0;
      const sgstPct = cgstPct;
      const igstPct = purchaseType === "GST" && !intrastate ? gstRate : 0;

      const cgst = Math.round(taxable * cgstPct) / 100;
      const sgst = Math.round(taxable * sgstPct) / 100;
      const igst = Math.round(taxable * igstPct) / 100;

      const imeis = Array.isArray(input.imeis?.[product.id])
        ? input.imeis[product.id].map((v: any) => String(v).trim()).filter(Boolean)
        : Array.isArray(raw.imeis) ? raw.imeis.map((v: any) => String(v).trim()).filter(Boolean) : [];

      if (product.tracked && imeis.length !== qty) {
        throw new Error(`${product.name}: exactly ${qty} IMEI(s) are required.`);
      }
      if (!product.tracked && imeis.length) {
        throw new Error(`${product.name}: IMEIs supplied for a non-serialized product.`);
      }

      return {
        product, productId: product.id, name: product.name, qty,
        price: rate, costPrice: rate, gst: gstRate, gstRate,
        hsnSac: raw.hsnSac || product.hsn || "85171300",
        unit: raw.unit || "pcs",
        rateIncludingTax,
        rateExcludingTax: rate, discountPct, discountAmount, taxableAmount: taxable,
        cgstPct, cgstAmount: cgst, sgstPct, sgstAmount: sgst,
        igstPct, igstAmount: igst,
        totalAmount: taxable + cgst + sgst + igst,
        imeis,
        imeiRates
      };
    });

    const allImeis = items.flatMap((i: any) => i.imeis);
    if (new Set(allImeis).size !== allImeis.length) {
      throw new Error("Duplicate IMEI in purchase.");
    }

    for (const imei of allImeis) {
      const exists = db.prepare(`
        SELECT id FROM units
        WHERE (imei1 = ? OR imei2 = ?) AND COALESCE(purchase_id, '') <> ?
      `).get(imei, imei, id);
      if (exists) throw new Error(`IMEI ${imei} is already registered.`);
    }

    // Stock changes are reconciled by product. Non-serialized stock cannot
    // be reduced below the quantity originally contributed by this purchase.
    const oldByProduct = new Map<string, number>();
    oldItems.forEach((i: any) =>
      oldByProduct.set(i.product_id, (oldByProduct.get(i.product_id) || 0) + Number(i.qty))
    );

    const newByProduct = new Map<string, number>();
    items.forEach((i: any) =>
      newByProduct.set(i.productId, (newByProduct.get(i.productId) || 0) + i.qty)
    );

    for (const [productId, oldQty] of oldByProduct) {
      const product = db.prepare(
        "SELECT tracked, qty FROM products WHERE id = ?"
      ).get(productId) as any;

      if (!product.tracked && Number(product.qty || 0) < oldQty) {
        throw new Error("Edit blocked: current stock is lower than the original purchase quantity.");
      }
    }

    const oldValue = {
      invoiceNo: purchase.invoice_no,
      date: purchase.date,
      supplierId: purchase.supplier_id,
      total: purchase.total,
      items: oldItems
    };

    const taxableValue = items.reduce((s: number, i: any) => s + i.taxableAmount, 0);
    const cgst = items.reduce((s: number, i: any) => s + i.cgstAmount, 0);
    const sgst = items.reduce((s: number, i: any) => s + i.sgstAmount, 0);
    const igst = items.reduce((s: number, i: any) => s + i.igstAmount, 0);
    const otherCharges = Math.max(0, Number(input.otherCharges || 0));
    const tdsApplicable = Boolean(input.tdsApplicable);
    const tdsRate = tdsApplicable ? Number(input.tdsRate || 10) : 0;
    const tdsAmount = tdsApplicable ? Math.round(taxableValue * tdsRate) / 100 : 0;
    const roundOff = Number(input.roundOff || 0);
    const tax = cgst + sgst + igst;
    const total = Math.max(0, Math.round((taxableValue + tax + otherCharges - tdsAmount + roundOff) * 100) / 100);
    const date = String(input.date || todayISO());

    db.prepare(`
      UPDATE purchases SET
        invoice_no = ?, purchase_type = ?, rate_mode = ?, date = ?, supplier_id = ?,
        original_invoice_no = ?, original_invoice_date = ?, reference_no = ?,
        due_date = ?, place_of_supply = ?, state_code = ?, other_references = ?,
        taxable_value = ?, cgst_amount = ?, sgst_amount = ?, igst_amount = ?,
        other_charges = ?, tds_applicable = ?, tds_section = ?, tds_rate = ?,
        tds_amount = ?, round_off = ?, discount = ?, subtotal = ?, tax = ?,
        total = ?, paid = 0, due_amount = ?, mode = 'Credit', status = 'UNPAID'
      WHERE id = ?
    `).run(
      invoiceNo, purchaseType, rateMode, date, supplierId,
      input.originalInvoiceNo || null, input.originalInvoiceDate || null,
      input.referenceNo || null, input.dueDate || null,
      input.placeOfSupply || null, stateCode, input.otherReferences || null,
      taxableValue, cgst, sgst, igst, otherCharges,
      tdsApplicable ? 1 : 0, input.tdsSection || null, tdsRate,
      tdsAmount, roundOff, Number(input.discount || 0),
      taxableValue, tax, total, total, id
    );

    db.prepare("DELETE FROM purchase_items WHERE purchase_id = ?").run(id);
    db.prepare("DELETE FROM stock_movements WHERE reference_id = ? AND movement_type = 'PURCHASE'").run(id);
    db.prepare("DELETE FROM units WHERE purchase_id = ?").run(id);

    const insertItem = db.prepare(`
      INSERT INTO purchase_items (
        id, purchase_id, product_id, name, qty, price, gst, cost_price,
        hsn_sac, unit, rate_including_tax, rate_excluding_tax, discount_pct,
        discount_amount, taxable_amount, gst_rate, cgst_pct, cgst_amount,
        sgst_pct, sgst_amount, igst_pct, igst_amount, total_amount
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertUnit = db.prepare(`
      INSERT INTO units (
        id, business_id, branch_id, product_id, imei1,
        purchase_price, cost_price, original_purchase_rate, selling_price, status, purchase_id
      ) VALUES (?, 'biz_default', 'branch_01', ?, ?, ?, ?, ?, ?, 'available', ?)
    `);

    for (const item of items) {
      insertItem.run(
        uid("pi"), id, item.productId, item.name, item.qty, item.price,
        item.gst, item.costPrice, item.hsnSac, item.unit,
        item.rateIncludingTax, item.rateExcludingTax, item.discountPct,
        item.discountAmount, item.taxableAmount, item.gstRate,
        item.cgstPct, item.cgstAmount, item.sgstPct, item.sgstAmount,
        item.igstPct, item.igstAmount, item.totalAmount
      );

      const oldQty = oldByProduct.get(item.productId) || 0;
      const product = item.product;

      if (product.tracked) {
        const rates = item.imeiRates;
        item.imeis.forEach((imei: string, index: number) => {
          const imeiRate = rates.find((r: any) => r.imei === imei);
          const unitRate = Number(imeiRate?.purchaseRate ?? item.price);
          const originalRate = Number(imeiRate?.originalPurchaseRate ?? unitRate);
          const unitId = uid("u");
          insertUnit.run(unitId, item.productId, imei, unitRate, unitRate, originalRate, product.selling_price, id);
          recordStockMovement(db, {
            productId: item.productId, unitId, imei,
            movementType: "PURCHASE", quantity: 1,
            costPerUnit: unitRate, referenceId: id,
            notes: `Edited purchase invoice ${invoiceNo}`,
            createdBy: user.name
          });
        });

      } else {
        recordStockMovement(db, {
          productId: item.productId, movementType: "PURCHASE",
          quantity: item.qty, costPerUnit: item.price,
          referenceId: id, notes: `Edited purchase invoice ${invoiceNo}`,
          createdBy: user.name
        });
      }
    }

    // Reconcile non-tracked stock once per product, including duplicate lines.
    const allAffectedProductIds = new Set([
      ...oldByProduct.keys(),
      ...newByProduct.keys()
    ]);

    for (const productId of allAffectedProductIds) {
      const product = db.prepare(
        "SELECT tracked FROM products WHERE id = ?"
      ).get(productId) as any;

      if (!product) throw new Error(`Product not found during stock reconciliation: ${productId}`);

      if (!product.tracked) {
        const oldQty = oldByProduct.get(productId) || 0;
        const newQty = newByProduct.get(productId) || 0;
        const matchingItems = items.filter((item: any) => item.productId === productId);
        const latestRate = matchingItems.length
          ? matchingItems[matchingItems.length - 1].price
          : null;

        if (latestRate === null) {
          db.prepare("UPDATE products SET qty = qty - ? WHERE id = ?")
            .run(oldQty, productId);
        } else {
          db.prepare("UPDATE products SET qty = qty + ?, purchase_price = ? WHERE id = ?")
            .run(newQty - oldQty, latestRate, productId);
        }
      }
    }

    // Recalculate tracked product average for every affected product,
    // including products completely removed from the edited purchase.
    for (const productId of allAffectedProductIds) {
      const product = db.prepare(
        "SELECT tracked, purchase_price FROM products WHERE id = ?"
      ).get(productId) as any;

      if (product?.tracked) {
        const avg = db.prepare(`
          SELECT AVG(
            CASE WHEN cost_price > 0 THEN cost_price ELSE purchase_price END
          ) AS avg
          FROM units
          WHERE product_id = ? AND status = 'available'
            AND NOT EXISTS (
              SELECT 1 FROM purchases pp
              WHERE pp.id = units.purchase_id AND pp.details_status = 'PENDING'
                AND units.cost_price <= 0 AND units.purchase_price <= 0
            )
        `).get(productId) as any;

        if (avg.avg !== null && avg.avg !== undefined) {
          db.prepare("UPDATE products SET purchase_price = ? WHERE id = ?")
            .run(Number(avg.avg), productId);
        }
      }
    }

    // Preserve earlier supplier ledger history and rebuild this latest entry.
    const updatedSupplierBalance =
      supplierId === purchase.supplier_id
        ? previousSupplierBalance + total
        : total;

    db.prepare(`
      UPDATE supplier_ledger
      SET supplier_id = ?, credit = ?, debit = 0, notes = ?, balance = ?
      WHERE id = ?
    `).run(
      supplierId, total, `Edited purchase invoice ${invoiceNo}`,
      updatedSupplierBalance, purchaseLedger[0].id
    );

    const auditCountBefore = Number((db.prepare(`
      SELECT COUNT(*) AS n FROM audit_logs
      WHERE action = 'PURCHASE_UPDATE'
        AND module = 'PURCHASES'
        AND record_id = ?
    `).get(id) as any).n);

    logAudit(db, {
      userId: user.id,
      userName: user.name,
      action: "PURCHASE_UPDATE",
      module: "PURCHASES",
      recordId: id,
      oldValue,
      newValue: { invoiceNo, date, supplierId, total, items },
      reason: `${changeSummary}. Reason: ${reason}`
    });

    const auditCountAfter = Number((db.prepare(`
      SELECT COUNT(*) AS n FROM audit_logs
      WHERE action = 'PURCHASE_UPDATE'
        AND module = 'PURCHASES'
        AND record_id = ?
    `).get(id) as any).n);

    if (auditCountAfter <= auditCountBefore) {
      throw new Error("Purchase edit audit log could not be saved. Update cancelled.");
    }

    db.exec("COMMIT");

    return {
      ...purchase,
      id,
      invoiceNo,
      date,
      supplierId,
      dealerId: supplierId,
      purchaseType,
      items: items.map(({ product, imeiRates, ...item }: any) => item),
      subtotal: taxableValue,
      taxableValue,
      tax,
      cgstAmount: cgst,
      sgstAmount: sgst,
      igstAmount: igst,
      otherCharges,
      tdsApplicable,
      tdsRate,
      tdsAmount,
      roundOff,
      total,
      paid: 0,
      dueAmount: total,
      status: "UNPAID"
    };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
