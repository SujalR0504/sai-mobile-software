import {
  deletePurchaseAttachment,
  getPurchaseAttachments,
  getPurchases,
  savePurchaseAttachment,
} from "../repositories/repository";
import { uid } from "../../../shared/utils/format";
import { extractInvoiceData } from "../services/invoiceExtractionService";
import {
  deletePurchasePayment,
  generatePurchaseInvoiceNo,
  getPurchaseById,
  getPurchasePayments,
  recordPurchase,
  recordPurchasePayment,
} from "../services/purchaseService";
import { errorResponse, jsonResponse, type RouteContext } from "./types";
import { updatePurchase } from "../services/purchaseEditService";
import { getSessionUser } from "../services/sessionService";
import { correctPurchaseUnitIMEI } from "../services/imeiService";

export async function purchaseRoutes({ request, url, pathname, method, db }: RouteContext): Promise<Response | null> {
  // Next Invoice No
  if (pathname === "/api/purchases/next-invoice-no" && method === "GET") {
    return jsonResponse({ invoiceNo: generatePurchaseInvoiceNo(db) });
  }

  // Check Duplicate Invoice
  if (pathname === "/api/purchases/check-duplicate" && method === "GET") {
    const dealerId = url.searchParams.get("dealerId") || url.searchParams.get("supplierId");
    const invoiceNo = url.searchParams.get("invoiceNo");
    if (!dealerId || !invoiceNo) {
      return jsonResponse({ exists: false });
    }
    const existing = db.prepare(
      "SELECT id, invoice_no, date, total, status FROM purchases WHERE supplier_id = ? AND LOWER(TRIM(invoice_no)) = LOWER(TRIM(?))"
    ).get(dealerId, invoiceNo.trim()) as any;
    return jsonResponse({ exists: Boolean(existing), purchase: existing || null });
  }

  // Invoice Extraction
  if (pathname === "/api/purchases/extract-invoice" && method === "POST") {
    const body = await request.json();
    return jsonResponse(extractInvoiceData(db, body));
  }

  // Purchases list and record purchase
  if (pathname === "/api/purchases") {
    if (method === "GET") return jsonResponse(getPurchases(db));
    if (method === "POST") {
      const body = await request.json();
      return jsonResponse(recordPurchase(db, body), 201);
    }
  }

  // Purchase Attachments
  const purchaseAttachmentsMatch = pathname.match(/^\/api\/purchases\/([^/]+)\/attachments$/);
  if (purchaseAttachmentsMatch) {
    const purchaseId = purchaseAttachmentsMatch[1]!;
    if (method === "GET") {
      return jsonResponse(getPurchaseAttachments(db, purchaseId));
    }
    if (method === "POST") {
      const body = await request.json();
      const attId = uid("att");
      savePurchaseAttachment(db, {
        id: attId,
        purchaseId,
        fileName: body.fileName || "attachment",
        fileType: body.fileType || "application/octet-stream",
        fileSize: body.fileSize || 0,
        fileData: body.fileData || "",
        createdAt: new Date().toISOString(),
      });
      return jsonResponse({ success: true, id: attId }, 201);
    }
  }

  const attachmentDeleteMatch = pathname.match(/^\/api\/purchases\/attachments\/([^/]+)$/);
  if (attachmentDeleteMatch && method === "DELETE") {
    const id = attachmentDeleteMatch[1]!;
    deletePurchaseAttachment(db, id);
    return jsonResponse({ success: true, id });
  }

  // Purchase Payments
  const purchasePaymentsMatch = pathname.match(/^\/api\/purchases\/([^/]+)\/payments$/);
  if (purchasePaymentsMatch) {
    const purchaseId = purchasePaymentsMatch[1]!;
    if (method === "GET") {
      return jsonResponse(getPurchasePayments(db, purchaseId));
    }
    if (method === "POST") {
      const body = await request.json();
      const result = recordPurchasePayment(db, {
        purchaseId,
        amount: Number(body.amount),
        date: body.date,
        mode: body.mode,
        paymentAccountId: body.paymentAccountId || body.accountId,
        referenceNo: body.referenceNo,
        chequeNo: body.chequeNo,
        bankName: body.bankName,
        remarks: body.remarks || body.note,
        user: body.user,
      });
      return jsonResponse(result, 201);
    }
  }

  const purchasePaymentDeleteMatch = pathname.match(/^\/api\/purchases\/([^/]+)\/payments\/([^/]+)$/);
  if (purchasePaymentDeleteMatch && method === "DELETE") {
    const paymentId = purchasePaymentDeleteMatch[2]!;
    const result = deletePurchasePayment(db, paymentId);
    return jsonResponse(result);
  }


  // Update / Complete Pending Purchase Details without duplicating stock
  const purchaseUpdateMatch = pathname.match(/^\/api\/purchases\/([^/]+)$/);
  if (purchaseUpdateMatch && method === "PATCH") {
    const purchaseId = purchaseUpdateMatch[1]!;
    try {
      const body = await request.json();
      const existing = db.prepare("SELECT * FROM purchases WHERE id = ?").get(purchaseId) as any;
      if (!existing) {
        return errorResponse("Purchase not found", 404, "NOT_FOUND");
      }

      const nextInvoiceNo = body.invoiceNo !== undefined ? String(body.invoiceNo).trim() : existing.invoice_no;
      const nextDate = body.date !== undefined ? String(body.date).trim() : existing.date;
      const nextSupplierId = body.supplierId !== undefined && body.supplierId ? String(body.supplierId) : existing.supplier_id;
      const nextTotal = body.total !== undefined ? Number(body.total) : existing.total;
      const nextSubtotal = body.subtotal !== undefined ? Number(body.subtotal) : nextTotal;
      const nextDue = Math.max(0, nextTotal - Number(existing.paid || 0));
      const nextNotes = body.notes !== undefined ? String(body.notes) : existing.other_references;

      db.prepare(`
        UPDATE purchases
        SET invoice_no = ?, date = ?, supplier_id = ?, subtotal = ?, taxable_value = ?, total = ?, due_amount = ?, other_references = ?
        WHERE id = ?
      `).run(nextInvoiceNo, nextDate, nextSupplierId, nextSubtotal, nextSubtotal, nextTotal, nextDue, nextNotes, purchaseId);

      // Also update unit supplier_id & buy_price if provided
      if (nextSupplierId && nextSupplierId !== "sup_none") {
        db.prepare("UPDATE units SET supplier_id = ? WHERE purchase_id = ?").run(nextSupplierId, purchaseId);
      }
      if (body.unitRate !== undefined && Number(body.unitRate) > 0) {
        db.prepare("UPDATE units SET buy_price = ? WHERE purchase_id = ?").run(Number(body.unitRate), purchaseId);
        db.prepare("UPDATE purchase_items SET price = ? WHERE purchase_id = ?").run(Number(body.unitRate), purchaseId);
      }

      return jsonResponse({ ok: true, id: purchaseId, invoiceNo: nextInvoiceNo });
    } catch (error: any) {
      return errorResponse(error.message || "Failed to update purchase", 400, "PURCHASE_UPDATE_FAILED");
    }
  }

  // Correct IMEI on an existing purchase unit without changing stock or sale state.
  const purchaseUnitImeiMatch = pathname.match(
    /^\/api\/purchases\/([^/]+)\/units\/([^/]+)\/imei$/
  );
  if (purchaseUnitImeiMatch && method === "PATCH") {
    const sessionUser = getSessionUser(db, request);
    if (!sessionUser) return errorResponse("Authentication required", 401, "UNAUTHORIZED");
    if (!["OWNER", "ADMIN"].includes(String(sessionUser.role).toUpperCase())) {
      return errorResponse("Only OWNER or ADMIN can correct purchase unit IMEI", 403, "FORBIDDEN");
    }

    try {
      const body = await request.json();
      const result = correctPurchaseUnitIMEI(
        db,
        purchaseUnitImeiMatch[1]!,
        purchaseUnitImeiMatch[2]!,
        String(body.imei || ""),
        { id: sessionUser.id, name: sessionUser.name },
        String(body.reason || "")
      );
      return jsonResponse(result);
    } catch (error: any) {
      return errorResponse(error.message || "Purchase unit IMEI correction failed", 400, "PURCHASE_IMEI_CORRECTION_FAILED");
    }
  }

  // Edit Purchase - OWNER / ADMIN only
  const editPurchaseMatch = pathname.match(/^\/api\/purchases\/([^/]+)$/);
  if (editPurchaseMatch && method === "PUT") {
    const sessionUser = getSessionUser(db, request);
    if (!sessionUser) return errorResponse("Authentication required", 401, "UNAUTHORIZED");
    if (!["OWNER", "ADMIN"].includes(String(sessionUser.role).toUpperCase())) {
      return errorResponse("Only OWNER or ADMIN can edit purchases", 403, "FORBIDDEN");
    }

    try {
      const body = await request.json();
      const updated = updatePurchase(db, editPurchaseMatch[1]!, body, {
        id: sessionUser.id,
        name: sessionUser.name
      });
      return jsonResponse(updated);
    } catch (error: any) {
      return errorResponse(error.message || "Purchase update failed", 400, "PURCHASE_UPDATE_FAILED");
    }
  }

  // Single Purchase
  const purchaseMatch = pathname.match(/^\/api\/purchases\/([^/]+)$/);
  if (purchaseMatch && method === "GET") {
    const id = purchaseMatch[1]!;
    const purchase = getPurchaseById(db, id);
    if (!purchase) return errorResponse("Purchase not found", 404, "NOT_FOUND");
    return jsonResponse(purchase);
  }

  return null;
}
