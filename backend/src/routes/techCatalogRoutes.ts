import { jsonResponse, type RouteContext } from "./types";

const API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com/GetTechAPI/TechAPI/develop";
const REPO = "GetTechAPI/TechAPI";
const cache = new Map<string, { expires: number; data: any }>();
const inFlight = new Map<string, Promise<any>>();

async function cached<T>(key: string, ttl: number, loader: () => Promise<T>): Promise<T> {
  const old = cache.get(key);
  if (old && old.expires > Date.now()) return old.data as T;

  const pending = inFlight.get(key);
  if (pending) return pending as Promise<T>;

  const request = loader()
    .then((data) => {
      cache.set(key, { expires: Date.now() + ttl, data });
      return data;
    })
    .finally(() => {
      inFlight.delete(key);
    });

  inFlight.set(key, request);
  return request;
}

async function githubJson(url: string): Promise<any> {
  const response = await fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "Sai-Mobile-ERP-Tech-Catalogue",
    },
    signal: AbortSignal.timeout(12000),
  });

  if (!response.ok) {
    if (response.status === 403 || response.status === 429) {
      throw new Error("TechAPI request limit reached. Please try again later.");
    }
    throw new Error(`TechAPI GitHub request failed (${response.status}).`);
  }

  const text = await response.text();
  if (text.length > 12_000_000) throw new Error("TechAPI response is too large.");

  return JSON.parse(text);
}

function validSegment(value: string): boolean {
  return /^[a-z0-9-]+$/i.test(value);
}

export async function techCatalogRoutes({ pathname, method, url }: RouteContext): Promise<Response | null> {
  if (!pathname.startsWith("/api/tech-catalog/")) return null;
  if (method !== "GET") {
    return jsonResponse({ success: false, error: "Method not allowed." }, 405);
  }

  try {
    if (pathname === "/api/tech-catalog/brands") {
      const brands = await cached("brands", 6 * 60 * 60 * 1000, async () => {
        const rows = await githubJson(
          `${API}/repos/${REPO}/contents/data/smartphone?ref=develop`
        );

        return rows
          .filter((item: any) => item.type === "dir" && validSegment(item.name))
          .map((item: any) => ({
            slug: item.name,
            name: item.name.replace(/-/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase()),
          }))
          .sort((a: any, b: any) => a.name.localeCompare(b.name));
      });

      return jsonResponse({ success: true, brands, attribution: "Data from TechAPI (CC BY-SA 4.0)." });
    }

    const yearsMatch = pathname.match(/^\/api\/tech-catalog\/brands\/([^/]+)\/years$/);
    if (yearsMatch) {
      const brand = yearsMatch[1];
      if (!validSegment(brand)) return jsonResponse({ error: "Invalid brand." }, 400);

      const years = await cached(`years:${brand}`, 6 * 60 * 60 * 1000, async () => {
        const rows = await githubJson(
          `${API}/repos/${REPO}/contents/data/smartphone/${brand}?ref=develop`
        );

        return rows
          .filter((item: any) => item.type === "dir" && (/^\d{4}$/.test(item.name) || item.name === "unknown"))
          .map((item: any) => ({ year: item.name, sha: item.sha }))
          .sort((a: any, b: any) => b.year.localeCompare(a.year));
      });

      return jsonResponse({ success: true, years });
    }

    const modelsMatch = pathname.match(/^\/api\/tech-catalog\/brands\/([^/]+)\/models$/);
    if (modelsMatch) {
      const brand = modelsMatch[1];
      const year = url.searchParams.get("year") || "";

      if (!validSegment(brand) || !(/^(\d{4}|unknown)$/.test(year))) {
        return jsonResponse({ error: "Invalid brand or year." }, 400);
      }

      const models = await cached(`models:${brand}:${year}`, 30 * 60 * 1000, async () => {
        const years = await githubJson(
          `${API}/repos/${REPO}/contents/data/smartphone/${brand}?ref=develop`
        );
        const yearEntry = years.find((item: any) => item.type === "dir" && item.name === year);

        if (!yearEntry?.sha) throw new Error("Catalogue year not found.");

        const tree = await githubJson(
          `${API}/repos/${REPO}/git/trees/${yearEntry.sha}?recursive=1`
        );

        if (tree.truncated) throw new Error("Catalogue listing is too large. Select a different year.");

        return (tree.tree || [])
          .filter((item: any) => item.type === "blob" && item.path.endsWith(".json"))
          .map((item: any) => {
            const filename = item.path.split("/").pop().replace(/\.json$/i, "");
            return {
              id: item.sha,
              path: `${brand}/${year}/${item.path}`,
              title: filename
                .replace(/^(samsung|apple|xiaomi|motorola|oppo|vivo|realme|oneplus|google|nothing)-/i, "")
                .replace(/-/g, " "),
            };
          })
          .sort((a: any, b: any) => a.title.localeCompare(b.title));
      });

      return jsonResponse({ success: true, models });
    }

    const detailMatch = pathname.match(/^\/api\/tech-catalog\/model$/);
    if (detailMatch) {
      const brand = url.searchParams.get("brand") || "";
      const year = url.searchParams.get("year") || "";
      const filePath = url.searchParams.get("path") || "";

      if (!validSegment(brand) || !/^(\d{4}|unknown)$/.test(year)) {
        return jsonResponse({ error: "Invalid brand or year." }, 400);
      }

      const prefix = `${brand}/${year}/`;
      const safeModelPath =
        /^[a-zA-Z0-9._/-]+$/.test(filePath) &&
        filePath.split("/").every(
          (segment) => segment.length > 0 && segment !== "." && segment !== ".."
        );

      if (
        !safeModelPath ||
        !filePath.startsWith(prefix) ||
        !filePath.endsWith(".json") ||
        filePath.length > 500
      ) {
        return jsonResponse({ error: "Invalid model path." }, 400);
      }

      const detail = await cached(`detail:${filePath}`, 30 * 60 * 1000, async () => {
        const response = await fetch(`${RAW}/data/smartphone/${filePath}`, {
          signal: AbortSignal.timeout(12000),
          headers: { "User-Agent": "Sai-Mobile-ERP-Tech-Catalogue" },
        });

        if (!response.ok) throw new Error("Unable to load model specifications.");

        const text = await response.text();
        if (text.length > 1_000_000) throw new Error("Model data is too large.");

        return JSON.parse(text);
      });

      return jsonResponse({
        success: true,
        model: detail,
        attribution: {
          name: "TechAPI",
          license: "CC BY-SA 4.0",
          repository: "https://github.com/GetTechAPI/TechAPI",
        },
      });
    }

    return null;
  } catch (error: any) {
    console.error("[TechAPI Catalogue]", error);
    return jsonResponse({
      success: false,
      error: error?.message || "TechAPI catalogue unavailable.",
    }, 502);
  }
}
