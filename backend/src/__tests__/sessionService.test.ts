import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import {
  createSession,
  getSessionUser,
  revokeSession,
  clearSessionCookie,
} from "../services/sessionService";

describe("Session Service", () => {
  let db: DatabaseSync;

  const userId = "test-owner-001";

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
        role TEXT NOT NULL DEFAULT 'SALES',
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        created_at TEXT NOT NULL
      );

      CREATE TABLE user_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX idx_user_sessions_token
      ON user_sessions(token_hash);

      CREATE INDEX idx_user_sessions_user
      ON user_sessions(user_id);
    `);

    db.prepare(`
      INSERT INTO users (
        id, business_id, branch_id, email,
        password_hash, name, role, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      userId,
      "test-business",
      "branch_01",
      "owner@test.local",
      "test-password-hash",
      "Test Owner",
      "OWNER",
      "ACTIVE",
      new Date().toISOString(),
    );
  });

  afterEach(() => {
    db.close();
  });

  test("creates a secure 12-hour session cookie", () => {
    const cookie = createSession(db, userId);

    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("Max-Age=43200");

    const token = cookie.match(/erp_session=([A-Za-z0-9_-]{43})/)?.[1];

    expect(token).toBeDefined();

    const row = db.prepare(`
      SELECT token_hash, expires_at
      FROM user_sessions
      LIMIT 1
    `).get() as {
      token_hash: string;
      expires_at: string;
    };

    expect(row.token_hash).toHaveLength(64);
    expect(row.token_hash).not.toBe(token);

    const expectedHash = crypto
      .createHash("sha256")
      .update(token!)
      .digest("hex");

    expect(row.token_hash).toBe(expectedHash);

    const remaining =
      new Date(row.expires_at).getTime() - Date.now();

    expect(remaining).toBeGreaterThan(11 * 60 * 60 * 1000);
    expect(remaining).toBeLessThanOrEqual(12 * 60 * 60 * 1000);
  });

  test("resolves an active user from a valid session cookie", () => {
    const cookie = createSession(db, userId);
    const request = new Request("https://saimobile.cloudiefy.com/", {
      headers: {
        Cookie: cookie.split(";")[0],
      },
    });

    const user = getSessionUser(db, request);

    expect(user).toEqual({
      id: userId,
      name: "Test Owner",
      email: "owner@test.local",
      role: "OWNER",
      branchId: "branch_01",
    });
  });

  test("rejects a request without a session cookie", () => {
    const request = new Request("https://saimobile.cloudiefy.com/");

    expect(getSessionUser(db, request)).toBeNull();
  });

  test("rejects a malformed session token", () => {
    const request = new Request("https://saimobile.cloudiefy.com/", {
      headers: {
        Cookie: "erp_session=invalid-token",
      },
    });

    expect(getSessionUser(db, request)).toBeNull();
  });

  test("revokes a session during logout", () => {
    const cookie = createSession(db, userId);
    const request = new Request("https://saimobile.cloudiefy.com/", {
      headers: {
        Cookie: cookie.split(";")[0],
      },
    });

    expect(getSessionUser(db, request)).not.toBeNull();

    revokeSession(db, request);

    expect(getSessionUser(db, request)).toBeNull();

    const count = db.prepare(`
      SELECT COUNT(*) AS count FROM user_sessions
    `).get() as { count: number };

    expect(count.count).toBe(0);
  });

  test("rejects and removes an expired session", () => {
    const cookie = createSession(db, userId);

    const request = new Request("https://saimobile.cloudiefy.com/", {
      headers: {
        Cookie: cookie.split(";")[0],
      },
    });

    db.prepare(`
      UPDATE user_sessions
      SET expires_at = ?
    `).run("2000-01-01T00:00:00.000Z");

    expect(getSessionUser(db, request)).toBeNull();

    const count = db.prepare(`
      SELECT COUNT(*) AS count FROM user_sessions
    `).get() as { count: number };

    expect(count.count).toBe(0);
  });

  test("does not create a session for an inactive user", () => {
    db.prepare(`
      UPDATE users SET status = 'INACTIVE' WHERE id = ?
    `).run(userId);

    expect(() => createSession(db, userId)).toThrow();

    const count = db.prepare(`
      SELECT COUNT(*) AS count FROM user_sessions
    `).get() as { count: number };

    expect(count.count).toBe(0);
  });

  test("rejects an existing session after its user becomes inactive", () => {
    const cookie = createSession(db, userId);

    const request = new Request("https://saimobile.cloudiefy.com/", {
      headers: {
        Cookie: cookie.split(";")[0],
      },
    });

    db.prepare(`
      UPDATE users SET status = 'INACTIVE' WHERE id = ?
    `).run(userId);

    expect(getSessionUser(db, request)).toBeNull();
  });

  test("generates a cookie that clears the session", () => {
    const cookie = clearSessionCookie();

    expect(cookie).toContain("erp_session=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Max-Age=0");
  });
});
