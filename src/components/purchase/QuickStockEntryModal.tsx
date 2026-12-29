import { useMemo, useState } from "react";
import { Scan } from "lucide-react";
import { BarcodeScannerModal } from "@/components/BarcodeScannerModal";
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

interface QueuedQuickItem {
  productId: string;
  isNew: boolean;
  tracked: boolean;
  category: string;
  subcategory: string;
  brand: string;
  model: string;
  variant: string;
  fullName: string;
  rows: Array<{ imei1: string; imei2: string }>;
  qty: number;
  rate: number;
}

export function QuickStockEntryModal({ open, onClose, onSuccess }: QuickStockEntryModalProps) {
  const { db, recordPurchase, refreshFromBackend } = useStore();
  const [selectedProductId, setSelectedProductId] = useState<string>("__new__");
  const [productSearch, setProductSearch] = useState("");
  const [showDropdown, setShowDropdown] = useState(false);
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
  const [queuedItems, setQueuedItems] = useState<QueuedQuickItem[]>([]);
  const [scannerTarget, setScannerTarget] = useState<{ index: number; field: "imei1" | "imei2" } | null>(null);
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

  // With products already queued, an untouched form is simply left out of the entry.
  const hasCurrent = !isNew || Boolean(brand.trim() || model.trim() || rows.some((row) => row.imei1.trim() || row.imei2.trim()));
  const currentRequired = queuedItems.length === 0 || hasCurrent;

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    if (!q) return db.products.slice(0, 30);
    return db.products
      .filter((p) => [p.name, p.brand, p.model].some((text) => (text || "").toLowerCase().includes(q)))
      .slice(0, 30);
  }, [db.products, productSearch]);

  const handleProductSelect = (prodId: string) => {
    setSelectedProductId(prodId);
    setShowDropdown(false);
    const p = db.products.find((x) => x.id === prodId);
    setProductSearch(p ? `${p.name} (${p.brand})` : "");
    setBrand(p?.brand || "");
    setModel(p?.name || "");
    setVariant(p?.variant || "");
    if (p) setCategory(p.category || "Mobile");
  };

  const handleSearchChange = (text: string) => {
    // Typing after a choice drops it, so stock never goes to a product no longer shown.
    if (!isNew) handleProductSelect("__new__");
    setProductSearch(text);
    setShowDropdown(true);
  };

  const resetCurrent = () => {
    handleProductSelect("__new__");
    setImeiRows([]);
    setQty("1");
    setPurchaseRate("");
  };

  const validate = (): string => {
    if (isNew && !model.trim()) return "Product Model is required.";
    if (!Number.isInteger(numQty) || numQty < 1) return "Quantity must be a positive whole number.";
    // The server allows each product once per entry, because each gets one rate on the bill.
    const name = currentItem().fullName.toLowerCase();
    if (queuedItems.some((item) => (isNew ? item.fullName.toLowerCase() === name : item.productId === selectedProductId))) {
      return "This product is already added. Remove it and add it again with the full quantity.";
    }
    if (!isTracked) return "";
    if (numQty > MAX_TRACKED_QTY) return `Add at most ${MAX_TRACKED_QTY} phones in one entry.`;

    const seen = new Set<string>(queuedItems.flatMap((item) => item.rows.flatMap((row) => [row.imei1, row.imei2])));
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

  const currentItem = (): QueuedQuickItem => ({
    productId: selectedProductId,
    isNew,
    tracked: isTracked,
    category: category.trim() || "Mobile",
    subcategory: subcategory.trim(),
    brand: brand.trim() || "Generic",
    model: model.trim(),
    variant: variant.trim(),
    fullName: existingProduct?.name || [brand.trim(), model.trim(), variant.trim()].filter(Boolean).join(" "),
    rows: rows.map((row) => ({ imei1: row.imei1.trim(), imei2: row.imei2.trim() })),
    qty: numQty,
    rate: Number(purchaseRate) || 0,
  });

  const handleAddToQueue = () => {
    const problem = validate();
    setError(problem);
    if (problem) return;
    setQueuedItems((current) => [...current, currentItem()]);
    resetCurrent();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    const problem = currentRequired ? validate() : "";
    setError(problem);
    if (problem) return;

    setIsSaving(true);
    const items = currentRequired ? [...queuedItems, currentItem()] : [...queuedItems];
    let createdAny = false;
    try {
      const attachments = billFile ? [await readBillFile(billFile)] : [];

      for (const [index, item] of items.entries()) {
        if (!item.isNew) continue;
        // Wait for the product to be saved: the stock entry refers to it.
        const created = await productsApi.addProduct({
          name: item.fullName,
          brand: item.brand,
          category: item.category,
          model: item.model,
          ...(item.variant ? { variant: item.variant } : {}),
          tracked: item.tracked,
          mrp: item.rate,
          purchasePrice: item.rate,
          sellingPrice: item.rate,
          gst: 18,
          warrantyMonths: 12,
          reorderLevel: 2,
          qty: 0,
        });
        createdAny = true;
        items[index] = { ...item, productId: created.id, fullName: created.name, isNew: false };
      }

      const allRows = items.flatMap((item) => item.rows);
      const subcategories = [...new Set(items.map((item) => item.subcategory).filter(Boolean))].join(", ");
      await recordPurchase({
        entryType: "QUICK_STOCK",
        dealerId,
        supplierId: dealerId,
        date: entryDate,
        purchaseType: "NON_GST",
        rateMode: "INCLUSIVE",
        items: items.map((item) => ({
          productId: item.productId,
          name: item.fullName,
          qty: item.qty,
          price: item.rate,
          gstRate: 0,
          imeis: item.rows.map((row) => row.imei1),
        })),
        imeis: Object.fromEntries(
          items.filter((item) => item.tracked).map((item) => [item.productId, item.rows.map((row) => row.imei1)])
        ),
        secondaryImeis: Object.fromEntries(allRows.filter((row) => row.imei2).map((row) => [row.imei1, row.imei2])),
        paid: 0,
        mode: "Credit",
        otherReferences: [notes.trim(), subcategories ? `Subcategory: ${subcategories}` : ""].filter(Boolean).join(" | "),
        attachments,
      } as any);

      onSuccess?.();
      onClose();
    } catch (err) {
      setError(purchaseErrorMessage(err, "Failed to save quick stock entry"));
      if (createdAny) {
        // Those products exist now, so a retry must reuse them instead of adding them again.
        setQueuedItems(items);
        resetCurrent();
        await refreshFromBackend();
      }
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

        <div className="relative">
          <Field label="Search Existing Product or Create New">
            <Input
              value={productSearch}
              onFocus={() => setShowDropdown(true)}
              onBlur={() => setShowDropdown(false)}
              onChange={(e) => handleSearchChange(e.target.value)}
              placeholder="Type product name, brand, or model to search..."
            />
          </Field>
          {showDropdown && (
            // Keep focus in the search box while an option is being clicked.
            <div
              onMouseDown={(e) => e.preventDefault()}
              className="absolute z-50 mt-1 max-h-52 w-full overflow-y-auto rounded-xl border border-border bg-background shadow-lg"
            >
              <button
                type="button"
                onClick={() => handleProductSelect("__new__")}
                className="w-full border-b border-border px-3 py-2 text-left text-xs font-bold text-primary hover:bg-muted/50"
              >
                + New Product / Model
              </button>
              {filteredProducts.length === 0 ? (
                <div className="px-3 py-2 text-xs text-muted-foreground">No matching products found.</div>
              ) : (
                filteredProducts.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handleProductSelect(p.id)}
                    className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-muted/50"
                  >
                    <span className="font-medium text-foreground">{p.name}</span>
                    <span className="text-[10px] text-muted-foreground">{p.brand}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Category *">
            <Input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Mobile / Accessory" required={currentRequired} />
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
            <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder="e.g. Galaxy A55" required={currentRequired} />
          </Field>
          <Field label="RAM / Storage / Variant">
            <Input value={variant} onChange={(e) => setVariant(e.target.value)} placeholder="e.g. 8GB / 128GB" />
          </Field>
          <Field label="Quantity *">
            <Input type="number" min="1" value={qty} onChange={(e) => setQty(e.target.value)} required={currentRequired} />
          </Field>
        </div>

        {rows.map((row, index) => (
          <div key={index} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={`Phone ${index + 1} – IMEI 1 *`}>
              <div className="flex gap-1.5">
                <Input value={row.imei1} onChange={(e) => setImei(index, { imei1: e.target.value })} placeholder="15-digit IMEI 1" required={currentRequired} />
                <Button type="button" variant="outline" size="sm" className="px-2.5" title="Scan Barcode / IMEI 1" onClick={() => setScannerTarget({ index, field: "imei1" })}>
                  <Scan className="size-4" />
                </Button>
              </div>
            </Field>
            <Field label={`Phone ${index + 1} – IMEI 2 (Optional)`}>
              <div className="flex gap-1.5">
                <Input value={row.imei2} onChange={(e) => setImei(index, { imei2: e.target.value })} placeholder="15-digit IMEI 2" />
                <Button type="button" variant="outline" size="sm" className="px-2.5" title="Scan Barcode / IMEI 2" onClick={() => setScannerTarget({ index, field: "imei2" })}>
                  <Scan className="size-4" />
                </Button>
              </div>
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

        <div className="flex justify-end">
          <Button type="button" variant="outline" onClick={handleAddToQueue} disabled={isSaving}>
            + Add Another Product
          </Button>
        </div>

        {queuedItems.length > 0 && (
          <div className="space-y-1.5 rounded-xl border border-border bg-muted/20 p-3">
            <div className="text-xs font-bold text-foreground">Added Products ({queuedItems.length})</div>
            <div className="max-h-32 space-y-1 overflow-y-auto">
              {queuedItems.map((item, idx) => (
                <div key={idx} className="flex items-center justify-between rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs">
                  <div>
                    <span className="font-semibold">{item.fullName}</span>
                    {item.rows.length > 0 && (
                      <span className="ml-2 font-mono text-[11px] text-primary">IMEI: {item.rows.map((row) => row.imei1).join(", ")}</span>
                    )}
                    <span className="ml-2 text-muted-foreground">×{item.qty}</span>
                  </div>
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() => setQueuedItems((current) => current.filter((_, i) => i !== idx))}
                    className="text-[11px] font-semibold text-destructive hover:underline"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 border-t border-border pt-3">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={isSaving}>
            {isSaving
              ? "Saving Stock..."
              : queuedItems.length > 0
                ? `Save All Stock (${queuedItems.length + (hasCurrent ? 1 : 0)})`
                : "Save Stock (Bill Pending)"}
          </Button>
        </div>
      </form>
      <BarcodeScannerModal
        open={Boolean(scannerTarget)}
        onClose={() => setScannerTarget(null)}
        onDetected={(code) => {
          if (scannerTarget) setImei(scannerTarget.index, { [scannerTarget.field]: code });
          setScannerTarget(null);
        }}
      />
    </Modal>
  );
}
