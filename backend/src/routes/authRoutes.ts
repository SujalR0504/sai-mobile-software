import crypto from "node:crypto";
import {
  setAdminPin,
  verifyAdminPin,
  type RestrictedAction,
} from "../services/adminAuthService";
import { errorResponse, jsonResponse, type RouteContext } from "./types";
import {
  createSession,
  getSessionUser,
  revokeSession,
  clearSessionCookie,
} from "../services/sessionService";

function sessionResponse(data: unknown, status: number, cookie: string): Response {
  const response = jsonResponse(data, status);
  const headers = new Headers(response.headers);
  headers.append("Set-Cookie", cookie);

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

function verifyPassword(password: string, stored: string): boolean {
  try {
    const [algorithm, salt, expected] = stored.split(":");
    if (algorithm !== "scrypt" || !salt || !expected) return false;

    const actual = crypto.scryptSync(password, salt, 64);
    const expectedBuffer = Buffer.from(expected, "hex");

    return actual.length === expectedBuffer.length &&
      crypto.timingSafeEqual(actual, expectedBuffer);
  } catch {
    return false;
  }
}

function ownerUser(user: any) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    branchId: user.branch_id || "branch_01",
  };
}

export async function authRoutes({
  request,
  pathname,
  method,
  db,
}: RouteContext): Promise<Response | null> {
  if (pathname === "/api/auth/setup-status" && method === "GET") {
    const users = db.prepare("SELECT COUNT(*) AS count FROM users").get() as any;
    const pins = db.prepare("SELECT COUNT(*) AS count FROM admin_pins").get() as any;

    const shop = db.prepare("SELECT shop_name, logo_url FROM settings WHERE id = 'shop'").get() as any;

    return jsonResponse({
      shopName: shop?.shop_name || "",
      logoUrl: shop?.logo_url || "",
      setupRequired: Number(users.count) === 0 && Number(pins.count) === 0,
    });
  }

  if (pathname === "/api/auth/first-owner" && method === "POST") {
    const body = await request.json() as any;
    const name = String(body.name || "").trim();
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const pin = String(body.pin || "");

    if (name.length < 2) return errorResponse("Enter a valid owner name", 400);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return errorResponse("Enter a valid email address", 400);
    }
    if (password.length < 8) {
      return errorResponse("Password must be at least 8 characters", 400);
    }
    if (!/^\d{4}$/.test(pin)) {
      return errorResponse("Admin PIN must contain exactly 4 digits", 400);
    }

    try {
      db.exec("BEGIN IMMEDIATE");

      const users = db.prepare("SELECT COUNT(*) AS count FROM users").get() as any;
      const pins = db.prepare("SELECT COUNT(*) AS count FROM admin_pins").get() as any;

      if (Number(users.count) !== 0 || Number(pins.count) !== 0) {
        db.exec("ROLLBACK");
        return errorResponse("Owner setup has already been completed", 409, "SETUP_COMPLETED");
      }

      const now = new Date().toISOString();
      const userId = crypto.randomUUID();
      const businessId = "biz_default";
      const branchId = "branch_01";

      db.prepare(`
        INSERT INTO businesses (id, name, owner_id, created_at)
        VALUES (?, 'My Business', ?, ?)
      `).run(businessId, userId, now);

      db.prepare(`
        INSERT INTO branches (
          id, business_id, name, code, address, phone,
          latitude, longitude, allowed_radius_meters, created_at
        ) VALUES (?, ?, 'Main Branch', 'BR-01', '', '', 0, 0, 200, ?)
      `).run(branchId, businessId, now);

      db.prepare(`
        INSERT INTO users (
          id, business_id, branch_id, email, password_hash,
          name, role, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'OWNER', 'ACTIVE', ?)
      `).run(userId, businessId, branchId, email, hashPassword(password), name, now);

      setAdminPin(db, pin, name);

      const sessionCookie = createSession(db, userId);

      db.exec("COMMIT");

      return sessionResponse({
        success: true,
        user: {
          id: userId,
          name,
          email,
          role: "OWNER",
          branchId,
        },
      }, 201, sessionCookie);
    } catch (error: any) {
      try { db.exec("ROLLBACK"); } catch {}
      if (String(error?.message || "").includes("UNIQUE")) {
        return errorResponse("This email is already registered", 409);
      }
      throw error;
    }
  }

  if (pathname === "/api/auth/login" && method === "POST") {
    const body = await request.json() as any;

    if (body.pin) {
      const valid = verifyAdminPin(
        db,
        String(body.pin),
        "ADMIN_OVERRIDE",
        "Quick PIN Switch Login",
      );

      if (!valid) {
        return errorResponse("Invalid PIN", 401, "AUTH_INVALID_PIN");
      }

      const user = db.prepare(`
        SELECT * FROM users
        WHERE role = 'OWNER' AND status = 'ACTIVE'
        ORDER BY created_at ASC LIMIT 1
      `).get() as any;

      if (!user) {
        return errorResponse("Owner account is not configured", 401, "OWNER_NOT_CONFIGURED");
      }

      const sessionCookie = createSession(db, user.id);

      return sessionResponse(
        { success: true, user: ownerUser(user) },
        200,
        sessionCookie,
      );
    }

    const identifier = String(body.identifier || body.email || "").trim().toLowerCase();
    const password = String(body.password || "");

    if (!identifier || !password) {
      return errorResponse("Email and password are required", 400);
    }

    const user = db.prepare(`
      SELECT * FROM users
      WHERE LOWER(email) = ? AND status = 'ACTIVE'
      LIMIT 1
    `).get(identifier) as any;

    if (!user || !verifyPassword(password, user.password_hash)) {
      return errorResponse("Invalid email or password", 401, "AUTH_FAILED");
    }

    const sessionCookie = createSession(db, user.id);

    return sessionResponse(
      { success: true, user: ownerUser(user) },
      200,
      sessionCookie,
    );
  }

  if (pathname === "/api/auth/me" && method === "GET") {
    const user = getSessionUser(db, request);

    if (!user) {
      return errorResponse("Authentication required", 401, "UNAUTHORIZED");
    }

    return jsonResponse({ success: true, user });
  }

  if (pathname === "/api/auth/logout" && method === "POST") {
    revokeSession(db, request);

    return sessionResponse(
      { success: true },
      200,
      clearSessionCookie(),
    );
  }

  if (pathname === "/api/auth/verify-pin" && method === "POST") {
    const sessionUser = getSessionUser(db, request);

    if (!sessionUser) {
      return errorResponse("Authentication required", 401, "UNAUTHORIZED");
    }

    const body = await request.json() as any;
    const valid = verifyAdminPin(
      db,
      body.pin,
      body.action as RestrictedAction,
      body.reason || "Admin authorization requested",
      body.recordId,
      sessionUser.id,
      sessionUser.name,
    );

    if (!valid) {
      return errorResponse("Invalid Admin Authorization PIN", 403, "PIN_INVALID");
    }

    return jsonResponse({ success: true, verified: true });
  }

  if (pathname === "/api/auth/set-pin" && method === "POST") {
    const sessionUser = getSessionUser(db, request);

    if (!sessionUser || !["OWNER", "ADMIN"].includes(sessionUser.role)) {
      return errorResponse("Owner authorization required", 403, "FORBIDDEN");
    }

    const body = await request.json() as any;

    if (!/^\d{4,}$/.test(String(body.pin || ""))) {
      return errorResponse("PIN must contain at least 4 digits", 400);
    }
    if (String(body.pin) === "1234") {
      return errorResponse("1234 is the well-known default PIN. Choose a different one.", 400);
    }

    setAdminPin(db, String(body.pin), sessionUser.name);

    return jsonResponse({ success: true });
  }

  return null;
}
