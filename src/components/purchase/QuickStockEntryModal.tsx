import { useMemo, useState } from "react";
import { Button, Field, Input, Modal, Select } from "@/components/ui";
import { todayISO } from "@/lib/format";
import { useStore } from "@/lib/store";
import { productsApi } from "@/services/api/productsApi";
import { BarcodeScannerModal } from "@/components/BarcodeScannerModal";
import { Scan } from "lucide-react";

interface QuickStockEntryModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

interface QueuedQuickItem {
  productId: string;
  isNew: boolean;
  category: string;
  subcategory: string;
  brand: string;
  model: string;
  variant: string;
  fullName: string;
  imei1: string;
  imei2: string;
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
  const [imei1, setImei1] = useState("");
  const [imei2, setImei2] = useState("");
  const [qty, setQty] = useState("1");
  const [entryDate, setEntryDate] = useState(todayISO());
  const [dealerId, setDealerId] = useState("");
  const [purchaseRate, setPurchaseRate] = useState("");
  const [billFileName, setBillFileName] = useState("");
  const [notes, setNotes] = useState("");
  const [queuedItems, setQueuedItems] = useState<QueuedQuickItem[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState("");
  const [scannerTarget, setScannerTarget] = useState<"imei1" | "imei2" | null>(null);

  const isMobile = category.toLowerCase().includes("mobile") || category.toLowerCase().includes("phone");

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    if (!q) return db.products.slice(0, 30);
    return db.products
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          (p.brand || "").toLowerCase().includes(q) ||
          (p.model || "").toLowerCase().includes(q)
      )
      .slice(0, 30);
  }, [db.products, productSearch]);

  const handleProductSelect = (prodId: string) => {
    setSelectedProductId(prodId);
    setShowDropdown(false);
    if (prodId === "__new__") {
      setProductSearch("");
      setBrand("");
      setModel("");
      setVariant("");
      return;
    }
    const p = db.products.find((x) => x.id === prodId);
    if (p) {
      setProductSearch(`${p.name} (${p.brand})`);
      setCategory(p.category || "Mobile");
      setBrand(p.brand || "");
      setModel(p.name || "");
      setVariant(p.variant || p.ramRom || "");
      if (p.buyPrice && !purchaseRate) setPurchaseRate(String(p.buyPrice));
    }
  };

  const buildCurrentItem = (): QueuedQuickItem | null => {
    const numQty = Math.max(1, Number(qty) || 1);
    if (isMobile && !imei1.trim()) {
      setError("IMEI 1 is required for mobile phones.");
      return null;
    }
    if (imei1.trim()) {
      const duplicateInDb = db.units.find((u) => u.imei1 === imei1.trim() || u.imei2 === imei1.trim());
      const duplicateInQueue = queuedItems.find((q) => q.imei1 === imei1.trim() || q.imei2 === imei1.trim());
      if (duplicateInDb || duplicateInQueue) {
        setError(`IMEI ${imei1.trim()} already exists.`);
        return null;
      }
    }
    if (selectedProductId === "__new__" && !model.trim()) {
      setError("Product Model is required.");
      return null;
    }
    const existing = selectedProductId !== "__new__" ? db.products.find((p) => p.id === selectedProductId) : null;
    const fullName = existing
      ? existing.name
      : [brand.trim(), model.trim(), variant.trim()].filter(Boolean).join(" ");

    return {
      productId: selectedProductId,
      isNew: selectedProductId === "__new__",
      category: category.trim() || "Mobile",
      subcategory: subcategory.trim(),
      brand: brand.trim() || "Generic",
      model: model.trim(),
      variant: variant.trim(),
      fullName,
      imei1: imei1.trim(),
      imei2: imei2.trim(),
      qty: numQty,
      rate: Number(purchaseRate) || 0,
    };
  };

  const handleAddToQueue = () => {
    setError("");
    const item = buildCurrentItem();
    if (!item) return;
    setQueuedItems((prev) => [...prev, item]);
    // Reset item-specific fields for next product
    setSelectedProductId("__new__");
    setProductSearch("");
    setBrand("");
    setModel("");
    setVariant("");
    setImei1("");
    setImei2("");
    setQty("1");
    setPurchaseRate("");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    let itemsToSave = [...queuedItems];
    // If user didn't click "+ Add Product", include current form if valid
    if (itemsToSave.length === 0 || model.trim() || imei1.trim()) {
      const current = buildCurrentItem();
      if (!current) {
        if (itemsToSave.length === 0) return;
      } else {
        itemsToSave.push(current);
      }
    }

    if (itemsToSave.length === 0) {
      setError("Please add at least one product.");
      return;
    }

    setIsSaving(true);
    try {
      const purchaseItems: any[] = [];
      const imeisMap: Record<string, string[]> = {};

      for (const item of itemsToSave) {
        let productId = item.productId;
        let productName = item.fullName;
        if (item.isNew) {
          const created = await productsApi.addProduct({
            id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name: item.fullName,
            brand: item.brand,
            category: item.category,
            model: item.model,
            variant: item.variant || undefined,
            buyPrice: item.rate,
            sellPrice: item.rate,
            gstRate: 18,
            qty: 0,
            tracked: item.category.toLowerCase().includes("mobile") || Boolean(item.imei1),
            isImeiTracked: item.category.toLowerCase().includes("mobile") || Boolean(item.imei1),
          } as any);
          productId = created.id;
          productName = created.name;
        }

        const imeisList = item.imei1 ? [item.imei1] : [];
        if (imeisList.length > 0) {
          imeisMap[productId] = [...(imeisMap[productId] || []), ...imeisList];
        }

        purchaseItems.push({
          productId,
          name: productName,
          qty: item.qty,
          price: item.rate,
          gstRate: 0,
          imeis: imeisList,
        });
      }

      const invoiceNo = `NO-BILL-${Date.now().toString().slice(-4)}`;
      await recordPurchase({
        dealerId: dealerId || "",
        supplierId: dealerId || "",
        invoiceNo,
        date: entryDate,
        purchaseType: "NON_GST",
        rateMode: "INCLUSIVE",
        items: purchaseItems,
        imeis: imeisMap,
        paid: 0,
        mode: "Credit",
        otherReferences: [
          notes.trim(),
          billFileName ? `Bill File: ${billFileName}` : "",
          itemsToSave
            .filter((i) => i.imei2)
            .map((i) => `IMEI2: ${i.imei2}`)
            .join(", "),
        ]
          .filter(Boolean)
          .join(" | "),
      } as any);

      await refreshFromBackend();
      setQueuedItems([]);
      onSuccess?.();
      onClose();
    } catch (err: any) {
      setError(err?.message || "Failed to save quick stock entry");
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

        {/* Searchable Product Selector */}
        <div className="relative">
          <Field label="Search Existing Product or Create New">
            <Input
              value={productSearch}
              onFocus={() => setShowDropdown(true)}
              onChange={(e) => {
                setProductSearch(e.target.value);
                setShowDropdown(true);
                if (!e.target.value.trim()) {
                  setSelectedProductId("__new__");
                }
              }}
              placeholder="Type product name, brand, or model to search..."
            />
          </Field>
          {showDropdown && (
            <div className="absolute z-50 mt-1 max-h-52 w-full overflow-y-auto rounded-xl border border-border bg-background shadow-lg">
              <button
                type="button"
                onClick={() => handleProductSelect("__new__")}
                className="w-full px-3 py-2 text-left text-xs font-bold text-primary hover:bg-muted/50 border-b border-border"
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
                    className="w-full px-3 py-2 text-left text-xs hover:bg-muted/50 flex items-center justify-between"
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
            <Input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Mobile / Accessory" required={queuedItems.length === 0} />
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
            <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder="e.g. Galaxy A55" required={queuedItems.length === 0} />
          </Field>
          <Field label="RAM / Storage / Variant">
            <Input value={variant} onChange={(e) => setVariant(e.target.value)} placeholder="e.g. 8GB / 128GB" />
          </Field>
          <Field label="Quantity *">
            <Input type="number" min="1" value={qty} onChange={(e) => setQty(e.target.value)} required={queuedItems.length === 0} />
          </Field>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label={isMobile ? "IMEI 1 (Required for Mobile) *" : "IMEI 1 (Optional)"}>
            <div className="flex gap-1.5">
              <Input value={imei1} onChange={(e) => setImei1(e.target.value)} placeholder="15-digit IMEI 1" required={isMobile && queuedItems.length === 0} />
              <Button type="button" variant="outline" size="sm" onClick={() => setScannerTarget("imei1")} title="Scan Barcode / IMEI 1" className="px-2.5">
                <Scan className="size-4" />
              </Button>
            </div>
          </Field>
          <Field label="IMEI 2 (Optional)">
            <div className="flex gap-1.5">
              <Input value={imei2} onChange={(e) => setImei2(e.target.value)} placeholder="15-digit IMEI 2" />
              <Button type="button" variant="outline" size="sm" onClick={() => setScannerTarget("imei2")} title="Scan Barcode / IMEI 2" className="px-2.5">
                <Scan className="size-4" />
              </Button>
            </div>
          </Field>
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
          <Field label="Purchase Bill Upload (Optional)">
            <Input
              type="file"
              accept=".pdf,image/*"
              onChange={(e) => setBillFileName(e.target.files?.[0]?.name || "")}
            />
          </Field>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex-1">
            <Field label="Notes (Optional)">
              <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Any remarks..." />
            </Field>
          </div>
          <div className="pt-5">
            <Button type="button" variant="outline" onClick={handleAddToQueue}>
              + Add Another Product
            </Button>
          </div>
        </div>

        {queuedItems.length > 0 && (
          <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1.5">
            <div className="text-xs font-bold text-foreground">
              Added Products ({queuedItems.length})
            </div>
            <div className="max-h-32 overflow-y-auto space-y-1">
              {queuedItems.map((item, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between text-xs bg-background px-2.5 py-1.5 rounded-lg border border-border"
                >
                  <div>
                    <span className="font-semibold">{item.fullName}</span>
                    {item.imei1 && <span className="ml-2 font-mono text-[11px] text-primary">IMEI: {item.imei1}</span>}
                    <span className="ml-2 text-muted-foreground">×{item.qty}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setQueuedItems((prev) => prev.filter((_, i) => i !== idx))}
                    className="text-destructive text-[11px] font-semibold hover:underline"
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
              ? `Save All Stock (${queuedItems.length + (model.trim() || imei1.trim() ? 1 : 0)})`
              : "Save Stock (Bill Pending)"}
          </Button>
        </div>
      </form>
      <BarcodeScannerModal
        open={Boolean(scannerTarget)}
        onClose={() => setScannerTarget(null)}
        onDetected={(code) => {
          if (scannerTarget === "imei1") setImei1(code);
          if (scannerTarget === "imei2") setImei2(code);
          setScannerTarget(null);
        }}
      />
    </Modal>
  );
}
