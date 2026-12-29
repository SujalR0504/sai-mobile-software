/// <reference types="bun-types/test" />
import { beforeAll, describe, expect, test } from "bun:test";
import { getDB, getDatabasePath } from "../../../database/client";
import { handleApiRequest } from "../routes/router";
import { createSession } from "../services/sessionService";
import { setAdminPin } from "../services/adminAuthService";
import { assertPinNotLocked, recordPinResult } from "../services/pinThrottle";
import { getDefaultCashAccount } from "../services/paymentAccountService";
import { addProduct } from "../services/stockService";

const db = getDB();
const cookies: Record<string, string> = {};
let seq = 0;

const get = (sql: string, ...args: any[]) => db.prepare(sql).get(...args) as any;
const all = (sql: string, ...args: any[]) => db.prepare(sql).all(...args) as any[];
const newImei = () => `86${String(Date.now()).slice(-7)}${String(++seq).padStart(6, "0")}`;

async function api(method: string, path: string, body?: unknown, role: string | null = "OWNER", extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", ...extra };
  if (role) headers["Cookie"] = cookies[role]!;
  const res = await handleApiRequest(new Request(`http://localhost/api${path}`, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
  return { status: res.status, body: (await res.json()) as any };
}

function snapshot(): string {
  const tables = all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  return JSON.stringify(tables
    .filter((t) => t.name !== "user_sessions")
    .map((t) => [t.name, all(`SELECT * FROM "${t.name}" ORDER BY rowid`)]));
}

function signIn(): void {
  for (const role of ["OWNER", "ADMIN", "MANAGER", "SALES", "TECHNICIAN"]) {
    const id = `usr_pb_${role.toLowerCase()}`;
    db.prepare(`
      INSERT OR IGNORE INTO users (id, business_id, email, password_hash, name, role, status, created_at)
      VALUES (?, 'biz_default', ?, 'x', ?, ?, 'ACTIVE', '2026-01-01')
    `).run(id, `${id}@test.local`, `PB ${role}`, role);
    cookies[role] = createSession(db, id).split(";")[0]!;
  }
}

function makeProduct(tracked: boolean, purchasePrice = 0): string {
  const n = ++seq;
  return addProduct(db, {
    name: `PB Product ${n}`, brand: `PB${n}`, model: `PB${n}`, category: tracked ? "Mobile Phones" : "Cables",
    tracked, mrp: 100, purchasePrice, sellingPrice: 100, gst: 18, warrantyMonths: 12, qty: 0, reorderLevel: 1,
  } as any).id;
}

const DEALER = "sup_pb";
const quick = async (items: any[]) => {
  const res = await api("POST", "/purchases", {
    entryType: "QUICK_STOCK", purchaseType: "NON_GST", rateMode: "INCLUSIVE", date: "2026-09-01",
    items: items.map((i) => ({ price: 0, gstRate: 0, ...i })),
  });
  expect(res.body.error).toBeUndefined();
  return res.body;
};
const complete = (id: string, items: any[]) => api("PATCH", `/purchases/${id}`, {
  supplierId: DEALER, invoiceNo: `PB-${++seq}`, date: "2026-09-10", purchaseType: "NON_GST", items,
});
const standard = (items: any[], extra = {}) => api("POST", "/purchases", {
  purchaseType: "NON_GST", dealerId: DEALER, invoiceNo: `PBS-${++seq}`, date: "2026-09-05", items, paid: 0, mode: "Credit", ...extra,
});
const sell = (item: any) => api("POST", "/sales", {
  customerId: "c_pb", invoiceType: "NON_GST", discount: 0,
  items: [{ name: "x", qty: 1, price: 2000, gst: 0, ...item }], payments: [{ mode: "Cash", amount: 2000 * (item.qty ?? 1) }],
});
const soldCost = (saleId: string) => get("SELECT cost_price c FROM sale_items WHERE sale_id = ?", saleId).c;
const unitOf = (imei: string) => get("SELECT * FROM units WHERE imei1 = ?", imei);

beforeAll(() => {
  signIn();
  getDefaultCashAccount(db); // otherwise created on first use, which would show up in snapshots
  db.prepare("INSERT OR IGNORE INTO customers (id, name, phone, created_at) VALUES ('c_pb', 'PB Customer', '9222222222', '2026-01-01')").run();
  db.prepare("INSERT OR IGNORE INTO suppliers (id, name, phone, state_code) VALUES (?, 'PB Dealer', '9000000001', '23')").run(DEALER);
});

describe("API access", () => {
  const ENDPOINTS: Array<[string, string]> = [
    ["POST", "/wipe"], ["POST", "/reset"], ["GET", "/db"], ["POST", "/cloud/sync"], ["GET", "/cloud/status"],
    ["GET", "/settings"], ["PATCH", "/settings"], ["GET", "/audit-logs"], ["GET", "/customers"], ["DELETE", "/customers/x"],
    ["GET", "/dealers"], ["GET", "/suppliers"], ["GET", "/sales"], ["POST", "/sales"], ["GET", "/purchases"], ["GET", "/products"],
    ["GET", "/units"], ["GET", "/employees"], ["GET", "/payroll"], ["GET", "/cashbook"], ["GET", "/expenses"], ["GET", "/payments"],
    ["GET", "/orders"], ["GET", "/returns"], ["GET", "/repairs"], ["GET", "/credit-notes"], ["GET", "/debit-notes"],
    ["GET", "/payment-accounts"], ["GET", "/emi/receivables"], ["GET", "/dashboard/all"], ["GET", "/reports/dealers"],
    ["GET", "/valuation"], ["GET", "/invoices/x"], ["GET", "/categories"], ["POST", "/permissions/employee/x"], ["GET", "/anything-new"],
  ];

  test("without a session everything except health and sign-in is refused, and nothing changes", async () => {
    const before = snapshot();
    for (const [method, path] of ENDPOINTS) {
      const body = method === "GET" ? undefined : {};
      expect([method, path, (await api(method, path, body, null)).status]).toEqual([method, path, 401]);
      // Neither the legacy header, the legacy token nor an invented cookie counts as a login.
      const forged = await api(method, path, body, null, {
        "x-employee-id": "usr_pb_owner", Authorization: "Bearer admin-token", Cookie: `erp_session=${"A".repeat(43)}`,
      });
      expect([method, path, forged.status]).toEqual([method, path, 401]);
    }
    expect(snapshot()).toBe(before);
    expect((await api("GET", "/health", undefined, null)).status).toBe(200);
  });

  test("path variants do not get around the check", async () => {
    const before = snapshot();
    for (const path of ["/wipe/", "//wipe", "/WIPE", "/%77ipe", "/auth/../wipe", "/health/../wipe", "/wipe?x=/api/health"]) {
      expect([path, (await api("POST", path, {}, null)).status]).toEqual([path, 401]);
    }
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      expect((await api(method, "/wipe", method === "GET" ? undefined : {}, null)).status).toBe(401);
    }
    expect(snapshot()).toBe(before);
  });

  test("signed-in staff cannot erase, export or grant permissions", async () => {
    const before = snapshot();
    for (const role of ["MANAGER", "SALES", "TECHNICIAN"]) {
      for (const [method, path] of [
        ["POST", "/wipe"], ["POST", "/reset"], ["POST", "/cloud/sync"], ["POST", "/permissions/employee/x"],
        ["PATCH", "/settings"], ["GET", "/audit-logs"],
      ] as const) {
        expect([role, path, (await api(method, path, method === "GET" ? undefined : {}, role)).status]).toEqual([role, path, 403]);
      }
    }
    expect(snapshot()).toBe(before);
  });

  test("an expired session is refused", async () => {
    const old = createSession(db, "usr_pb_owner").split(";")[0]!;
    db.exec("UPDATE user_sessions SET expires_at = '2020-01-01T00:00:00.000Z' WHERE rowid = (SELECT MAX(rowid) FROM user_sessions)");
    expect((await api("GET", "/db", undefined, null, { Cookie: old })).status).toBe(401);
  });

  test("app data holds only the sections a role may view, and never secrets", async () => {
    await standard([{ productId: makeProduct(false), qty: 1, price: 50, gst: 0 }]);
    const owner = await api("GET", "/db");
    expect(owner.status).toBe(200);
    expect(owner.body.purchases.length).toBeGreaterThan(0);
    expect(JSON.stringify(owner.body)).not.toMatch(/password_?hash|pin_?hash|token_?hash/i);

    const sales = await api("GET", "/db", undefined, "SALES");
    expect(sales.status).toBe(200);
    for (const section of ["purchases", "suppliers", "supplierLedger", "employees", "payroll", "cashbook", "auditLogs"]) {
      expect([section, sales.body[section]]).toEqual([section, []]);
    }
    expect(sales.body.customers.length).toBeGreaterThan(0);
    for (const path of ["/payroll", "/employees", "/cashbook", "/reports/dealers", "/suppliers"]) {
      expect([path, (await api("GET", path, undefined, "SALES")).status]).toEqual([path, 403]);
    }
  });

  test("PIN guessing is locked out, even for the right PIN, without blocking signed-in users", async () => {
    setAdminPin(db, "7391", "PB OWNER");
    const signInWith = (pin: string) => api("POST", "/auth/login", { pin }, null);
    const verify = (pin: string) => api("POST", "/auth/verify-pin", { pin, action: "PRICE_OVERRIDE" }, "SALES");
    expect((await signInWith("7391")).status).toBe(200);
    for (let i = 0; i < 5; i++) expect((await signInWith(`000${i}`)).status).toBe(401);
    for (const pin of ["0006", "7391"]) {
      const res = await signInWith(pin);
      expect([res.status, res.body.errorCode]).toEqual([429, "PIN_LOCKED"]);
    }
    expect((await verify("7391")).status).toBe(200);
    for (let i = 0; i < 5; i++) expect((await verify(`000${i}`)).status).toBe(403);
    expect((await verify("7391")).status).toBe(429);
  });

  test("only OWNER or ADMIN can change the PIN, and not to the default", async () => {
    const setPin = (pin: string, role: string | null) => api("POST", "/auth/set-pin", { pin }, role);
    expect((await setPin("8264", null)).status).toBe(401);
    expect((await setPin("8264", "SALES")).status).toBe(403);
    for (const pin of ["1234", "12", "abcd"]) expect((await setPin(pin, "OWNER")).status).toBe(400);
    expect((await setPin("8264", "OWNER")).status).toBe(200);
    expect((await api("POST", "/auth/verify-pin", { pin: "8264", action: "PRICE_OVERRIDE" }, "ADMIN")).status).toBe(200);
  });

  test("each further PIN lock lasts longer, and a correct PIN clears it", () => {
    const fail5 = (at: number) => { for (let i = 0; i < 5; i++) recordPinResult("t", false, at); };
    const minute = 60_000;
    fail5(0);
    expect(() => assertPinNotLocked("t", 14 * minute)).toThrow("Too many");
    expect(() => assertPinNotLocked("t", 15 * minute)).not.toThrow();
    fail5(15 * minute);
    expect(() => assertPinNotLocked("t", 44 * minute)).toThrow("Too many");
    expect(() => assertPinNotLocked("t", 45 * minute)).not.toThrow();
    recordPinResult("t", true);
    expect(() => assertPinNotLocked("t", 0)).not.toThrow();
  });

  test("the login page gets the shop name and nothing else", async () => {
    const res = await api("GET", "/auth/setup-status", undefined, null);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["logoUrl", "setupRequired", "shopName"]);
  });
});

