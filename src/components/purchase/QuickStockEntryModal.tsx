import { useState } from "react";
import { Button, Field, Input, Modal, Select } from "@/components/ui";
import { todayISO } from "@/lib/format";
import { BILL_ACCEPT, purchaseErrorMessage, readBillFile } from "@/lib/purchaseBill";
import { useStore } from "@/lib/store";
import { productsApi } from "@/services/api";

const MAX_TRACKED_QTY = 50;

interface QuickStockEntryModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

export function QuickStockEntryModal({ open, onClose, onSuccess }: QuickStockEntryModalProps) {
  const { db, recordPurchase, refreshFromBackend } = useStore();
  const [selectedProductId, setSelectedProductId] = useState<string>("__new__");
  const [category, setCategory] = useState("Mobile");
  const [subcategory, setSubcategory] = useState("Smartphone");
  const [brand, setBrand] = useState("");
  const [model, setModel] = useState("");
  const [variant, setVariant] = useState("");
  const [imeiRows, setImeiRows] = useState<Array<{ imei1: string; imei2: string }>>([]);
  const [qty, setQty] = useState("1");
  const [entryDate, setEntryDate] = useState(todayISO());
  const [dealerId, setDealerId] = useState("");
  const [purchaseRate, setPurchaseRate] = useState("");
  const [billFile, setBillFile] = useState<File | null>(null);
  const [notes, setNotes] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState("");

  const isNew = selectedProductId === "__new__";
  const existingProduct = db.products.find((p) => p.id === selectedProductId);
  // Existing products keep their own tracking mode; the server applies the same rule.
  const isTracked = isNew ? /mobile|phone/i.test(category) : Boolean(existingProduct?.tracked);
  const numQty = Number(qty);
  const visibleRows = isTracked && Number.isInteger(numQty) ? Math.min(Math.max(numQty, 0), MAX_TRACKED_QTY) : 0;
  const rows = Array.from({ length: visibleRows }, (_, i) => imeiRows[i] ?? { imei1: "", imei2: "" });

  const setImei = (index: number, patch: Partial<{ imei1: string; imei2: string }>) =>
    setImeiRows((current) => {
      const next = Array.from(
        { length: Math.max(current.length, index + 1) },
        (_, i) => current[i] ?? { imei1: "", imei2: "" }
      );
      next[index] = { ...next[index]!, ...patch };
      return next;
    });

  const handleProductSelect = (prodId: string) => {
    setSelectedProductId(prodId);
    const p = db.products.find((x) => x.id === prodId);
    if (p) {
      setCategory(p.category || "Mobile");
      setBrand(p.brand || "");
      setModel(p.name || "");
      setVariant(p.variant || "");
    }
  };

  const validate = (): string => {
    if (!Number.isInteger(numQty) || numQty < 1) return "Quantity must be a positive whole number.";
    if (!isTracked) return "";
    if (numQty > MAX_TRACKED_QTY) return `Add at most ${MAX_TRACKED_QTY} phones in one entry.`;

    const seen = new Set<string>();
    for (const [index, row] of rows.entries()) {
      const primary = row.imei1.trim();
      const secondary = row.imei2.trim();
      if (!primary) return `IMEI 1 is required for phone ${index + 1}.`;
      for (const imei of [primary, secondary].filter(Boolean)) {
        if (!/^\d{14,16}$/.test(imei) && imei.length < 8) return `IMEI ${imei} is not valid.`;
        if (seen.has(imei)) return `IMEI ${imei} is entered more than once.`;
        if (db.units.some((u) => u.imei1 === imei || u.imei2 === imei)) {
          return `IMEI ${imei} already exists in inventory.`;
        }
        seen.add(imei);
      }
    }
    return "";
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    const problem = validate();
    setError(problem);
    if (problem) return;

    setIsSaving(true);
    try {
      const attachments = billFile ? [await readBillFile(billFile)] : [];
      const rate = Number(purchaseRate) || 0;

      let productId = selectedProductId;
      let productName = existingProduct?.name || model.trim();
      if (isNew) {
        // Wait for the product to be saved: the stock entry refers to it.
        const created = await productsApi.addProduct({
          name: [brand.trim(), model.trim(), variant.trim()].filter(Boolean).join(" "),
          brand: brand.trim() || "Generic",
          category: category.trim() || "Mobile",
          model: model.trim(),
          ...(variant.trim() ? { variant: variant.trim() } : {}),
          tracked: isTracked,
          mrp: rate,
          purchasePrice: rate,
          sellingPrice: rate,
          gst: 18,
          warrantyMonths: 12,
          reorderLevel: 2,
          qty: 0,
        });
        productId = created.id;
        productName = created.name;
      }

      const imeis = rows.map((row) => row.imei1.trim());
      try {
        await recordPurchase({
          entryType: "QUICK_STOCK",
          dealerId,
          supplierId: dealerId,
          date: entryDate,
          purchaseType: "NON_GST",
          rateMode: "INCLUSIVE",
          items: [{ productId, name: productName, qty: numQty, price: rate, gstRate: 0, imeis }],
          imeis: isTracked ? { [productId]: imeis } : {},
          secondaryImeis: Object.fromEntries(
            rows.filter((row) => row.imei2.trim()).map((row) => [row.imei1.trim(), row.imei2.trim()])
          ),
          paid: 0,
          mode: "Credit",
          otherReferences: [notes.trim(), subcategory.trim() ? `Subcategory: ${subcategory.trim()}` : ""]
            .filter(Boolean)
            .join(" | "),
          attachments,
        } as any);
      } catch (err) {
        if (isNew) {
          // The product exists now, so a retry must reuse it instead of adding it again.
          await refreshFromBackend();
          setSelectedProductId(productId);
        }
        throw err;
      }

      onSuccess?.();
      onClose();
    } catch (err) {
      setError(purchaseErrorMessage(err, "Failed to save quick stock entry"));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Quick Stock Entry – Bill Pending" wide>
      <form onSubmit={handleSubmit} className="space-y-3">
        {error && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs font-semibold text-destructive">
            {error}
          </div>
        )}

        <Field label="Select Existing Product or Create New">
          <Select value={selectedProductId} onChange={(e) => handleProductSelect(e.target.value)}>
            <option value="__new__">+ New Product / Model</option>
            {db.products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.brand})
              </option>
            ))}
          </Select>
        </Field>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Category *">
            <Input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Mobile / Accessory" required />
          </Field>
          <Field label="Subcategory">
            <Input value={subcategory} onChange={(e) => setSubcategory(e.target.value)} placeholder="Smartphone / Charger" />
          </Field>
          <Field label="Brand">
            <Input value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="e.g. Samsung, Apple" />
          </Field>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Product Model *">
            <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder="e.g. Galaxy A55" required />
          </Field>
          <Field label="RAM / Storage / Variant">
            <Input value={variant} onChange={(e) => setVariant(e.target.value)} placeholder="e.g. 8GB / 128GB" />
          </Field>
          <Field label="Quantity *">
            <Input type="number" min="1" value={qty} onChange={(e) => setQty(e.target.value)} required />
          </Field>
        </div>

        {rows.map((row, index) => (
          <div key={index} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={`Phone ${index + 1} – IMEI 1 *`}>
              <Input value={row.imei1} onChange={(e) => setImei(index, { imei1: e.target.value })} placeholder="15-digit IMEI 1" required />
            </Field>
            <Field label={`Phone ${index + 1} – IMEI 2 (Optional)`}>
              <Input value={row.imei2} onChange={(e) => setImei(index, { imei2: e.target.value })} placeholder="15-digit IMEI 2" />
            </Field>
          </div>
        ))}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Entry Date *">
            <Input type="date" value={entryDate} onChange={(e) => setEntryDate(e.target.value)} required />
          </Field>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Dealer Name (Optional)">
            <Select value={dealerId} onChange={(e) => setDealerId(e.target.value)}>
              <option value="">-- Dealer Pending --</option>
              {db.suppliers
                .filter((s) => s.id !== "sup_none")
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Purchase Rate ₹ (Optional)">
            <Input type="number" min="0" value={purchaseRate} onChange={(e) => setPurchaseRate(e.target.value)} placeholder="Rate Pending" />
          </Field>
          <Field label="Purchase Bill (Optional, max 1 MB)">
            <Input
              type="file"
              accept={BILL_ACCEPT}
              onChange={(e) => setBillFile(e.target.files?.[0] ?? null)}
            />
          </Field>
        </div>

        <Field label="Notes (Optional)">
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Any remarks..." />
        </Field>

        <div className="flex justify-end gap-2 border-t border-border pt-3">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={isSaving}>
            {isSaving ? "Saving Stock..." : "Save Stock (Bill Pending)"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
