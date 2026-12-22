import { getSales } from "../repositories/repository";
import {
  createSale,
  getCancelledBills,
  getSaleById,
  updateInvoiceNote,
} from "../services/salesService";
import { errorResponse, jsonResponse, type RouteContext } from "./types";

export async function salesRoutes({ request, pathname, method, db }: RouteContext): Promise<Response | null> {
  const url = new URL(request.url);

  // Cancelled Bills endpoint
  if (pathname === "/api/sales/cancelled" && method === "GET") {
    return jsonResponse(getCancelledBills(db));
  }

  // Sales collection
  if (pathname === "/api/sales") {
    if (method === "GET") {
      const status = url.searchParams.get("status") || undefined;
      const includeCancelled = url.searchParams.get("includeCancelled") === "true";
      return jsonResponse(getSales(db, { status, includeCancelled }));
    }
    if (method === "POST") {
      const body = await request.json();
      return jsonResponse(createSale(db, body), 201);
    }
  }

  // Sale cancellation must use administrator OTP authorization.
  const saleCancelMatch = pathname.match(/^\/api\/sales\/([^/]+)\/cancel$/);
  const saleDeleteMatch = pathname.match(/^\/api\/sales\/([^/]+)$/);
  const saleVoidMatch = pathname.match(/^\/api\/sales\/([^/]+)\/void$/);

  if (
    (saleCancelMatch && method === "POST") ||
    (saleDeleteMatch && method === "DELETE") ||
    (saleVoidMatch && method === "POST")
  ) {
    return errorResponse(
      "Sale bill cancellation requires administrator OTP verification.",
      403,
      "OTP_REQUIRED"
    );
  }

  // Update Customer Note
  const saleNoteMatch = pathname.match(/^\/api\/sales\/([^/]+)\/note$/);
  if (saleNoteMatch && (method === "PATCH" || method === "POST")) {
    const id = saleNoteMatch[1];
    const body = await request.json();
    updateInvoiceNote(db, id, body.customerNote || body.note || "", body.user || "Admin");
    return jsonResponse({ success: true, id, customerNote: body.customerNote || body.note || "" });
  }

  // Single Sale
  const saleMatch = pathname.match(/^\/api\/sales\/([^/]+)$/);
  if (saleMatch && method === "GET") {
    const id = saleMatch[1];
    const sale = getSaleById(db, id);
    if (!sale) return errorResponse("Sale not found", 404, "NOT_FOUND");
    return jsonResponse(sale);
  }

  return null;
}