describe("Bill upload limit", () => {
  const pdf = (size: number) => {
    const bytes = Buffer.alloc(size, 0x20);
    bytes.write("%PDF-1.4\n");
    return bytes.toString("base64");
  };

  test("exactly 1 MB is stored, one byte more is refused", async () => {
    const p = await quick([{ productId: makeProduct(false), qty: 1 }]);
    const send = (size: number, claimed = 1) =>
      api("POST", `/purchases/${p.id}/attachments`, { fileName: "b.pdf", fileType: "application/pdf", fileSize: claimed, fileData: pdf(size) });
    expect((await send(1024 * 1024)).status).toBe(201);
    expect(get("SELECT file_size s FROM purchase_attachments WHERE purchase_id = ?", p.id).s).toBe(1024 * 1024);
    const before = snapshot();
    expect((await send(1024 * 1024 + 1)).status).toBe(413);
    expect((await send(3 * 1024 * 1024)).status).toBe(413);
    expect(snapshot()).toBe(before);
  });

  test("a request that is too large is refused before it is read", async () => {
    const res = await api("POST", "/purchases", {}, "OWNER", { "Content-Length": String(6 * 1024 * 1024) });
    expect([res.status, res.body.errorCode]).toEqual([413, "REQUEST_TOO_LARGE"]);
  });
});

