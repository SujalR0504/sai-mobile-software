/// <reference types="bun-types/test" />
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { getDB } from "../../../database/client";
import { handleApiRequest } from "../routes/router";
import { createSession } from "../services/sessionService";
import { addProduct } from "../services/stockService";
import { getSupplierDue } from "../services/duesAndPaymentsService";
import { completePendingPurchase } from "../services/purchaseCompletionService";
import { createSale } from "../services/salesService";
import { recordPurchaseReturn } from "../services/returnService";
import { getDealerReport } from "../services/reportService";

const db = getDB();
const cookies: Record<string, string> = {};
let seq = 0;
let dealer = "";
let phone = "";
let cable = "";

const get = (sql: string, ...args: any[]) => db.prepare(sql).get(...args) as any;
const all = (sql: string, ...args: any[]) => db.prepare(sql).all(...args) as any[];
const newImei = () => `35${String(Date.now()).slice(-7)}${String(++seq).padStart(6, "0")}`;

async function api(method: string, path: string, body?: unknown, role: string | null = "OWNER") {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (role) headers["Cookie"] = cookies[role]!;
  const res = await handleApiRequest(new Request(`http://localhost/api${path}`, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
  return { status: res.status, body: (await res.json()) as any };
}

/** Every row of every table except sessions, for proving that nothing changed. */
function snapshot(): string {
  const tables = all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  return JSON.stringify(tables
    .filter((t) => t.name !== "user_sessions")
    .map((t) => [t.name, all(`SELECT * FROM "${t.name}" ORDER BY rowid`)]));
}

function makeProduct(tracked: boolean): string {
  const n = ++seq;
  return addProduct(db, {
    name: `QS Product ${n}`, brand: `QSBrand${n}`, model: `QS${n}`, category: tracked ? "Mobile Phones" : "Cables",
    tracked, mrp: 100, purchasePrice: 0, sellingPrice: 100, gst: 18, warrantyMonths: 12, qty: 0, reorderLevel: 1,
  } as any).id;
}

function makeDealer(): string {
  const id = `sup_qs_${++seq}`;
  db.prepare("INSERT INTO suppliers (id, name, phone, state_code) VALUES (?, ?, '9000000000', '23')").run(id, `Dealer ${id}`);
  return id;
}

async function quickStock(items: Array<{ productId: string; qty: number; price?: number; imeis?: string[] }>, extra = {}) {
  const res = await api("POST", "/purchases", {
    entryType: "QUICK_STOCK", purchaseType: "NON_GST", rateMode: "INCLUSIVE", date: "2026-09-01",
    items: items.map((i) => ({ price: 0, gstRate: 0, ...i })), ...extra,
  });
  expect(res.body.error).toBeUndefined();
  expect(res.status).toBe(201);
  return res.body;
}

const bill = (items: any[], extra = {}) => ({
  supplierId: dealer, invoiceNo: `INV-${++seq}`, date: "2026-09-10", purchaseType: "NON_GST", items, ...extra,
});

const standard = (items: any[], extra = {}) => ({
  purchaseType: "NON_GST", dealerId: dealer, invoiceNo: `STD-${++seq}`, date: "2026-09-05", items, paid: 0, mode: "Credit", ...extra,
});

const PDF = `data:application/pdf;base64,${Buffer.from("%PDF-1.4\n% test bill\n").toString("base64")}`;

beforeAll(() => {
  for (const role of ["OWNER", "ADMIN", "MANAGER", "SALES"]) {
    const id = `usr_qs_${role.toLowerCase()}`;
    db.prepare(`
      INSERT OR IGNORE INTO users (id, business_id, email, password_hash, name, role, status, created_at)
      VALUES (?, 'biz_default', ?, 'x', ?, ?, 'ACTIVE', '2026-01-01')
    `).run(id, `${id}@test.local`, `QS ${role}`, role);
    cookies[role] = createSession(db, id).split(";")[0]!;
  }
  db.prepare("INSERT OR IGNORE INTO customers (id, name, phone, created_at) VALUES ('c_qs', 'QS Customer', '9111111111', '2026-01-01')").run();
});

beforeEach(() => {
  dealer = makeDealer();
  phone = makeProduct(true);
  cable = makeProduct(false);
});

describe("Quick Stock entry", () => {
  test("creates a pending purchase and adds stock once, with no liability or payment", async () => {
    const [a, b] = [newImei(), newImei()];
    const p = await quickStock(
      [{ productId: phone, qty: 2, imeis: [a, b] }, { productId: cable, qty: 5 }],
      { dealerId: dealer, supplierId: dealer }
    );
    const row = get("SELECT * FROM purchases WHERE id = ?", p.id);
    expect(row.details_status).toBe("PENDING");
    expect(row.status).toBe("UNPAID");
    expect(row.due_amount).toBe(0);
    expect(row.invoice_no).toStartWith("NO-BILL-");
    expect(get("SELECT COUNT(*) n FROM units WHERE purchase_id = ?", p.id).n).toBe(2);
    expect(get("SELECT qty FROM products WHERE id = ?", cable).qty).toBe(5);
    expect(get("SELECT SUM(quantity) q FROM stock_movements WHERE reference_id = ?", p.id).q).toBe(7);
    for (const sql of [
      "SELECT COUNT(*) n FROM supplier_ledger WHERE reference_id = ?",
      "SELECT COUNT(*) n FROM payments WHERE ref_id = ?",
      "SELECT COUNT(*) n FROM cashbook WHERE reference_id = ?",
    ]) expect(get(sql, p.id).n).toBe(0);
    expect((await api("GET", `/purchases/${p.id}`)).body.detailsStatus).toBe("PENDING");
  });

  test("is not a payable even when a rate is known", async () => {
    await quickStock([{ productId: cable, qty: 2, price: 50 }], { dealerId: dealer });
    expect(getSupplierDue(db, dealer)).toBe(0);
    expect(getDealerReport(db)).toBeDefined();
    const rows = JSON.stringify(getDealerReport(db));
    expect(rows).toContain(`"dealerId":"${dealer}"`);
    const dealerRow = (Object.values(getDealerReport(db)).find(Array.isArray) as any[]).find((r) => r.dealerId === dealer);
    expect(dealerRow.outstanding).toBe(0);
  });

  test("rejects payment at entry and before completion", async () => {
    const before = snapshot();
    const paid = await api("POST", "/purchases", {
      entryType: "QUICK_STOCK", paid: 10, items: [{ productId: cable, qty: 1, price: 50 }],
    });
    expect(paid.status).toBe(400);
    expect(snapshot()).toBe(before);

    const p = await quickStock([{ productId: cable, qty: 1, price: 50 }], { dealerId: dealer });
    const pending = snapshot();
    expect((await api("POST", `/purchases/${p.id}/payments`, { amount: 10, mode: "Cash" })).status).toBe(400);
    expect(snapshot()).toBe(pending);
  });

  test("requires exactly one unique, valid IMEI per tracked unit and stores IMEI 2 on the unit", async () => {
    const [a, b] = [newImei(), newImei()];
    const send = (item: any, extra = {}) =>
      api("POST", "/purchases", { entryType: "QUICK_STOCK", items: [{ productId: phone, price: 0, ...item }], ...extra });
    expect((await send({ qty: 2, imeis: [a] })).status).toBe(400);
    expect((await send({ qty: 1, imeis: [a, b] })).status).toBe(400);
    expect((await send({ qty: 1, imeis: ["123"] })).status).toBe(400);
    expect((await send({ qty: 1.5, imeis: [a] })).status).toBe(400);
    expect((await send({ qty: 1, imeis: [a] }, { secondaryImeis: { [a]: a } })).status).toBe(400);
    expect(get("SELECT COUNT(*) n FROM units WHERE product_id = ?", phone).n).toBe(0);

    await quickStock([{ productId: phone, qty: 1, imeis: [a] }], { secondaryImeis: { [a]: b } });
    expect(get("SELECT imei2 FROM units WHERE imei1 = ?", a).imei2).toBe(b);
    expect((await send({ qty: 1, imeis: [b] })).status).toBe(400);
  });
});

describe("Completing a pending purchase", () => {
  test("OWNER completes: stock and IDs unchanged, one ledger entry on the invoice date", async () => {
    // An earlier bill gives the dealer an opening balance to preserve.
    expect((await api("POST", "/purchases", standard([{ productId: cable, qty: 1, price: 70, gst: 0 }]))).status).toBe(201);
    const [a, b] = [newImei(), newImei()];
    const p = await quickStock([{ productId: phone, qty: 2, imeis: [a, b] }, { productId: cable, qty: 4 }]);
    const units = all("SELECT id, imei1, imei2, status, product_id FROM units WHERE purchase_id = ? ORDER BY id", p.id);
    const movements = all("SELECT id, unit_id, quantity, created_at FROM stock_movements WHERE reference_id = ? ORDER BY id", p.id);
    const qty = get("SELECT qty FROM products WHERE id = ?", cable).qty;

    const res = await api("PATCH", `/purchases/${p.id}`, bill(
      [{ productId: phone, rate: 1000, qty: 2 }, { productId: cable, rate: 25 }], { total: 2100 }
    ));
    expect(res.body.error).toBeUndefined();
    expect(res.status).toBe(200);
    expect(res.body.detailsStatus).toBe("COMPLETED");
    expect(res.body.total).toBe(2100);
    expect(res.body.dueAmount).toBe(2100);

    expect(all("SELECT id, imei1, imei2, status, product_id FROM units WHERE purchase_id = ? ORDER BY id", p.id)).toEqual(units);
    expect(all("SELECT id, unit_id, quantity, created_at FROM stock_movements WHERE reference_id = ? ORDER BY id", p.id)).toEqual(movements);
    expect(get("SELECT qty FROM products WHERE id = ?", cable).qty).toBe(qty);
    expect(get("SELECT SUM(quantity * cost_per_unit) v FROM stock_movements WHERE reference_id = ?", p.id).v).toBe(2100);

    const ledger = all("SELECT * FROM supplier_ledger WHERE supplier_id = ? ORDER BY rowid", dealer);
    expect(ledger.map((l) => [l.type, l.credit, l.balance])).toEqual([["PURCHASE", 70, 70], ["PURCHASE", 2100, 2170]]);
    expect(ledger[1].date).toBe("2026-09-10");
    expect(getSupplierDue(db, dealer)).toBe(2170);
    expect(get("SELECT COUNT(*) n FROM payments WHERE ref_id = ?", p.id).n).toBe(0);
    expect(get("SELECT COUNT(*) n FROM cashbook WHERE reference_id = ?", p.id).n).toBe(0);
    expect(get("SELECT COUNT(*) n FROM audit_logs WHERE record_id = ? AND action = 'PURCHASE_COMPLETE'", p.id).n).toBe(1);

    // A payment works normally from here on.
    const pay = await api("POST", `/purchases/${p.id}/payments`, { amount: 100, mode: "Cash" });
    expect(pay.status).toBe(201);
    expect(pay.body.purchase.dueAmount).toBe(2000);
    expect(getSupplierDue(db, dealer)).toBe(2070);
  });

  test("ADMIN completes; a repeat is rejected without any change", async () => {
    const p = await quickStock([{ productId: cable, qty: 1 }]);
    const input = bill([{ productId: cable, rate: 25 }]);
    expect((await api("PATCH", `/purchases/${p.id}`, input, "ADMIN")).status).toBe(200);
    const after = snapshot();
    const again = await api("PATCH", `/purchases/${p.id}`, input, "ADMIN");
    expect(again.status).toBe(409);
    expect(again.body.errorCode).toBe("PURCHASE_ALREADY_COMPLETED");
    expect(snapshot()).toBe(after);
  });

  test("other roles and anonymous callers are refused by the route and the service", async () => {
    const p = await quickStock([{ productId: cable, qty: 1 }]);
    const input = bill([{ productId: cable, rate: 25 }]);
    const before = snapshot();
    expect((await api("PATCH", `/purchases/${p.id}`, input, null)).status).toBe(401);
    expect((await api("PATCH", `/purchases/${p.id}`, input, "MANAGER")).status).toBe(403);
    expect((await api("PATCH", `/purchases/${p.id}`, input, "SALES")).status).toBe(403);
    expect(() => completePendingPurchase(db, p.id, input as any, { id: "x", name: "x", role: "MANAGER" })).toThrow("Only OWNER or ADMIN");
    expect(snapshot()).toBe(before);
  });

  test("rejects a duplicate dealer invoice and invalid bill details", async () => {
    await api("POST", "/purchases", standard([{ productId: cable, qty: 1, price: 70, gst: 0 }], { invoiceNo: "DUP-1" }));
    const p = await quickStock([{ productId: cable, qty: 3 }]);
    const line = { productId: cable, rate: 25 };
    const before = snapshot();
    const attempt = async (input: any) => (await api("PATCH", `/purchases/${p.id}`, input)).status;
    expect(await attempt(bill([line], { invoiceNo: " dup-1 " }))).toBe(409);
    for (const bad of [
      bill([line], { supplierId: "sup_none" }),
      bill([line], { supplierId: "missing" }),
      bill([line], { invoiceNo: "NO-BILL-9" }),
      bill([line], { date: "2026-02-30" }),
      bill([line], { date: "2999-01-01" }),
      bill([line], { total: 74 }),
      bill([]),
      bill([{ ...line, rate: 0 }]),
      bill([{ ...line, rate: "abc" }]),
      bill([{ ...line, qty: 4 }]),
      bill([{ ...line, discountAmount: 75 }]),
      bill([{ ...line, discountAmount: -1 }]),
      bill([{ ...line, gstRate: 101 }], { purchaseType: "GST" }),
    ]) expect(await attempt(bad)).toBe(400);
    expect((await api("PATCH", "/purchases/missing", bill([line]))).status).toBe(404);
    expect(snapshot()).toBe(before);
  });

  test("calculates GST with discount for exclusive, inclusive and interstate bills", async () => {
    const run = async (extra: any, line: any = {}) => {
      const p = await quickStock([{ productId: cable, qty: 2 }]);
      const res = await api("PATCH", `/purchases/${p.id}`, bill(
        [{ productId: cable, rate: 100, gstRate: 18, ...line }], { purchaseType: "GST", ...extra }
      ));
      expect(res.body.error).toBeUndefined();
      const { taxable_value, cgst_amount, sgst_amount, igst_amount, total } = get("SELECT * FROM purchases WHERE id = ?", p.id);
      return [taxable_value, cgst_amount, sgst_amount, igst_amount, total];
    };
    expect(await run({}, { discountAmount: 20 })).toEqual([180, 16.2, 16.2, 0, 212.4]);
    expect(await run({ rateMode: "INCLUSIVE" }, { rate: 118 })).toEqual([200, 18, 18, 0, 236]);
    db.prepare("UPDATE suppliers SET state_code = '27' WHERE id = ?").run(dealer);
    expect(await run({ otherCharges: 10, roundOff: -0.5 })).toEqual([200, 0, 0, 36, 245.5]);
  });
});

describe("Valuation", () => {
  const cost = (id: string) => get("SELECT purchase_price FROM products WHERE id = ?", id).purchase_price;

  test("tracked weighted average ignores unknown costs until completion", async () => {
    await api("POST", "/purchases", standard([{ productId: phone, qty: 1, price: 1000, gst: 0, imeis: [newImei()] }]));
    expect(cost(phone)).toBe(1000);
    const first = await quickStock([{ productId: phone, qty: 1, imeis: [newImei()] }]);
    await quickStock([{ productId: phone, qty: 1, imeis: [newImei()] }]);
    expect(cost(phone)).toBe(1000);
    expect((await api("PATCH", `/purchases/${first.id}`, bill([{ productId: phone, rate: 2000 }]))).status).toBe(200);
    expect(cost(phone)).toBe(1500);
  });

  test("unit costs add up exactly to the taxable value", async () => {
    const p = await quickStock([{ productId: phone, qty: 3, imeis: [newImei(), newImei(), newImei()] }]);
    await api("PATCH", `/purchases/${p.id}`, bill([{ productId: phone, rate: 100, discountAmount: 200 }]));
    const costs = all("SELECT cost_price c FROM units WHERE purchase_id = ? ORDER BY rowid", p.id).map((u) => u.c);
    expect(costs).toEqual([33.34, 33.33, 33.33]);
  });

  test("non-tracked cost is set by completion, but a newer costed purchase wins", async () => {
    const p = await quickStock([{ productId: cable, qty: 2 }]);
    expect(cost(cable)).toBe(0);
    await api("PATCH", `/purchases/${p.id}`, bill([{ productId: cable, rate: 40 }]));
    expect(cost(cable)).toBe(40);

    const older = await quickStock([{ productId: cable, qty: 1 }]);
    await api("POST", "/purchases", standard([{ productId: cable, qty: 1, price: 60, gst: 0 }]));
    await api("PATCH", `/purchases/${older.id}`, bill([{ productId: cable, rate: 45 }]));
    expect(cost(cable)).toBe(60);
    expect(get("SELECT qty FROM products WHERE id = ?", cable).qty).toBe(4);
  });
});

describe("Stock already used", () => {
  const refused = async (id: string, items: any[]) => {
    const before = snapshot();
    const res = await api("PATCH", `/purchases/${id}`, bill(items));
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("Cannot complete");
    expect(snapshot()).toBe(before);
  };
  const sell = (item: any) => createSale(db, {
    customerId: "c_qs", invoiceType: "NON_GST", discount: 0,
    items: [{ name: "x", qty: 1, price: 100, gst: 0, costPrice: 0, ...item }],
    payments: [{ mode: "Cash", amount: 100 }],
  } as any);

  test("sold phone and sold accessory", async () => {
    const imei = newImei();
    const p = await quickStock([{ productId: phone, qty: 1, price: 900, imeis: [imei] }]);
    sell({ productId: phone, imei, unitId: get("SELECT id FROM units WHERE imei1 = ?", imei).id });
    await refused(p.id, [{ productId: phone, rate: 1000 }]);

    const q = await quickStock([{ productId: cable, qty: 5, price: 20 }]);
    sell({ productId: cable });
    await refused(q.id, [{ productId: cable, rate: 25 }]);
  });

  test("sales made before the entry do not block it", async () => {
    await api("POST", "/purchases", standard([{ productId: cable, qty: 2, price: 10, gst: 0 }]));
    sell({ productId: cable });
    const p = await quickStock([{ productId: cable, qty: 2 }]);
    expect((await api("PATCH", `/purchases/${p.id}`, bill([{ productId: cable, rate: 25 }]))).status).toBe(200);
  });

  test("repair, EMI, order, return and credit note references", async () => {
    const refs: Array<[string, (unit: any) => Record<string, any>]> = [
      ["repairs", (u) => ({ imei: u.imei1 })],
      ["emi_accounts", (u) => ({ imei: u.imei1 })],
      ["emi_receivables", (u) => ({ imei: u.imei1 })],
      ["order_items", (u) => ({ unit_id: u.id })],
      ["return_items", (u) => ({ unit_id: u.id })],
      ["credit_note_items", (u) => ({ imei: u.imei1 })],
      ["stock_movements", (u) => ({ unit_id: u.id, movement_type: "DAMAGE" })],
    ];
    db.exec("PRAGMA foreign_keys = OFF");
    try {
      for (const [table, link] of refs) {
        const p = await quickStock([{ productId: phone, qty: 1, imeis: [newImei()] }]);
        const unit = get("SELECT * FROM units WHERE purchase_id = ?", p.id);
        // Fill just the mandatory columns so each reference is tested on its own.
        const row: Record<string, any> = {};
        for (const c of all(`PRAGMA table_info(${table})`)) {
          if (c.pk || (c.notnull && c.dflt_value === null)) row[c.name] = /REAL|INT/.test(c.type) ? 1 : `x${++seq}`;
        }
        Object.assign(row, link(unit));
        db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`)
          .run(...Object.values(row));
        await refused(p.id, [{ productId: phone, rate: 1000 }]);
        db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(row["id"]);
      }
    } finally {
      db.exec("PRAGMA foreign_keys = ON");
    }
  });

  test("pending stock cannot be returned to the dealer, debited or edited", async () => {
    const p = await quickStock([{ productId: cable, qty: 1, price: 10 }], { dealerId: dealer });
    const before = snapshot();
    expect(() => recordPurchaseReturn(db, {
      purchaseId: p.id, reason: "x", items: [{ productId: cable, name: "x", qty: 1, price: 10, gst: 0, costPrice: 10 }],
    } as any)).toThrow("Complete the purchase details");
    const edit = await api("PUT", `/purchases/${p.id}`, {
      ...bill([{ productId: cable, qty: 1, price: 10 }]), changeSummary: "x", reason: "x",
    });
    expect(edit.status).toBe(400);
    expect(edit.body.error).toContain("Complete the pending purchase");
    expect(snapshot()).toBe(before);
  });
});

describe("Atomicity", () => {
  const failing = async (trigger: string) => {
    const p = await quickStock([{ productId: phone, qty: 1, imeis: [newImei()] }, { productId: cable, qty: 2 }]);
    const before = snapshot();
    db.exec(`CREATE TRIGGER qs_fail ${trigger}`);
    try {
      const res = await api("PATCH", `/purchases/${p.id}`, bill(
        [{ productId: phone, rate: 1000 }, { productId: cable, rate: 25 }],
        { attachments: [{ fileName: "bill.pdf", fileData: PDF }] }
      ));
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(snapshot()).toBe(before);
      return res;
    } finally {
      db.exec("DROP TRIGGER qs_fail");
    }
  };

  test("a failure at the last step rolls back every change", async () => {
    await failing("BEFORE UPDATE OF details_status ON purchases BEGIN SELECT RAISE(ABORT, 'boom'); END");
  });

  test("a missing audit record rolls back every change", async () => {
    const res = await failing("BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(IGNORE); END");
    expect(res.body.errorCode).toBe("AUDIT_FAILED");
  });
});

describe("Purchase route security", () => {
  test("every purchase route needs a session, and SALES has no purchase access", async () => {
    const p = await quickStock([{ productId: cable, qty: 1 }]);
    const routes: Array<[string, string, any?]> = [
      ["GET", "/purchases"], ["GET", `/purchases/${p.id}`], ["POST", "/purchases", {}],
      ["PATCH", `/purchases/${p.id}`, {}], ["PUT", `/purchases/${p.id}`, {}],
      ["GET", `/purchases/${p.id}/attachments`], ["POST", `/purchases/${p.id}/attachments`, {}],
      ["DELETE", "/purchases/attachments/x"], ["DELETE", `/purchases/${p.id}/attachments/x`],
      ["GET", `/purchases/${p.id}/payments`], ["POST", `/purchases/${p.id}/payments`, {}],
      ["DELETE", `/purchases/${p.id}/payments/x`],
      ["POST", "/purchases/extract-invoice", {}], ["GET", "/purchases/check-duplicate"], ["GET", "/purchases/next-invoice-no"],
    ];
    const before = snapshot();
    for (const [method, path, body] of routes) {
      expect([method, path, (await api(method, path, body, null)).status]).toEqual([method, path, 401]);
      expect([method, path, (await api(method, path, body, "SALES")).status]).toEqual([method, path, 403]);
    }
    expect(snapshot()).toBe(before);
  });

  test("invalid attachments are rejected", async () => {
    const p = await quickStock([{ productId: cable, qty: 1 }]);
    const before = snapshot();
    const send = async (fileData: any, fileType = "application/pdf") =>
      (await api("POST", `/purchases/${p.id}/attachments`, { fileName: "a.pdf", fileType, fileSize: 1, fileData })).status;
    expect(await send(`data:application/pdf;base64,${Buffer.from("<html></html>").toString("base64")}`)).toBe(415);
    expect(await send("data:application/pdf;base64,JVBERi0xLjQKJ...")).toBe(400);
    expect(await send("data:application/pdf,%PDF-1.4")).toBe(400);
    expect(await send("")).toBe(400);
    expect(await send(undefined)).toBe(400);
    const big = Buffer.alloc(1024 * 1024 + 1, 0x20);
    big.write("%PDF-");
    expect(await send(big.toString("base64"))).toBe(413);
    expect((await api("POST", "/purchases/missing/attachments", { fileData: PDF })).status).toBe(404);
    expect(snapshot()).toBe(before);
  });

  test("a valid attachment is stored with its real type and size, and stays private and linked", async () => {
    const p = await quickStock([{ productId: cable, qty: 1 }], {
      attachments: [{ fileName: "../../bill.pdf", fileType: "text/html", fileSize: 999999, fileData: PDF }],
    });
    const other = await quickStock([{ productId: cable, qty: 1 }]);
    const [att] = (await api("GET", `/purchases/${p.id}/attachments`)).body;
    expect(att).toMatchObject({ purchaseId: p.id, fileName: "bill.pdf", fileType: "application/pdf", fileData: PDF });
    expect(att.fileSize).toBe(Buffer.from(PDF.split(",")[1]!, "base64").length);

    const full = await api("GET", "/db");
    expect(full.body.purchaseAttachments.find((a: any) => a.id === att.id).fileData).toBe("");

    expect((await api("DELETE", `/purchases/${other.id}/attachments/${att.id}`)).status).toBe(404);
    expect((await api("DELETE", `/purchases/${p.id}/attachments/${att.id}`, undefined, "MANAGER")).status).toBe(403);
    expect((await api("DELETE", `/purchases/${p.id}/attachments/${att.id}`)).status).toBe(200);
    expect((await api("GET", `/purchases/${p.id}/attachments`)).body).toEqual([]);
  });

  test("an attachment sent with the bill is saved on completion", async () => {
    const p = await quickStock([{ productId: cable, qty: 1 }]);
    const input = bill([{ productId: cable, rate: 25 }], { attachments: [{ fileName: "bill.pdf", fileData: PDF }] });
    expect((await api("PATCH", `/purchases/${p.id}`, input)).status).toBe(200);
    expect((await api("GET", `/purchases/${p.id}/attachments`)).body).toHaveLength(1);
  });
});

describe("Existing purchase workflows", () => {
  test("standard GST and non-GST purchases are completed bills with a ledger entry", async () => {
    const gst = await api("POST", "/purchases", standard(
      [{ productId: cable, qty: 2, rateExcludingTax: 100, gstRate: 18 }], { purchaseType: "GST" }));
    const non = await api("POST", "/purchases", standard([{ productId: cable, qty: 1, price: 50, gst: 0 }]));
    expect([gst.body.total, gst.body.detailsStatus]).toEqual([236, "COMPLETED"]);
    expect([non.body.total, non.body.detailsStatus]).toEqual([50, "COMPLETED"]);
    expect(getSupplierDue(db, dealer)).toBe(286);
  });

  test("payments can be added and deleted only through their own purchase", async () => {
    const a = (await api("POST", "/purchases", standard([{ productId: cable, qty: 1, price: 50, gst: 0 }]))).body;
    const b = (await api("POST", "/purchases", standard([{ productId: cable, qty: 1, price: 50, gst: 0 }]))).body;
    const pay = await api("POST", `/purchases/${a.id}/payments`, { amount: 20, mode: "Cash", user: "forged" });
    expect(pay.status).toBe(201);
    expect(pay.body.payment.userName).toBe("QS OWNER");
    const id = pay.body.payment.id;
    expect((await api("DELETE", `/purchases/${b.id}/payments/${id}`)).status).toBe(400);
    const del = await api("DELETE", `/purchases/${a.id}/payments/${id}`);
    expect(del.status).toBe(200);
    expect(del.body.purchase.dueAmount).toBe(50);
    expect(getSupplierDue(db, dealer)).toBe(100);
    expect((await api("POST", `/purchases/${a.id}/payments`, { amount: "x", mode: "Cash" })).status).toBe(400);
  });

  test("a standard purchase can still be edited", async () => {
    const p = (await api("POST", "/purchases", standard([{ productId: cable, qty: 1, price: 50, gst: 0 }]))).body;
    const res = await api("PUT", `/purchases/${p.id}`, {
      ...standard([{ productId: cable, qty: 2, price: 40, rateExcludingTax: 40 }]), changeSummary: "qty", reason: "typo",
    });
    expect(res.body.error).toBeUndefined();
    expect([res.status, res.body.total]).toEqual([200, 80]);
    expect(get("SELECT qty FROM products WHERE id = ?", cable).qty).toBe(2);
  });
});
