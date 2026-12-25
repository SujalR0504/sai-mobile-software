import type { DatabaseSync } from "node:sqlite";
import type { DB } from "../../../shared/types";
import { HttpError } from "../services/httpError";
import { checkPermission } from "../services/permissionService";
import { getSessionUser, type SessionUser } from "../services/sessionService";

/** The only endpoints reachable without a session. Everything else is denied by default. */
const PUBLIC_ENDPOINTS = new Set([
  "GET /api/health",
  "GET /api/auth/setup-status",
  "GET /api/auth/me",
  "POST /api/auth/login",
  "POST /api/auth/logout",
  "POST /api/auth/first-owner",
]);

/** Destructive, bulk-export and privilege-granting endpoints. */
const ADMIN_ONLY = ["/api/wipe", "/api/reset", "/api/cloud", "/api/permissions/employee", "/api/audit-logs"];

/** Reads that return the same records as a section of /api/db, with the module that guards them. */
const READ_MODULES: Array<[prefix: string, module: string]> = [
  ["/api/customers", "Customers"],
  ["/api/ledgers/customer", "Customers"],
  ["/api/dealers", "Dealers"],
  ["/api/suppliers", "Dealers"],
  ["/api/ledgers/supplier", "Dealers"],
  ["/api/sales", "Sales"],
  ["/api/invoices", "Sales"],
  ["/api/credit-notes", "Credit Notes"],
  ["/api/debit-notes", "Debit Notes"],
  ["/api/employees", "Employees"],
  ["/api/payroll", "Payroll"],
  ["/api/cashbook", "Cashbook"],
  ["/api/expenses", "Expenses"],
  ["/api/payments", "Payments"],
  ["/api/reports", "Reports"],
  ["/api/valuation", "Reports"],
];

const under = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);

export const isAdmin = (user: SessionUser) => ["OWNER", "ADMIN"].includes(user.role.toUpperCase());

/** Runs before every route handler. Throws 401/403 when the request may not proceed. */
export function enforceAccess(db: DatabaseSync, request: Request, method: string, pathname: string): void {
  if (PUBLIC_ENDPOINTS.has(`${method} ${pathname}`)) return;

  const user = getSessionUser(db, request);
  if (!user) throw new HttpError("Authentication required", 401, "UNAUTHORIZED");
  if (isAdmin(user)) return;

  const forbid = () => {
    throw new HttpError("You do not have permission for this action.", 403, "FORBIDDEN");
  };
  if (ADMIN_ONLY.some((prefix) => under(pathname, prefix))) forbid();
  if (under(pathname, "/api/settings") && method !== "GET" && !checkPermission(db, user.id, "Settings", "EDIT")) forbid();
  if (method === "GET") {
    const rule = READ_MODULES.find(([prefix]) => under(pathname, prefix));
    if (rule && !checkPermission(db, user.id, rule[1], "VIEW")) forbid();
  }
}

const DB_SECTIONS: Array<[section: keyof DB, module: string]> = [
  ["customers", "Customers"],
  ["customerLedger", "Customers"],
  ["suppliers", "Dealers"],
  ["supplierLedger", "Dealers"],
  ["sales", "Sales"],
  ["purchases", "Purchases"],
  ["purchaseAttachments", "Purchases"],
  ["creditNotes", "Credit Notes"],
  ["debitNotes", "Debit Notes"],
  ["repairs", "Repairs"],
  ["expenses", "Expenses"],
  ["payments", "Payments"],
  ["employees", "Employees"],
  ["attendance", "Attendance"],
  ["payroll", "Payroll"],
  ["cashbook", "Cashbook"],
];

/** Empties the sections of the app data that this user's role may not view. */
export function limitToUser(db: DatabaseSync, user: SessionUser, data: DB): DB {
  if (isAdmin(user)) return data;
  const limited: any = { ...data, auditLogs: [] };
  for (const [section, module] of DB_SECTIONS) {
    if (!checkPermission(db, user.id, module, "VIEW")) limited[section] = [];
  }
  return limited;
}
