export type ImeiPurchaseRate = {
  imei: string;
  purchaseRate: number;
};

export interface PurchaseImeiCalculationInput {
  qty: number;
  gstRate: number;
  purchaseType: "GST" | "NON_GST";
  rateMode: "INCLUSIVE" | "EXCLUSIVE";
  isIntrastate: boolean;
  rawEnteredRate: number;
  discountPct: number;
  discountAmount?: number;
  itemImeis: string[];
  unitEnteredRates: number[] | null;
}

export interface PurchaseImeiCalculationResult {
  rateExcl: number;
  rateIncl: number;
  taxable: number;
  cgstPct: number;
  cgstAmount: number;
  sgstPct: number;
  sgstAmount: number;
  igstPct: number;
  igstAmount: number;
  totalAmount: number;
  discountAmount: number;
  imeiPurchaseRates?: ImeiPurchaseRate[];
}

const round2 = (value: number) => Math.round(value * 100) / 100;

export function calculatePurchaseImeiRates(
  input: PurchaseImeiCalculationInput
): PurchaseImeiCalculationResult {
  const {
    qty,
    gstRate,
    purchaseType,
    rateMode,
    isIntrastate,
    rawEnteredRate,
    discountPct,
    discountAmount: enteredDiscountAmount,
    itemImeis,
    unitEnteredRates,
  } = input;

  const enteredGrossTotal = unitEnteredRates
    ? unitEnteredRates.reduce((sum, rate) => sum + rate, 0)
    : rawEnteredRate * qty;

  const averageEnteredRate = enteredGrossTotal / qty;

  let rateExcl = 0;
  let rateIncl = 0;
  let taxable = 0;
  let cgstPct = 0;
  let cgstAmount = 0;
  let sgstPct = 0;
  let sgstAmount = 0;
  let igstPct = 0;
  let igstAmount = 0;
  let totalAmount = 0;
  let calculatedDiscountAmount = 0;

  if (purchaseType === "NON_GST" || gstRate === 0) {
    rateExcl = averageEnteredRate;
    rateIncl = averageEnteredRate;

    calculatedDiscountAmount =
      enteredDiscountAmount ||
      round2((enteredGrossTotal * discountPct) / 100);

    taxable = Math.max(
      0,
      round2(enteredGrossTotal - calculatedDiscountAmount)
    );

    totalAmount = taxable;
  } else if (rateMode === "INCLUSIVE") {
    rateIncl = averageEnteredRate;
    rateExcl = round2(
      enteredGrossTotal / (1 + gstRate / 100) / qty
    );

    calculatedDiscountAmount =
      enteredDiscountAmount ||
      round2((enteredGrossTotal * discountPct) / 100);

    totalAmount = Math.max(
      0,
      round2(enteredGrossTotal - calculatedDiscountAmount)
    );

    taxable = round2(totalAmount / (1 + gstRate / 100));
    const lineTax = round2(totalAmount - taxable);

    if (isIntrastate) {
      cgstPct = gstRate / 2;
      sgstPct = gstRate / 2;
      cgstAmount = round2(lineTax / 2);
      sgstAmount = round2(lineTax - cgstAmount);
    } else {
      igstPct = gstRate;
      igstAmount = lineTax;
    }
  } else {
    rateExcl = averageEnteredRate;
    rateIncl = round2(rateExcl * (1 + gstRate / 100));

    calculatedDiscountAmount =
      enteredDiscountAmount ||
      round2((enteredGrossTotal * discountPct) / 100);

    taxable = Math.max(
      0,
      round2(enteredGrossTotal - calculatedDiscountAmount)
    );

    if (isIntrastate) {
      cgstPct = gstRate / 2;
      sgstPct = gstRate / 2;
      cgstAmount = round2(taxable * (cgstPct / 100));
      sgstAmount = round2(taxable * (sgstPct / 100));
    } else {
      igstPct = gstRate;
      igstAmount = round2(taxable * (igstPct / 100));
    }

    totalAmount = round2(
      taxable + cgstAmount + sgstAmount + igstAmount
    );
  }

  let imeiPurchaseRates: ImeiPurchaseRate[] | undefined;

  if (unitEnteredRates) {
    const roundedTotal = Math.max(0, round2(taxable));
    const weightTotal = unitEnteredRates.reduce(
      (sum, value) => sum + Math.max(0, value),
      0
    );

    let allocated = 0;

    const allocatedRates = unitEnteredRates.map((weight, index) => {
      if (index === unitEnteredRates.length - 1) {
        return round2(roundedTotal - allocated);
      }

      const share =
        weightTotal > 0
          ? round2(
              (roundedTotal * Math.max(0, weight)) / weightTotal
            )
          : round2(roundedTotal / unitEnteredRates.length);

      allocated += share;
      return share;
    });

    imeiPurchaseRates = allocatedRates.map((purchaseRate, index) => ({
      imei: itemImeis[index],
      purchaseRate,
    }));
  }

  return {
    rateExcl,
    rateIncl,
    taxable,
    cgstPct,
    cgstAmount,
    sgstPct,
    sgstAmount,
    igstPct,
    igstAmount,
    totalAmount,
    discountAmount: calculatedDiscountAmount,
    ...(imeiPurchaseRates ? { imeiPurchaseRates } : {}),
  };
}
