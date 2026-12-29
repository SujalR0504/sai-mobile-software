import type { DatabaseSync } from "node:sqlite";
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
import { getSessionUser, type SessionUser } from "../services/sessionService";
import { correctPurchaseUnitIMEI } from "../services/imeiService";
import { MAX_PURCHASE_REQUEST_BYTES, validatePurchaseAttachment, validatePurchaseAttachments } from "../services/attachmentValidation";
import { logAudit } from "../services/auditService";
import { HttpError } from "../services/httpError";
import { checkPermission } from "../services/permissionService";
import { completePendingPurchase } from "../services/purchaseCompletionService";

/** Returns the session user, or throws 401/403 when they lack the permission. */
function authorize(db: DatabaseSync, request: Request, module: string, action: string): SessionUser {
  const user = getSessionUser(db, request);
  if (!user) throw new HttpError("Authentication required", 401, "UNAUTHORIZED");
  if (!checkPermission(db, user.id, module, action)) {
    throw new HttpError(`You do not have permission for this action (${module}: ${action}).`, 403, "FORBIDDEN");
  }
  return user;
}

function requirePurchase(db: DatabaseSync, id: string): void {
  if (!db.prepare("SELECT 1 FROM purchases WHERE id = ?").get(id)) {
    throw new HttpError("Purchase not found", 404, "NOT_FOUND");
  }
}

