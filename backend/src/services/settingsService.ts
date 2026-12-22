import type { DatabaseSync } from "node:sqlite";
import type { Settings } from "../../../shared/types";
import { getSettings } from "../repositories/repository";
import { resetDatabase, wipeAllData } from "../../../database/schema";
export { getSettings };

export function updateSettings(db: DatabaseSync, patch: Partial<Settings>): Settings {
  const current = getSettings(db);
  const updated: Settings = {
    ...current,
    ...patch,
  };

  const stmt = db.prepare(`
    INSERT OR REPLACE INTO settings (
      id, shop_name, tagline, owner_name, phone, address, gstin, default_gst, invoice_prefix, opening_cash,
      shop_latitude, shop_longitude, allowed_radius_meters, logo_url, brands_banner_url, location_qr_url,
      upi_id, upi_qr_url, city, state, state_code, pincode, pan, whatsapp, email, website,
      bank_name, bank_account_no, bank_ifsc, bank_branch, terms_and_conditions,
      watermark_enabled, watermark_text, signature_url, signature_title,
      gst_invoice_prefix, nongst_invoice_prefix, purchase_invoice_prefix,
      primary_color, secondary_color, deals_in, business_services, footer_text
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  stmt.run(
    "shop",
    updated.shopName,
    updated.tagline,
    updated.ownerName,
    updated.phone,
    updated.address,
    updated.gstin,
    updated.defaultGst,
    updated.invoicePrefix || "INV/",
    updated.openingCash ?? 0,
    updated.shopLatitude ?? 0,
    updated.shopLongitude ?? 0,
    updated.allowedRadiusMeters ?? 200,
    updated.logoUrl ?? "",
    updated.brandsBannerUrl ?? "",
    updated.locationQrUrl ?? "",
    updated.upiId ?? "",
    updated.upiQrUrl ?? null,
    updated.city ?? "",
    updated.state ?? "",
    updated.stateCode ?? "",
    updated.pincode ?? "",
    updated.pan ?? "",
    updated.whatsapp ?? updated.phone,
    updated.email ?? "",
    updated.website ?? null,
    updated.bankName ?? "",
    updated.bankAccountNo ?? "",
    updated.bankIfsc ?? "",
    updated.bankBranch ?? "",
    updated.termsAndConditions ? JSON.stringify(updated.termsAndConditions) : null,
    updated.watermarkEnabled === true ? 1 : 0,
    updated.watermarkText ?? "",
    updated.signatureUrl ?? null,
    updated.signatureTitle ?? "Authorised Signatory",
    updated.gstInvoicePrefix ?? "GST/",
    updated.nongstInvoicePrefix ?? "INV/",
    updated.purchaseInvoicePrefix ?? "PUR/",
    updated.primaryColor ?? "#000000",
    updated.secondaryColor ?? "#f97316",
    updated.dealsIn ?? "",
    updated.businessServices ?? "",
    updated.footerText ?? ""
  );

  return updated;
}

export function resetDemoData(db: DatabaseSync): void {
  resetDatabase(db);
}

export function wipeStoreData(db: DatabaseSync): void {
  wipeAllData(db);
}
