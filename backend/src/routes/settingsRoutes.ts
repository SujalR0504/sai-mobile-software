import { getFullDB, getSettings } from "../repositories/repository";
import { resetDemoData, updateSettings, wipeStoreData } from "../services/settingsService";
import { getSessionUser } from "../services/sessionService";
import { isAdmin, limitToUser } from "./accessControl";
import { errorResponse, jsonResponse, type RouteContext } from "./types";

export async function settingsRoutes({ request, pathname, method, db }: RouteContext): Promise<Response | null> {
  // Health
  if (pathname === "/api/health") {
    return jsonResponse({ status: "ok", timestamp: new Date().toISOString() });
  }

  // Hydration / Full DB
  if (pathname === "/api/db" && method === "GET") {
    const user = getSessionUser(db, request);
    if (!user) return errorResponse("Authentication required", 401, "UNAUTHORIZED");
    return jsonResponse(limitToUser(db, user, getFullDB(db)));
  }

  // Settings
  if (pathname === "/api/settings") {
    if (method === "GET") return jsonResponse(getSettings(db));
    if (method === "PATCH") {
      const body = await request.json();
      return jsonResponse(updateSettings(db, body));
    }
  }

  // Erasing data is checked here as well as in the router, so no other caller can reach it unguarded.
  if (pathname === "/api/reset" || pathname === "/api/wipe") {
    const user = getSessionUser(db, request);
    if (!user) return errorResponse("Authentication required", 401, "UNAUTHORIZED");
    if (!isAdmin(user)) return errorResponse("Only OWNER or ADMIN can erase store data", 403, "FORBIDDEN");
  }

  // Reset Demo DB
  if (pathname === "/api/reset" && method === "POST") {
    resetDemoData(db);
    return jsonResponse({ success: true, db: getFullDB(db) });
  }

  // Wipe All Store Data (Clean Slate)
  if (pathname === "/api/wipe" && method === "POST") {
    wipeStoreData(db);
    return jsonResponse({ success: true, db: getFullDB(db) });
  }

  return null;
}
