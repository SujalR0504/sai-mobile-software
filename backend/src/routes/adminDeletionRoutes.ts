import crypto from "node:crypto";
import { getSessionUser } from "../services/sessionService";
import { deleteCustomer } from "../services/duesAndPaymentsService";
import { cancelSaleInvoice } from "../services/salesService";
import { errorResponse, jsonResponse, type RouteContext } from "./types";

const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_COOLDOWN_MS = 60 * 1000;
const OTP_RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_USER_OTP_REQUESTS = 5;
const MAX_GLOBAL_OTP_REQUESTS = 10;
const MAX_ATTEMPTS = 5;

function getOtpHash(otp: string): string {
  const secret = process.env.ADMIN_OTP_HMAC_SECRET;
  if (!secret) throw new Error("OTP security configuration is missing");

  return crypto.createHmac("sha256", secret).update(otp).digest("hex");
}

function safeCompare(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");

  return left.length === right.length &&
    left.length > 0 &&
    crypto.timingSafeEqual(left, right);
}

function getAuthorizedUser(db: any, request: Request) {
  const user = getSessionUser(db, request);

  if (!user) {
    return { error: "Authentication required", status: 401 };
  }

  if (!["OWNER", "ADMIN"].includes(String(user.role).toUpperCase())) {
    return { error: "Only OWNER or ADMIN can perform deletion", status: 403 };
  }

  return { user };
}

async function sendOtp(email: string, otp: string) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;

  if (!apiKey || !from || !email) {
    throw new Error("Email OTP configuration is incomplete");
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [email],
      subject: "Sai Mobile ERP - Deletion Authorization OTP",
      text: `Your deletion authorization OTP is ${otp}. It expires in 5 minutes. Do not share this OTP with anyone.`,
      html: `
        <!DOCTYPE html>
        <html>
        <body style="margin:0;padding:0;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;">
          <div style="max-width:520px;margin:35px auto;padding:20px;">
            <div style="background:#ffffff;border-radius:14px;padding:35px 28px;text-align:center;border:1px solid #e5e7eb;">

              <div style="font-size:25px;font-weight:700;color:#111827;">
                Sai Mobile ERP
              </div>

              <div style="margin-top:28px;font-size:22px;font-weight:700;color:#111827;">
                Deletion Authorization
              </div>

              <p style="color:#6b7280;font-size:15px;line-height:1.6;">
                A deletion operation has been requested from your Sai Mobile ERP account.
                Use the OTP below to authorize this operation.
              </p>

              <div style="margin:28px 0;padding:20px;background:#f3f4f6;border-radius:10px;">
                <div style="font-size:12px;color:#6b7280;letter-spacing:2px;font-weight:600;">
                  YOUR VERIFICATION CODE
                </div>
                <div style="margin-top:12px;font-size:36px;font-weight:700;letter-spacing:9px;color:#111827;">
                  ${otp}
                </div>
              </div>

              <p style="font-size:14px;color:#374151;">
                This OTP is valid for <strong>5 minutes</strong>.
              </p>

              <div style="margin-top:25px;padding:15px;background:#fff7ed;border-radius:8px;text-align:left;">
                <p style="margin:0;color:#9a3412;font-size:13px;line-height:1.6;">
                  <strong>Security notice:</strong> Never share this OTP with anyone.
                  If you did not request this operation, do not authorize it.
                </p>
              </div>

              <p style="margin-top:30px;font-size:12px;color:#9ca3af;">
                This is an automated email from Sai Mobile ERP. Please do not reply.
              </p>

            </div>
          </div>
        </body>
        </html>
      `,
    }),
  });

  if (!response.ok) {
    console.error("Deletion OTP email failed:", response.status);
    throw new Error("Unable to send OTP email. Please try again.");
  }
}

function countProductReferences(db: any, productId: string): number {
  const tables = db.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
  `).all() as Array<{ name: string }>;

  let total = 0;

  for (const { name } of tables) {
    const columns = db.prepare(`PRAGMA table_info("${name.replace(/"/g, '""')}")`)
      .all() as Array<{ name: string }>;

    if (!columns.some((column) => column.name === "product_id")) continue;

    const safeName = name.replace(/"/g, '""');
    const result = db.prepare(
      `SELECT COUNT(*) AS count FROM "${safeName}" WHERE product_id = ?`
    ).get(productId) as { count: number };

    total += Number(result?.count || 0);
  }

  return total;
}

