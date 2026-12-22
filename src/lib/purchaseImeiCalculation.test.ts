import { describe, expect, it } from "bun:test";
import { calculatePurchaseImeiRates } from "./purchaseImeiCalculation";

describe("Per-IMEI purchase GST and discount calculations", () => {
  it("calculates GST-inclusive rates with discount and individual IMEI costs", () => {
    const result = calculatePurchaseImeiRates({
      qty: 2,
      gstRate: 18,
      purchaseType: "GST",
      rateMode: "INCLUSIVE",
      isIntrastate: true,
      rawEnteredRate: 11800,
      discountPct: 10,
      itemImeis: ["IMEI-001", "IMEI-002"],
      unitEnteredRates: [11800, 23600],
    });

    expect(result.discountAmount).toBe(3540);
    expect(result.taxable).toBe(27000);
    expect(result.cgstAmount).toBe(2430);
    expect(result.sgstAmount).toBe(2430);
    expect(result.totalAmount).toBe(31860);
    expect(result.imeiPurchaseRates).toEqual([
      { imei: "IMEI-001", purchaseRate: 9000 },
      { imei: "IMEI-002", purchaseRate: 18000 },
    ]);
  });

  it("calculates GST-exclusive rates with discount and individual IMEI costs", () => {
    const result = calculatePurchaseImeiRates({
      qty: 2,
      gstRate: 18,
      purchaseType: "GST",
      rateMode: "EXCLUSIVE",
      isIntrastate: true,
      rawEnteredRate: 10000,
      discountPct: 10,
      itemImeis: ["IMEI-003", "IMEI-004"],
      unitEnteredRates: [10000, 20000],
    });

    expect(result.discountAmount).toBe(3000);
    expect(result.taxable).toBe(27000);
    expect(result.cgstAmount).toBe(2430);
    expect(result.sgstAmount).toBe(2430);
    expect(result.totalAmount).toBe(31860);
    expect(result.imeiPurchaseRates).toEqual([
      { imei: "IMEI-003", purchaseRate: 9000 },
      { imei: "IMEI-004", purchaseRate: 18000 },
    ]);
  });

  it("calculates IGST for inter-state GST-exclusive purchases", () => {
    const result = calculatePurchaseImeiRates({
      qty: 2,
      gstRate: 18,
      purchaseType: "GST",
      rateMode: "EXCLUSIVE",
      isIntrastate: false,
      rawEnteredRate: 10000,
      discountPct: 0,
      itemImeis: ["IMEI-005", "IMEI-006"],
      unitEnteredRates: [10000, 12000],
    });

    expect(result.taxable).toBe(22000);
    expect(result.igstPct).toBe(18);
    expect(result.igstAmount).toBe(3960);
    expect(result.cgstAmount).toBe(0);
    expect(result.sgstAmount).toBe(0);
    expect(result.totalAmount).toBe(25960);
  });

  it("calculates non-GST purchases without adding tax", () => {
    const result = calculatePurchaseImeiRates({
      qty: 2,
      gstRate: 0,
      purchaseType: "NON_GST",
      rateMode: "INCLUSIVE",
      isIntrastate: true,
      rawEnteredRate: 10000,
      discountPct: 10,
      itemImeis: ["IMEI-007", "IMEI-008"],
      unitEnteredRates: [10000, 12000],
    });

    expect(result.discountAmount).toBe(2200);
    expect(result.taxable).toBe(19800);
    expect(result.totalAmount).toBe(19800);
    expect(result.cgstAmount).toBe(0);
    expect(result.sgstAmount).toBe(0);
    expect(result.imeiPurchaseRates).toEqual([
      { imei: "IMEI-007", purchaseRate: 9000 },
      { imei: "IMEI-008", purchaseRate: 10800 },
    ]);
  });

  it("preserves exact taxable total when per-IMEI allocation needs rounding", () => {
    const result = calculatePurchaseImeiRates({
      qty: 3,
      gstRate: 18,
      purchaseType: "GST",
      rateMode: "INCLUSIVE",
      isIntrastate: false,
      rawEnteredRate: 100,
      discountPct: 0,
      itemImeis: ["IMEI-009", "IMEI-010", "IMEI-011"],
      unitEnteredRates: [100, 100, 100],
    });

    const rates = result.imeiPurchaseRates || [];
    const allocatedTotal = rates.reduce(
      (sum, entry) => sum + entry.purchaseRate,
      0
    );

    expect(result.taxable).toBe(254.24);
    expect(rates.map((entry) => entry.purchaseRate)).toEqual([
      84.75,
      84.75,
      84.74,
    ]);
    expect(allocatedTotal).toBe(result.taxable);
  });
});
