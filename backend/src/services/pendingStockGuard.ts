import type { DatabaseSync } from "node:sqlite";
import { HttpError } from "./httpError";

/**
 * Stops Quick Stock whose purchase cost is still unknown from being consumed.
 * Selling it would record zero cost and overstate profit permanently.
 */
export function assertStockCostKnown(
  db: DatabaseSync,
  item: { productId?: string | null; unitId?: string | null; imei?: string | null; qty: number; name?: string }
): void {
  const refuse = (label: string): never => {
    throw new HttpError(
      `${label} came from a Quick Stock entry whose purchase cost is not known yet. Complete its purchase details first.`,
      409,
      "PURCHASE_COST_PENDING"
    );
  };

  if (item.unitId || item.imei) {
    const unit = db.prepare(`
      SELECT u.imei1 FROM units u JOIN purchases p ON p.id = u.purchase_id
      WHERE (u.id = ? OR u.imei1 = ? OR u.imei2 = ?)
        AND p.details_status = 'PENDING' AND u.cost_price <= 0 AND u.purchase_price <= 0
    `).get(item.unitId ?? null, item.imei || null, item.imei || null) as any;
    if (unit) refuse(`IMEI ${unit.imei1}`);
    return;
  }

  if (!item.productId) return;
  const row = db.prepare(`
    SELECT pr.qty, pr.name, (
      SELECT COALESCE(SUM(pi.qty), 0) FROM purchase_items pi JOIN purchases p ON p.id = pi.purchase_id
      WHERE pi.product_id = pr.id AND p.details_status = 'PENDING' AND pi.cost_price <= 0
    ) AS pending
    FROM products pr WHERE pr.id = ? AND pr.tracked = 0
  `).get(item.productId) as any;
  if (row && row.pending > 0 && row.qty - item.qty < row.pending) refuse(`Stock of '${row.name}'`);
}
