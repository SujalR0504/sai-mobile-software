import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { adminDeletionRoutes } from "../routes/adminDeletionRoutes";
import { createSession } from "../services/sessionService";

describe("Admin OTP Deletion Routes", () => {
  let db: DatabaseSync;
  let cookie: string;
  let sentOtp = "";

  const originalFetch = globalThis.fetch;
  const originalEnv = {
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    RESEND_FROM_EMAIL: process.env.RESEND_FROM_EMAIL,
    ADMIN_OTP_EMAIL: process.env.ADMIN_OTP_EMAIL,
  };

  beforeEach(() => {
    db = new DatabaseSync(":memory:");

    db.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        business_id TEXT NOT NULL,
        branch_id TEXT,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE user_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE deletion_otps (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        action TEXT NOT NULL,
        record_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        otp_hash TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        used_at TEXT,
        last_sent_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        options_json TEXT
      );

      CREATE TABLE products (
        id TEXT PRIMARY KEY,
        business_id TEXT,
        name TEXT NOT NULL,
        model_id TEXT,
        is_active INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE units (
        id TEXT PRIMARY KEY,
        product_id TEXT NOT NULL
      );

      CREATE TABLE models (
        id TEXT PRIMARY KEY,
        business_id TEXT NOT NULL,
        name TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE product_variants (
        id TEXT PRIMARY KEY,
        product_id TEXT NOT NULL,
        model_id TEXT
      );

      CREATE TABLE audit_logs (
        id TEXT PRIMARY KEY,
        business_id TEXT,
        user_id TEXT,
        user_name TEXT,
        action TEXT NOT NULL,
        module TEXT NOT NULL,
        record_id TEXT,
        old_value TEXT,
        new_value TEXT,
        reason TEXT,
        admin_approved_by TEXT,
        created_at TEXT NOT NULL
      );
    `);

    db.prepare(`
      INSERT INTO users (
        id, business_id, branch_id, email,
        password_hash, name, role, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "owner-1",
      "business-1",
      "branch-1",
      "owner@test.local",
      "test-hash",
      "Test Owner",
      "OWNER",
      "ACTIVE",
      new Date().toISOString(),
    );

    cookie = createSession(db, "owner-1").split(";")[0];

    process.env.RESEND_API_KEY = "test-resend-key";
    process.env.RESEND_FROM_EMAIL = "test@example.com";
    process.env.ADMIN_OTP_EMAIL = "admin@test.local";

    sentOtp = "";

    globalThis.fetch = (async (_input: any, init?: any) => {
      const payload = JSON.parse(init.body);
      const match = payload.text.match(/\b(\d{6})\b/);
      sentOtp = match?.[1] || "";

      return new Response(JSON.stringify({ id: "mock-email-id" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;
  });

  afterEach(() => {
    db.close();
    globalThis.fetch = originalFetch;

    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  async function callRoute(
    pathname: string,
    body: Record<string, unknown>,
    authenticated = true,
  ) {
    const request = new Request(`http://localhost${pathname}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(authenticated ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify(body),
    });

    return adminDeletionRoutes({
      request,
      url: new URL(request.url),
      pathname,
      method: "POST",
      db: db as any,
    });
  }

  async function requestOtp(
    action: string,
    recordId: string,
    reason = "Test deletion reason",
  ) {
    const response = await callRoute(
      "/api/admin-deletions/request-otp",
      { action, recordId, reason },
    );

    expect(response?.status).toBe(200);
    expect(sentOtp).toMatch(/^\d{6}$/);

    return { otp: sentOtp, reason };
  }

  test("rejects unauthenticated deletion OTP requests", async () => {
    const response = await callRoute(
      "/api/admin-deletions/request-otp",
      {
        action: "DELETE_PRODUCT",
        recordId: "product-1",
        reason: "Valid test reason",
      },
      false,
    );

    expect(response?.status).toBe(401);
  });

  test("permanently deletes a product with no references and writes audit", async () => {
    db.prepare(`
      INSERT INTO products (id, business_id, name)
      VALUES (?, ?, ?)
    `).run("product-1", "business-1", "Test Product");

    const { otp, reason } = await requestOtp(
      "DELETE_PRODUCT",
      "product-1",
    );

    const response = await callRoute(
      "/api/admin-deletions/confirm",
      {
        action: "DELETE_PRODUCT",
        recordId: "product-1",
        reason,
        otp,
      },
    );

    expect(response?.status).toBe(200);

    const product = db.prepare(
      "SELECT * FROM products WHERE id = ?",
    ).get("product-1");

    expect(product).toBeUndefined();

    const audit = db.prepare(
      "SELECT * FROM audit_logs WHERE record_id = ?",
    ).get("product-1") as any;

    expect(audit).toBeDefined();
    expect(audit.action).toBe("DELETED");
    expect(audit.reason).toBe(reason);
  });

  test("archives a product with unit references and preserves units", async () => {
    db.prepare(`
      INSERT INTO products (id, business_id, name)
      VALUES (?, ?, ?)
    `).run("product-2", "business-1", "Referenced Product");

    db.prepare(`
      INSERT INTO units (id, product_id)
      VALUES (?, ?)
    `).run("unit-1", "product-2");

    const { otp, reason } = await requestOtp(
      "DELETE_PRODUCT",
      "product-2",
    );

    const response = await callRoute(
      "/api/admin-deletions/confirm",
      {
        action: "DELETE_PRODUCT",
        recordId: "product-2",
        reason,
        otp,
      },
    );

    expect(response?.status).toBe(200);

    const product = db.prepare(
      "SELECT is_active FROM products WHERE id = ?",
    ).get("product-2") as any;

    const unit = db.prepare(
      "SELECT id FROM units WHERE id = ?",
    ).get("unit-1");

    expect(product?.is_active).toBe(0);
    expect(unit).toBeDefined();
  });

  test("deactivates a model with linked variants", async () => {
    db.prepare(`
      INSERT INTO models (id, business_id, name)
      VALUES (?, ?, ?)
    `).run("model-1", "business-1", "Test Model");

    db.prepare(`
      INSERT INTO products (id, business_id, name)
      VALUES (?, ?, ?)
    `).run("product-3", "business-1", "Variant Product");

    db.prepare(`
      INSERT INTO product_variants (id, product_id, model_id)
      VALUES (?, ?, ?)
    `).run("variant-1", "product-3", "model-1");

    const { otp, reason } = await requestOtp(
      "DELETE_MODEL",
      "model-1",
    );

    const response = await callRoute(
      "/api/admin-deletions/confirm",
      {
        action: "DELETE_MODEL",
        recordId: "model-1",
        reason,
        otp,
      },
    );

    expect(response?.status).toBe(200);

    const model = db.prepare(
      "SELECT active FROM models WHERE id = ?",
    ).get("model-1") as any;

    expect(model?.active).toBe(0);
  });

  test("rejects an incorrect OTP and increments attempts", async () => {
    db.prepare(`
      INSERT INTO products (id, business_id, name)
      VALUES (?, ?, ?)
    `).run("product-4", "business-1", "OTP Test Product");

    const { reason } = await requestOtp(
      "DELETE_PRODUCT",
      "product-4",
    );

    const response = await callRoute(
      "/api/admin-deletions/confirm",
      {
        action: "DELETE_PRODUCT",
        recordId: "product-4",
        reason,
        otp: "000000",
      },
    );

    expect(response?.status).toBe(400);

    const row = db.prepare(`
      SELECT attempts FROM deletion_otps
      WHERE record_id = ?
    `).get("product-4") as any;

    expect(row.attempts).toBe(1);

    const product = db.prepare(
      "SELECT id FROM products WHERE id = ?",
    ).get("product-4");

    expect(product).toBeDefined();
  });

  test("does not accept an OTP with a different reason", async () => {
    db.prepare(`
      INSERT INTO products (id, business_id, name)
      VALUES (?, ?, ?)
    `).run("product-5", "business-1", "Reason Test Product");

    const { otp } = await requestOtp(
      "DELETE_PRODUCT",
      "product-5",
      "Original valid reason",
    );

    const response = await callRoute(
      "/api/admin-deletions/confirm",
      {
        action: "DELETE_PRODUCT",
        recordId: "product-5",
        reason: "Different valid reason",
        otp,
      },
    );

    expect(response?.status).toBe(400);

    const product = db.prepare(
      "SELECT id FROM products WHERE id = ?",
    ).get("product-5");

    expect(product).toBeDefined();
  });

  test("locks the OTP after five incorrect attempts", async () => {
    db.prepare(`
      INSERT INTO products (id, business_id, name)
      VALUES (?, ?, ?)
    `).run("product-6", "business-1", "Attempt Limit Product");

    const { reason } = await requestOtp(
      "DELETE_PRODUCT",
      "product-6",
    );

    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await callRoute(
        "/api/admin-deletions/confirm",
        {
          action: "DELETE_PRODUCT",
          recordId: "product-6",
          reason,
          otp: "000000",
        },
      );

      expect(response?.status).toBe(400);
    }

    const otpRow = db.prepare(`
      SELECT attempts, used_at
      FROM deletion_otps
      WHERE record_id = ?
    `).get("product-6") as any;

    expect(otpRow.attempts).toBe(5);
    expect(otpRow.used_at).toBeTruthy();

    const product = db.prepare(
      "SELECT id FROM products WHERE id = ?",
    ).get("product-6");

    expect(product).toBeDefined();
  });

  test("rolls back deletion when audit log insertion fails", async () => {
    db.prepare(`
      INSERT INTO products (id, business_id, name)
      VALUES (?, ?, ?)
    `).run("product-7", "business-1", "Audit Rollback Product");

    const { otp, reason } = await requestOtp(
      "DELETE_PRODUCT",
      "product-7",
    );

    db.exec(`
      CREATE TRIGGER reject_deletion_audit
      BEFORE INSERT ON audit_logs
      BEGIN
        SELECT RAISE(ABORT, 'Simulated audit failure');
      END;
    `);

    const response = await callRoute(
      "/api/admin-deletions/confirm",
      {
        action: "DELETE_PRODUCT",
        recordId: "product-7",
        reason,
        otp,
      },
    );

    expect(response?.status).toBe(500);

    const product = db.prepare(
      "SELECT id FROM products WHERE id = ?",
    ).get("product-7");

    expect(product).toBeDefined();

    const otpRow = db.prepare(`
      SELECT used_at
      FROM deletion_otps
      WHERE record_id = ?
    `).get("product-7") as any;

    expect(otpRow.used_at).toBeNull();

    const audit = db.prepare(
      "SELECT id FROM audit_logs WHERE record_id = ?",
    ).get("product-7");

    expect(audit).toBeUndefined();
  });



  test("rolls back deletion when OTP consumption fails", async () => {
    db.prepare(`
      INSERT INTO products (id, business_id, name)
      VALUES (?, ?, ?)
    `).run("product-otp-rollback", "business-1", "OTP Rollback Product");

    const { otp, reason } = await requestOtp(
      "DELETE_PRODUCT",
      "product-otp-rollback",
    );

    // Simulate an OTP update that affects zero rows without raising SQL error.
    db.exec(`
      CREATE TRIGGER reject_otp_consumption
      BEFORE UPDATE OF used_at ON deletion_otps
      WHEN NEW.used_at IS NOT NULL
      BEGIN
        SELECT RAISE(IGNORE);
      END;
    `);

    const response = await callRoute(
      "/api/admin-deletions/confirm",
      {
        action: "DELETE_PRODUCT",
        recordId: "product-otp-rollback",
        reason,
        otp,
      },
    );

    expect(response?.status).toBe(500);

    const product = db.prepare(
      "SELECT id FROM products WHERE id = ?",
    ).get("product-otp-rollback");

    expect(product).toBeDefined();

    const otpRow = db.prepare(`
      SELECT used_at
      FROM deletion_otps
      WHERE record_id = ?
    `).get("product-otp-rollback") as any;

    expect(otpRow.used_at).toBeNull();

    const audit = db.prepare(
      "SELECT id FROM audit_logs WHERE record_id = ?",
    ).get("product-otp-rollback");

    expect(audit).toBeUndefined();
  });

  test("blocks the sixth OTP request by the same administrator within 15 minutes", async () => {
    for (let i = 1; i <= 6; i++) {
      db.prepare(`
        INSERT INTO products (id, business_id, name)
        VALUES (?, ?, ?)
      `).run(`rate-user-${i}`, "business-1", `Rate User ${i}`);
    }

    for (let i = 1; i <= 5; i++) {
      const response = await callRoute(
        "/api/admin-deletions/request-otp",
        {
          action: "DELETE_PRODUCT",
          recordId: `rate-user-${i}`,
          reason: "Rate limit test reason",
        },
      );
      expect(response?.status).toBe(200);
    }

    const sixth = await callRoute(
      "/api/admin-deletions/request-otp",
      {
        action: "DELETE_PRODUCT",
        recordId: "rate-user-6",
        reason: "Rate limit test reason",
      },
    );

    expect(sixth?.status).toBe(429);

    const count = db.prepare(
      "SELECT COUNT(*) AS total FROM deletion_otps",
    ).get() as { total: number };

    expect(Number(count.total)).toBe(5);
  });

  test("blocks the eleventh OTP request globally across administrators", async () => {
    const insertUser = db.prepare(`
      INSERT INTO users (
        id, business_id, branch_id, email,
        password_hash, name, role, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const id of ["owner-2", "owner-3"]) {
      insertUser.run(
        id,
        "business-1",
        "branch-1",
        `${id}@test.local`,
        "test-hash",
        id,
        "ADMIN",
        "ACTIVE",
        new Date().toISOString(),
      );
    }

    for (let i = 1; i <= 11; i++) {
      db.prepare(`
        INSERT INTO products (id, business_id, name)
        VALUES (?, ?, ?)
      `).run(`rate-global-${i}`, "business-1", `Global Rate ${i}`);
    }

    const originalCookie = cookie;

    try {
      const administrators = [
        { id: "owner-1", count: 5 },
        { id: "owner-2", count: 5 },
        { id: "owner-3", count: 1 },
      ];

      let recordNumber = 1;

      for (const administrator of administrators) {
        cookie = createSession(db, administrator.id).split(";")[0];

        for (let i = 0; i < administrator.count; i++) {
          const response = await callRoute(
            "/api/admin-deletions/request-otp",
            {
              action: "DELETE_PRODUCT",
              recordId: `rate-global-${recordNumber}`,
              reason: "Global rate limit test",
            },
          );

          if (recordNumber <= 10) {
            expect(response?.status).toBe(200);
          } else {
            expect(response?.status).toBe(429);
          }

          recordNumber++;
        }
      }
    } finally {
      cookie = originalCookie;
    }

    const count = db.prepare(
      "SELECT COUNT(*) AS total FROM deletion_otps",
    ).get() as { total: number };

    expect(Number(count.total)).toBe(10);
  });

  test("allows another OTP request after the 15-minute rate window expires", async () => {
    for (let i = 1; i <= 5; i++) {
      db.prepare(`
        INSERT INTO products (id, business_id, name)
        VALUES (?, ?, ?)
      `).run(`rate-expiry-${i}`, "business-1", `Rate Expiry ${i}`);

      const response = await callRoute(
        "/api/admin-deletions/request-otp",
        {
          action: "DELETE_PRODUCT",
          recordId: `rate-expiry-${i}`,
          reason: "Rate expiry test reason",
        },
      );

      expect(response?.status).toBe(200);
    }

    const oldTimestamp = new Date(
      Date.now() - 16 * 60 * 1000,
    ).toISOString();

    db.prepare(`
      UPDATE deletion_otps
      SET created_at = ?, last_sent_at = ?
    `).run(oldTimestamp, oldTimestamp);

    db.prepare(`
      INSERT INTO products (id, business_id, name)
      VALUES (?, ?, ?)
    `).run("rate-expiry-6", "business-1", "Rate Expiry 6");

    const response = await callRoute(
      "/api/admin-deletions/request-otp",
      {
        action: "DELETE_PRODUCT",
        recordId: "rate-expiry-6",
        reason: "Rate expiry test reason",
      },
    );

    expect(response?.status).toBe(200);
  });

  test("enforces the 60-second cooldown for the same record but permits a different record", async () => {
    for (const id of ["cooldown-1", "cooldown-2"]) {
      db.prepare(`
        INSERT INTO products (id, business_id, name)
        VALUES (?, ?, ?)
      `).run(id, "business-1", id);
    }

    const first = await callRoute(
      "/api/admin-deletions/request-otp",
      {
        action: "DELETE_PRODUCT",
        recordId: "cooldown-1",
        reason: "Cooldown test reason",
      },
    );

    expect(first?.status).toBe(200);

    const repeated = await callRoute(
      "/api/admin-deletions/request-otp",
      {
        action: "DELETE_PRODUCT",
        recordId: "cooldown-1",
        reason: "Cooldown test reason",
      },
    );

    expect(repeated?.status).toBe(429);

    const different = await callRoute(
      "/api/admin-deletions/request-otp",
      {
        action: "DELETE_PRODUCT",
        recordId: "cooldown-2",
        reason: "Cooldown test reason",
      },
    );

    expect(different?.status).toBe(200);

    const count = db.prepare(
      "SELECT COUNT(*) AS total FROM deletion_otps",
    ).get() as { total: number };

    expect(Number(count.total)).toBe(2);
  });

});