export async function purchaseRoutes({ request, url, pathname, method, db }: RouteContext): Promise<Response | null> {
  if (pathname.startsWith("/api/purchases") && Number(request.headers.get("content-length")) > MAX_PURCHASE_REQUEST_BYTES) {
    throw new HttpError("The request is too large. Each bill file can be up to 1 MB.", 413, "REQUEST_TOO_LARGE");
  }

  // Next Invoice No
  if (pathname === "/api/purchases/next-invoice-no" && method === "GET") {
    authorize(db, request, "Purchases", "VIEW");
    return jsonResponse({ invoiceNo: generatePurchaseInvoiceNo(db) });
  }

  // Check Duplicate Invoice
  if (pathname === "/api/purchases/check-duplicate" && method === "GET") {
    authorize(db, request, "Purchases", "VIEW");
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
    authorize(db, request, "Purchases", "CREATE");
    const body = await request.json();
    if (body?.base64) validatePurchaseAttachment({ fileName: body.fileName, fileData: body.base64 });
    return jsonResponse(extractInvoiceData(db, body));
  }

  // Purchases list and record purchase
  if (pathname === "/api/purchases") {
    if (method === "GET") {
      authorize(db, request, "Purchases", "VIEW");
      return jsonResponse(getPurchases(db));
    }
    if (method === "POST") {
      const user = authorize(db, request, "Purchases", "CREATE");
      const body = await request.json();
      const attachments = validatePurchaseAttachments(body?.attachments);
      return jsonResponse(recordPurchase(db, { ...body, attachments, user: user.name }), 201);
    }
  }

  // Purchase Attachments
  const purchaseAttachmentsMatch = pathname.match(/^\/api\/purchases\/([^/]+)\/attachments$/);
  if (purchaseAttachmentsMatch) {
    const purchaseId = purchaseAttachmentsMatch[1]!;
    if (method === "GET") {
      authorize(db, request, "Purchases", "VIEW");
      requirePurchase(db, purchaseId);
      return jsonResponse(getPurchaseAttachments(db, purchaseId));
    }
    if (method === "POST") {
      const user = authorize(db, request, "Purchases", "CREATE");
      requirePurchase(db, purchaseId);
      const attachment = validatePurchaseAttachment(await request.json());
      const attId = uid("att");
      savePurchaseAttachment(db, {
        ...attachment,
        id: attId,
        purchaseId,
        createdAt: new Date().toISOString(),
      });
      logAudit(db, {
        userId: user.id,
        userName: user.name,
        action: "PURCHASE_ATTACHMENT_CREATE",
        module: "PURCHASES",
        recordId: purchaseId,
        newValue: { attachmentId: attId, fileName: attachment.fileName, fileSize: attachment.fileSize },
      });
      return jsonResponse({ success: true, id: attId }, 201);
    }
  }

  // DELETE /api/purchases/:purchaseId/attachments/:id, or /api/purchases/attachments/:id
  const attachmentDeleteMatch = pathname.match(/^\/api\/purchases\/(?:([^/]+)\/)?attachments\/([^/]+)$/);
  if (attachmentDeleteMatch && method === "DELETE") {
    const user = authorize(db, request, "Purchases", "DELETE");
    const id = attachmentDeleteMatch[2]!;
    const attachment = db.prepare(
      "SELECT purchase_id, file_name, file_size FROM purchase_attachments WHERE id = ?"
    ).get(id) as any;
    if (!attachment || (attachmentDeleteMatch[1] && attachment.purchase_id !== attachmentDeleteMatch[1])) {
      return errorResponse("Attachment not found", 404, "NOT_FOUND");
    }
    deletePurchaseAttachment(db, id);
    logAudit(db, {
      userId: user.id,
      userName: user.name,
      action: "PURCHASE_ATTACHMENT_DELETE",
      module: "PURCHASES",
      recordId: attachment.purchase_id,
      oldValue: { attachmentId: id, fileName: attachment.file_name, fileSize: attachment.file_size },
    });
    return jsonResponse({ success: true, id });
  }

  // Purchase Payments
  const purchasePaymentsMatch = pathname.match(/^\/api\/purchases\/([^/]+)\/payments$/);
  if (purchasePaymentsMatch) {
    const purchaseId = purchasePaymentsMatch[1]!;
    if (method === "GET") {
      authorize(db, request, "Purchases", "VIEW");
      requirePurchase(db, purchaseId);
      return jsonResponse(getPurchasePayments(db, purchaseId));
    }
    if (method === "POST") {
      authorize(db, request, "Purchases", "VIEW");
      const user = authorize(db, request, "Payments", "CREATE");
      requirePurchase(db, purchaseId);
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
        user: user.name,
      });
      return jsonResponse(result, 201);
    }
  }

  const purchasePaymentDeleteMatch = pathname.match(/^\/api\/purchases\/([^/]+)\/payments\/([^/]+)$/);
  if (purchasePaymentDeleteMatch && method === "DELETE") {
    const user = authorize(db, request, "Payments", "DELETE");
    const [, purchaseId, paymentId] = purchasePaymentDeleteMatch as unknown as [string, string, string];
    requirePurchase(db, purchaseId);
    return jsonResponse(deletePurchasePayment(db, paymentId, undefined, user.name, purchaseId));
  }

  // Complete a pending Quick Stock purchase (OWNER / ADMIN only, enforced by the service too)
  const purchaseCompleteMatch = pathname.match(/^\/api\/purchases\/([^/]+)$/);
  if (purchaseCompleteMatch && method === "PATCH") {
    const user = getSessionUser(db, request);
    if (!user) return errorResponse("Authentication required", 401, "UNAUTHORIZED");
    if (!["OWNER", "ADMIN"].includes(user.role.toUpperCase())) {
      return errorResponse("Only OWNER or ADMIN can complete pending purchases", 403, "FORBIDDEN");
    }
    const body = await request.json();
    const attachments = validatePurchaseAttachments(body?.attachments);
    return jsonResponse(completePendingPurchase(db, purchaseCompleteMatch[1]!, { ...body, attachments }, user));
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
    authorize(db, request, "Purchases", "VIEW");
    const id = purchaseMatch[1]!;
    const purchase = getPurchaseById(db, id);
    if (!purchase) return errorResponse("Purchase not found", 404, "NOT_FOUND");
    return jsonResponse(purchase);
  }

  return null;
}
