import { HttpError } from "./httpError";

const MAX_FAILURES = 5;
const FIRST_LOCK_MS = 15 * 60 * 1000;
const MAX_LOCK_MS = 24 * 60 * 60 * 1000;

const attempts = new Map<string, { failures: number; locks: number; lockedUntil: number }>();

/**
 * A 4-digit PIN has only 10,000 values, so guesses must be limited. The limit is not per IP address,
 * because an attacker can use many. Each further lock lasts twice as long, up to a day.
 */
export function assertPinNotLocked(key: string, now = Date.now()): void {
  const wait = (attempts.get(key)?.lockedUntil ?? 0) - now;
  if (wait > 0) {
    throw new HttpError(
      `Too many wrong PIN attempts. Try again in ${Math.ceil(wait / 60000)} minute(s), or sign in with email and password.`,
      429,
      "PIN_LOCKED",
    );
  }
}

export function recordPinResult(key: string, valid: boolean, now = Date.now()): void {
  if (valid) {
    attempts.delete(key);
    return;
  }
  const entry = attempts.get(key) ?? { failures: 0, locks: 0, lockedUntil: 0 };
  entry.failures += 1;
  if (entry.failures >= MAX_FAILURES) {
    entry.lockedUntil = now + Math.min(MAX_LOCK_MS, FIRST_LOCK_MS * 2 ** entry.locks);
    entry.locks += 1;
    entry.failures = 0;
  }
  attempts.set(key, entry);
}
