import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

const COOKIE_NAME = "erp_session";
const SESSION_TTL_SECONDS = 12 * 60 * 60;
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: string;
  branchId: string;
}

interface SessionUserRow {
  id: string;
  name: string;
  email: string;
  role: string;
  branch_id: string | null;
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function readToken(request: Request): string | null {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) return null;

  const entry = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE_NAME}=`));

  if (!entry) return null;

  const token = entry.slice(COOKIE_NAME.length + 1);

  // A 32-byte base64url token is exactly 43 characters.
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;

  return token;
}

export function createSession(
  db: DatabaseSync,
  userId: string,
): string {
  const user = db.prepare(`
    SELECT id FROM users
    WHERE id = ? AND status = 'ACTIVE'
    LIMIT 1
  `).get(userId) as { id: string } | undefined;

  if (!user) {
    throw new Error("Cannot create a session for an inactive or missing user");
  }

  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashToken(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

  // Remove expired sessions opportunistically.
  db.prepare(`
    DELETE FROM user_sessions
    WHERE expires_at <= ?
  `).run(now.toISOString());

  db.prepare(`
    INSERT INTO user_sessions (
      id, user_id, token_hash, expires_at, created_at
    ) VALUES (?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    user.id,
    tokenHash,
    expiresAt.toISOString(),
    now.toISOString(),
  );

  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}`;
}

export function getSessionUser(
  db: DatabaseSync,
  request: Request,
): SessionUser | null {
  const token = readToken(request);
  if (!token) return null;

  const tokenHash = hashToken(token);
  const now = new Date().toISOString();

  const row = db.prepare(`
    SELECT
      u.id,
      u.name,
      u.email,
      u.role,
      u.branch_id
    FROM user_sessions s
    INNER JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
      AND s.expires_at > ?
      AND u.status = 'ACTIVE'
    LIMIT 1
  `).get(tokenHash, now) as SessionUserRow | undefined;

  if (!row) {
    // Remove this token's expired or invalid session if present.
    db.prepare(`
      DELETE FROM user_sessions
      WHERE token_hash = ?
    `).run(tokenHash);

    return null;
  }

  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    branchId: row.branch_id || "branch_01",
  };
}

export function revokeSession(
  db: DatabaseSync,
  request: Request,
): void {
  const token = readToken(request);
  if (!token) return;

  db.prepare(`
    DELETE FROM user_sessions
    WHERE token_hash = ?
  `).run(hashToken(token));
}

export function clearSessionCookie(): string {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}