describe("Purchase cost", () => {
  test("a completed purchase cannot be saved without a cost", async () => {
    const [phone, cable] = [makeProduct(true, 900), makeProduct(false, 40)];
    const before = snapshot();
    for (const res of [
      await standard([{ productId: cable, qty: 1, price: 0, gst: 0 }]),
      await standard([{ productId: cable, qty: 1, gst: 0 }]),
      await standard([{ productId: cable, qty: 1, price: 50, discountPct: 100, gst: 0 }]),
      await standard([{ productId: cable, qty: 1, price: 50, gst: 0 }, { productId: cable, qty: 1, price: 0, gst: 0 }]),
      await standard([{ productId: phone, qty: 1, price: 0, gst: 0, imeis: [newImei()] }]),
      await standard([{ productId: cable, qty: 1, price: -5, gst: 0 }]),
    ]) {
      expect(res.status).toBe(400);
    }
    expect(snapshot()).toBe(before);
  });

  test("a purchase cannot be edited down to zero cost", async () => {
    const cable = makeProduct(false);
    const p = (await standard([{ productId: cable, qty: 1, price: 50, gst: 0 }])).body;
    const before = snapshot();
    const res = await api("PUT", `/purchases/${p.id}`, {
      purchaseType: "NON_GST", dealerId: DEALER, invoiceNo: p.invoiceNo, date: "2026-09-05",
      items: [{ productId: cable, qty: 1, price: 0, rateExcludingTax: 0 }], changeSummary: "x", reason: "x",
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("greater than zero");
    expect(snapshot()).toBe(before);
  });

  test("completion without a valid cost leaves the purchase pending", async () => {
    const cable = makeProduct(false);
    const p = await quick([{ productId: cable, qty: 1 }]);
    const before = snapshot();
    for (const rate of [0, -1, "", "x", null, undefined]) {
      expect((await complete(p.id, [{ productId: cable, rate }])).status).toBe(400);
    }
    expect(snapshot()).toBe(before);
    expect(get("SELECT details_status s FROM purchases WHERE id = ?", p.id).s).toBe("PENDING");
  });

  test("stock of unknown cost cannot be sold, ordered or used in a repair until it is completed", async () => {
    const [phone, cable] = [makeProduct(true), makeProduct(false)];
    const imei = newImei();
    const p = await quick([{ productId: phone, qty: 1, imeis: [imei] }, { productId: cable, qty: 5 }]);
    db.prepare("INSERT INTO repairs (id, job_id, customer_id, device, problem, estimate, technician, status, created_at) VALUES ('rep_pb', 'JOB-PB', 'c_pb', 'x', 'x', 0, 'x', 'Received', '2026-01-01')").run();
    const order = (item: any) => api("POST", "/orders", {
      customerId: "c_pb", invoiceType: "NON_GST", items: [{ productName: "x", qty: 1, price: 2000, gst: 0, ...item }],
    });
    const before = snapshot();
    for (const res of [
      await sell({ productId: phone, unitId: unitOf(imei).id, imei }),
      await sell({ productId: phone, imei }),
      await sell({ productId: phone, imei, costPrice: 1 }),
      await sell({ name: "manual", imei, isManual: true, bypassStock: true }),
      await sell({ productId: cable, costPrice: 1 }),
      await order({ productId: phone, unitId: unitOf(imei).id, imei }),
      await order({ productId: cable }),
      await api("POST", "/repairs/rep_pb/parts", { productId: cable, qty: 1, sellingPrice: 10 }),
    ]) {
      expect([res.status, res.body.errorCode]).toEqual([409, "PURCHASE_COST_PENDING"]);
    }
    expect(snapshot()).toBe(before);

    expect((await complete(p.id, [{ productId: phone, rate: 1500 }, { productId: cable, rate: 25 }])).status).toBe(200);
    const phoneSale = await sell({ productId: phone, unitId: unitOf(imei).id, imei, costPrice: 0 });
    const cableSale = await sell({ productId: cable, costPrice: 0 });
    expect([soldCost(phoneSale.body.id), soldCost(cableSale.body.id)]).toEqual([1500, 25]);
    expect(get("SELECT cost_per_unit c FROM stock_movements WHERE reference_id = ?", phoneSale.body.id).c).toBe(1500);
  });

  test("older stock of known cost can still be sold while a newer entry is pending", async () => {
    const cable = makeProduct(false);
    await standard([{ productId: cable, qty: 2, price: 30, gst: 0 }]);
    await quick([{ productId: cable, qty: 3 }]);
    const sale = await sell({ productId: cable, qty: 2 });
    expect([sale.status, soldCost(sale.body.id)]).toEqual([201, 30]);
    expect((await sell({ productId: cable })).body.errorCode).toBe("PURCHASE_COST_PENDING");
  });

  test("opening stock with no purchase and no cost can still be sold", async () => {
    const phone = makeProduct(true);
    const imei = newImei();
    db.prepare("INSERT INTO units (id, product_id, imei1, purchase_price, status) VALUES (?, ?, ?, 0, 'available')").run(`u_${imei}`, phone, imei);
    expect((await sell({ productId: phone, unitId: `u_${imei}`, imei })).status).toBe(201);
  });

  test("partially sold stock: neither completion nor editing may rewrite the sale", async () => {
    const phone = makeProduct(true);
    const [a, b] = [newImei(), newImei()];
    const pending = await quick([{ productId: phone, qty: 2, price: 1200, imeis: [a, b] }]);
    const sale = await sell({ productId: phone, unitId: unitOf(a).id, imei: a, costPrice: 1 });
    expect(soldCost(sale.body.id)).toBe(1200);
    let before = snapshot();
    expect((await complete(pending.id, [{ productId: phone, rate: 1500 }])).status).toBe(409);
    expect(snapshot()).toBe(before);

    const other = makeProduct(true);
    const [c, d] = [newImei(), newImei()];
    const done = (await standard([{ productId: other, qty: 2, price: 1000, gst: 0, imeis: [c, d] }], { imeis: { [other]: [c, d] } })).body;
    const sold = await sell({ productId: other, unitId: unitOf(c).id, imei: c });
    before = snapshot();
    const edit = await api("PUT", `/purchases/${done.id}`, {
      purchaseType: "NON_GST", dealerId: DEALER, invoiceNo: done.invoiceNo, date: "2026-09-05", imeis: { [other]: [c, d] },
      items: [{ productId: other, qty: 2, price: 700, rateExcludingTax: 700, imeis: [c, d] }], changeSummary: "x", reason: "x",
    });
    expect([edit.status, edit.body.error]).toEqual([400, expect.stringContaining("Edit blocked")]);
    expect(snapshot()).toBe(before);
    expect(soldCost(sold.body.id)).toBe(1000);
  });

  test("a later purchase does not change the profit of an earlier sale", async () => {
    const phone = makeProduct(true);
    const [a, b] = [newImei(), newImei()];
    await standard([{ productId: phone, qty: 1, price: 1000, gst: 0, imeis: [a] }], { imeis: { [phone]: [a] } });
    const sale = await sell({ productId: phone, unitId: unitOf(a).id, imei: a });
    const p = await quick([{ productId: phone, qty: 1, imeis: [b] }]);
    expect((await complete(p.id, [{ productId: phone, rate: 1800 }])).status).toBe(200);
    expect(soldCost(sale.body.id)).toBe(1000);
    const next = await sell({ productId: phone, unitId: unitOf(b).id, imei: b });
    expect(soldCost(next.body.id)).toBe(1800);
  });

  test("simultaneous completions create one ledger entry and no extra stock", async () => {
    const cable = makeProduct(false);
    const p = await quick([{ productId: cable, qty: 4 }]);
    const results = await Promise.all([1, 2, 3].map(() => complete(p.id, [{ productId: cable, rate: 25 }])));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(get("SELECT COUNT(*) n, MIN(date) d, SUM(credit + debit) t FROM supplier_ledger WHERE reference_id = ?", p.id))
      .toMatchObject({ n: 1, d: "2026-09-10", t: 100 });
    expect(get("SELECT SUM(quantity) q FROM stock_movements WHERE reference_id = ?", p.id).q).toBe(4);
    expect(get("SELECT qty FROM products WHERE id = ?", cable).qty).toBe(4);
  });
});

// Last, because it empties the database it runs on.
describe("Erasing store data", () => {
  test("OWNER and ADMIN can still erase, and the shop can be set up again", async () => {
    const file = get("SELECT file FROM pragma_database_list WHERE name = 'main'").file as string;
    if (file !== getDatabasePath() || /\/data\/store\.sqlite$/.test(file)) throw new Error(`Refusing to erase ${file}`);

    for (const [role, path] of [["ADMIN", "/reset"], ["OWNER", "/wipe"]] as const) {
      signIn();
      makeProduct(false);
      const res = await api("POST", path, {}, role);
      expect([res.status, res.body.success, res.body.db.products]).toEqual([200, true, []]);
      expect(get("SELECT COUNT(*) n FROM products").n + get("SELECT COUNT(*) n FROM users").n).toBe(0);
      expect((await api("GET", "/db", undefined, role)).status).toBe(401);
    }
    expect((await api("GET", "/auth/setup-status", undefined, null)).body.setupRequired).toBe(true);
  });
});