function countModelReferences(db: any, modelId: string): number {
  const productCount = Number(
    (db.prepare("SELECT COUNT(*) AS count FROM products WHERE model_id = ?")
      .get(modelId) as any)?.count || 0
  );

  const variantCount = Number(
    (db.prepare("SELECT COUNT(*) AS count FROM product_variants WHERE model_id = ?")
      .get(modelId) as any)?.count || 0
  );

  return productCount + variantCount;
}

function getRecord(db: any, action: string, recordId: string) {
  const tables: Record<string, string> = {
    DELETE_PRODUCT: "products",
    DELETE_MODEL: "models",
    DELETE_CUSTOMER: "customers",
    CANCEL_SALE: "sales",
    DELETE_PURCHASE: "purchases",
  };

  const table = tables[action];
  if (!table) return null;

  return db.prepare(`SELECT * FROM "${table}" WHERE id = ?`).get(recordId) as any;
}

export async function adminDeletionRoutes({
  request,
  pathname,
  method,
  db,
}: RouteContext): Promise<Response | null> {
  if (
    pathname !== "/api/admin-deletions/request-otp" &&
    pathname !== "/api/admin-deletions/confirm"
  ) {
    return null;
  }

  if (method !== "POST") {
    return errorResponse("Method not allowed", 405);
  }

  const authorization = getAuthorizedUser(db, request);

  if ("error" in authorization) {
    return errorResponse(authorization.error, authorization.status);
  }

  const user = authorization.user;

  try {
    const body = await request.json() as {
      action?: string;
      recordId?: string;
      reason?: string;
      otp?: string;
      force?: boolean;
    };

    const action = String(body.action || "").toUpperCase();
    const recordId = String(body.recordId || "").trim();
    const reason = String(body.reason || "").trim();

    if (!["DELETE_PRODUCT", "DELETE_MODEL", "DELETE_CUSTOMER", "CANCEL_SALE", "DELETE_PURCHASE"].includes(action)) {
      return errorResponse("Invalid authorization action", 400);
    }

    if (!recordId || recordId.length > 150) {
      return errorResponse("Invalid record ID", 400);
    }

    if (reason.length < 5 || reason.length > 500) {
      return errorResponse("Reason must contain 5 to 500 characters", 400);
    }

    const now = new Date();
    const nowIso = now.toISOString();

    if (pathname.endsWith("/request-otp")) {
      const recipient = process.env.ADMIN_OTP_EMAIL;
      const otp = crypto.randomInt(100000, 1000000).toString();
      const otpId = crypto.randomUUID();
      const expiresAt = new Date(now.getTime() + OTP_TTL_MS).toISOString();

      if (!recipient) {
        return errorResponse("OTP recipient is not configured", 500);
      }

      db.exec("BEGIN IMMEDIATE");

      try {
        const record = getRecord(db, action, recordId);

        if (!record) {
          db.exec("ROLLBACK");
          return errorResponse("Record not found", 404);
        }

        const windowStart = new Date(
          now.getTime() - OTP_RATE_WINDOW_MS
        ).toISOString();

        const userRequestCount = Number(
          (db.prepare(`
            SELECT COUNT(*) AS total
            FROM deletion_otps
            WHERE user_id = ? AND created_at >= ?
          `).get(user.id, windowStart) as { total: number }).total
        );

        if (userRequestCount >= MAX_USER_OTP_REQUESTS) {
          db.exec("ROLLBACK");
          return errorResponse(
            "OTP request limit reached. Try again after 15 minutes.",
            429
          );
        }

        const globalRequestCount = Number(
          (db.prepare(`
            SELECT COUNT(*) AS total
            FROM deletion_otps
            WHERE created_at >= ?
          `).get(windowStart) as { total: number }).total
        );

        if (globalRequestCount >= MAX_GLOBAL_OTP_REQUESTS) {
          db.exec("ROLLBACK");
          return errorResponse(
            "Administrator OTP email limit reached. Try again after 15 minutes.",
            429
          );
        }

        const previous = db.prepare(`
          SELECT last_sent_at
          FROM deletion_otps
          WHERE user_id = ? AND action = ? AND record_id = ?
          ORDER BY created_at DESC
          LIMIT 1
        `).get(user.id, action, recordId) as { last_sent_at: string } | undefined;

        if (
          previous &&
          now.getTime() - new Date(previous.last_sent_at).getTime() < OTP_COOLDOWN_MS
        ) {
          db.exec("ROLLBACK");
          return errorResponse("Please wait 60 seconds before requesting another OTP", 429);
        }

        db.prepare(`
          UPDATE deletion_otps
          SET used_at = ?
          WHERE user_id = ? AND action = ? AND record_id = ?
            AND used_at IS NULL
        `).run(nowIso, user.id, action, recordId);

        db.prepare(`
          INSERT INTO deletion_otps (
            id, user_id, action, record_id, reason,
            otp_hash, expires_at, attempts, used_at,
            last_sent_at, created_at, options_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?)
        `).run(
          otpId,
          user.id,
          action,
          recordId,
          reason,
          getOtpHash(otp),
          expiresAt,
          nowIso,
          nowIso,
          JSON.stringify({
            force: action === "DELETE_CUSTOMER" && body.force === true,
          }),
        );

        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }

      try {
        await sendOtp(recipient, otp);
      } catch (error) {
        db.prepare(`
          UPDATE deletion_otps SET used_at = ?
          WHERE id = ? AND used_at IS NULL
        `).run(new Date().toISOString(), otpId);

        throw error;
      }

      return jsonResponse({
        success: true,
        message: "OTP sent to the configured administrator email",
        expiresInSeconds: 300,
        resendAfterSeconds: 60,
      });
    }

    const otp = String(body.otp || "").trim();

    if (!/^\d{6}$/.test(otp)) {
      return errorResponse("Enter a valid 6-digit OTP", 400);
    }

    let resultAction = "";
    let resultMessage = "";
    let verifiedOptions: { force?: boolean } = {};
    let customerDeletionResult: ReturnType<typeof deleteCustomer> | null = null;
    let saleCancellationResult: ReturnType<typeof cancelSaleInvoice> | null = null;
    let failure: { message: string; status: number } | null = null;

    db.exec("BEGIN IMMEDIATE");

    try {
      const otpRow = db.prepare(`
        SELECT *
        FROM deletion_otps
        WHERE user_id = ? AND action = ? AND record_id = ?
          AND reason = ? AND used_at IS NULL
        ORDER BY created_at DESC
        LIMIT 1
      `).get(user.id, action, recordId, reason) as any;

      if (!otpRow) {
        failure = { message: "OTP not found. Request a new OTP.", status: 400 };
        db.exec("COMMIT");
      } else if (new Date(otpRow.expires_at).getTime() <= Date.now()) {
        db.prepare("UPDATE deletion_otps SET used_at = ? WHERE id = ?")
          .run(nowIso, otpRow.id);
        failure = { message: "OTP expired. Request a new OTP.", status: 400 };
        db.exec("COMMIT");
      } else if (Number(otpRow.attempts) >= MAX_ATTEMPTS) {
        failure = { message: "Maximum OTP attempts exceeded. Request a new OTP.", status: 429 };
        db.exec("COMMIT");
      } else if (!safeCompare(getOtpHash(otp), otpRow.otp_hash)) {
        db.prepare(`
          UPDATE deletion_otps
          SET attempts = attempts + 1,
              used_at = CASE WHEN attempts + 1 >= ? THEN ? ELSE used_at END
          WHERE id = ?
        `).run(MAX_ATTEMPTS, nowIso, otpRow.id);

        failure = { message: "Incorrect OTP", status: 400 };
        db.exec("COMMIT");
      } else {
        const current = getRecord(db, action, recordId);

        if (!current) {
          db.exec("ROLLBACK");
          return errorResponse("Record no longer exists", 404);
        }

        if (action === "DELETE_CUSTOMER") {
          // Customer deletion and OTP consumption share this transaction.
          verifiedOptions = JSON.parse(otpRow.options_json || "{}");

          customerDeletionResult = deleteCustomer(
            db,
            recordId,
            verifiedOptions.force === true,
            user.name,
            reason,
            false,
          );

          const consumedOtp = db.prepare(`
            UPDATE deletion_otps SET used_at = ?
            WHERE id = ? AND used_at IS NULL
          `).run(nowIso, otpRow.id);

          if (Number(consumedOtp.changes) !== 1) {
            throw new Error("OTP could not be consumed. Operation cancelled.");
          }

          db.exec("COMMIT");

          resultAction = "DELETED";
          resultMessage = "Customer deleted after OTP verification.";
        } else {
          if (action === "CANCEL_SALE") {
            // Run cancellation inside this transaction. The service must
            // not start or commit a nested transaction.
            saleCancellationResult = cancelSaleInvoice(
              db,
              recordId,
              reason,
              user.name,
              undefined,
              false,
            );

            resultAction = "CANCELLED";
            resultMessage = "Sale bill cancelled after OTP verification.";
          } else if (action === "DELETE_PURCHASE") {
            // Deliberately conservative: only fully unpaid bills containing
            // serialized products whose every unit is still available can be removed.
            // Any financial or downstream history blocks deletion.
            const purchase = current;
            const paymentCount = Number((db.prepare(
              "SELECT COUNT(*) AS n FROM payments WHERE ref_id = ?"
            ).get(recordId) as any)?.n || 0);
            const returnCount = Number((db.prepare(
              "SELECT COUNT(*) AS n FROM returns WHERE type = 'purchase' AND ref_id = ?"
            ).get(recordId) as any)?.n || 0);
            const debitNoteCount = Number((db.prepare(
              "SELECT COUNT(*) AS n FROM debit_notes WHERE purchase_id = ?"
            ).get(recordId) as any)?.n || 0);
            const allocationCount = Number((db.prepare(
              "SELECT COUNT(*) AS n FROM note_allocations WHERE purchase_id = ?"
            ).get(recordId) as any)?.n || 0);
            const ledgerCount = Number((db.prepare(
              "SELECT COUNT(*) AS n FROM supplier_ledger WHERE reference_id = ? AND type <> 'PURCHASE'"
            ).get(recordId) as any)?.n || 0);
            const accountTxnCount = Number((db.prepare(
              "SELECT COUNT(*) AS n FROM payment_account_transactions WHERE reference_id = ? AND reference_type = 'PURCHASE'"
            ).get(recordId) as any)?.n || 0);
            const cashbookCount = Number((db.prepare(
              "SELECT COUNT(*) AS n FROM cashbook WHERE reference_id = ?"
            ).get(recordId) as any)?.n || 0);
            const otherMovementCount = Number((db.prepare(
              "SELECT COUNT(*) AS n FROM stock_movements WHERE reference_id = ? AND movement_type <> 'PURCHASE'"
            ).get(recordId) as any)?.n || 0);
            const untrackedCount = Number((db.prepare(`
              SELECT COUNT(*) AS n
              FROM purchase_items pi
              JOIN products p ON p.id = pi.product_id
              WHERE pi.purchase_id = ? AND COALESCE(p.tracked, 0) = 0
            `).get(recordId) as any)?.n || 0);
            const unavailableUnits = Number((db.prepare(`
              SELECT COUNT(*) AS n
              FROM units u
              WHERE u.purchase_id = ?
                AND (LOWER(COALESCE(u.status, '')) NOT IN ('available', 'in_stock')
                     OR u.sale_id IS NOT NULL OR u.customer_id IS NOT NULL)
            `).get(recordId) as any)?.n || 0);
            const expectedTrackedQty = Number((db.prepare(`
              SELECT COALESCE(SUM(pi.qty), 0) AS n
              FROM purchase_items pi JOIN products p ON p.id = pi.product_id
              WHERE pi.purchase_id = ? AND COALESCE(p.tracked, 0) = 1
            `).get(recordId) as any)?.n || 0);
            const actualUnitQty = Number((db.prepare(
              "SELECT COUNT(*) AS n FROM units WHERE purchase_id = ?"
            ).get(recordId) as any)?.n || 0);

            if (Number(purchase.paid || 0) > 0 || paymentCount || returnCount || debitNoteCount || allocationCount || ledgerCount || accountTxnCount || cashbookCount || otherMovementCount) {
              throw new Error("Purchase bill cannot be deleted because payment, financial, or downstream stock history is linked. Reverse/reconcile it first.");
            }
            if (untrackedCount > 0 || expectedTrackedQty !== actualUnitQty || unavailableUnits > 0) {
              throw new Error("Purchase bill cannot be deleted safely. It contains non-serialized stock, missing units, or IMEIs that are no longer available.");
            }

            db.prepare("DELETE FROM stock_movements WHERE reference_id = ? AND movement_type = 'PURCHASE'").run(recordId);
            db.prepare("DELETE FROM supplier_ledger WHERE reference_id = ? AND type = 'PURCHASE'").run(recordId);
            db.prepare("DELETE FROM units WHERE purchase_id = ?").run(recordId);
            // Keep tracked-product purchase cost aligned with remaining available units.
            const affectedProducts = db.prepare(
              "SELECT DISTINCT product_id FROM purchase_items WHERE purchase_id = ?"
            ).all(recordId) as Array<{ product_id: string }>;
            for (const { product_id } of affectedProducts) {
              const product = db.prepare(
                "SELECT tracked FROM products WHERE id = ?"
              ).get(product_id) as { tracked: number } | undefined;
              if (product?.tracked) {
                const remaining = db.prepare(`
                  SELECT COUNT(*) AS unit_count,
                         COALESCE(SUM(CASE WHEN cost_price > 0 THEN cost_price ELSE purchase_price END), 0) AS total_cost
                  FROM units
                  WHERE product_id = ? AND LOWER(COALESCE(status, '')) = 'available'
                    AND NOT EXISTS (
                      SELECT 1 FROM purchases pp
                      WHERE pp.id = units.purchase_id AND pp.details_status = 'PENDING'
                        AND units.cost_price <= 0 AND units.purchase_price <= 0
                    )
                `).get(product_id) as { unit_count: number; total_cost: number };
                if (Number(remaining.unit_count) > 0) {
                  db.prepare("UPDATE products SET purchase_price = ? WHERE id = ?").run(
                    Math.round((Number(remaining.total_cost) / Number(remaining.unit_count)) * 100) / 100,
                    product_id,
                  );
                }
              }
            }
            db.prepare("DELETE FROM purchase_attachments WHERE purchase_id = ?").run(recordId);
            db.prepare("DELETE FROM purchase_items WHERE purchase_id = ?").run(recordId);
            db.prepare("DELETE FROM purchases WHERE id = ?").run(recordId);
            db.prepare(`
              INSERT INTO audit_logs (
                id, business_id, user_id, user_name, action, module,
                record_id, old_value, new_value, reason, admin_approved_by, created_at
              ) VALUES (?, ?, ?, ?, 'DELETE_PURCHASE', 'PURCHASES', ?, ?, ?, ?, ?, ?)
            `).run(
              crypto.randomUUID(), purchase.business_id || null, user.id, user.name,
              recordId, JSON.stringify(purchase), JSON.stringify({ deleted: true }),
              reason, user.id, nowIso,
            );
            resultAction = "DELETED";
            resultMessage = "Purchase bill deleted after OTP verification. Stock and audit records were handled transactionally.";
          } else if (action === "DELETE_PRODUCT") {
            const historyCount = countProductReferences(db, recordId);

            if (historyCount > 0) {
              db.prepare(`
                UPDATE products SET is_active = 0 WHERE id = ?
              `).run(recordId);

              resultAction = "ARCHIVED";
              resultMessage = "Product archived. Historical records were preserved.";
            } else {
              db.prepare("DELETE FROM products WHERE id = ?").run(recordId);

              resultAction = "DELETED";
              resultMessage = "Product permanently deleted.";
            }
          } else {
            const linkedCount = countModelReferences(db, recordId);

            if (linkedCount > 0) {
              db.prepare("UPDATE models SET active = 0 WHERE id = ?").run(recordId);

              resultAction = "DEACTIVATED";
              resultMessage = "Model deactivated because linked products or variants exist.";
            } else {
              db.prepare("DELETE FROM models WHERE id = ?").run(recordId);

              resultAction = "DELETED";
              resultMessage = "Model permanently deleted.";
            }
          }

          if (action === "DELETE_PRODUCT" || action === "DELETE_MODEL") {
            db.prepare(`
              INSERT INTO audit_logs (
                id, business_id, user_id, user_name,
                action, module, record_id, old_value,
                new_value, reason, admin_approved_by, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
              crypto.randomUUID(),
              current.business_id || null,
              user.id,
              user.name,
              resultAction,
              action === "DELETE_PRODUCT" ? "Products" : "Models",
              recordId,
              JSON.stringify(current),
              JSON.stringify({ action: resultAction }),
              reason,
              user.id,
              nowIso,
            );
          }

          // Consume OTP only after the protected operation succeeds.
          // Both changes commit together.
          const consumedOtp = db.prepare(`
            UPDATE deletion_otps SET used_at = ?
            WHERE id = ? AND used_at IS NULL
          `).run(nowIso, otpRow.id);

          if (Number(consumedOtp.changes) !== 1) {
            throw new Error(
              "OTP could not be consumed. Operation cancelled."
            );
          }

          db.exec("COMMIT");
        }
      }
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {}
      throw error;
    }

    if (failure) {
      return errorResponse(failure.message, failure.status);
    }

    if (action === "DELETE_CUSTOMER") {
      if (!customerDeletionResult) {
        throw new Error("Customer deletion was not completed.");
      }

      return jsonResponse({
        success: true,
        ...customerDeletionResult,
        action: "DELETED",
        message: verifiedOptions.force
          ? "Customer force-deleted after OTP verification."
          : "Customer deleted after OTP verification.",
      });
    }

    if (action === "CANCEL_SALE") {
      if (!saleCancellationResult) {
        throw new Error("Sale cancellation was not completed.");
      }

      return jsonResponse({
        success: true,
        ...saleCancellationResult,
        action: "CANCELLED",
        message: "Sale bill cancelled after OTP verification.",
      });
    }

    return jsonResponse({
      success: true,
      id: recordId,
      action: resultAction,
      message: resultMessage,
    });
  } catch (error: any) {
    console.error("Admin deletion error:", error);
    return errorResponse(error?.message || "Deletion operation failed", 500);
  }
}
