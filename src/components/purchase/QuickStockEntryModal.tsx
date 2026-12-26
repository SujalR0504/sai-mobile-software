import { useState } from "react";
import { Button, Field, Input, Modal, Select } from "@/components/ui";
import { todayISO } from "@/lib/format";
import { useStore } from "@/lib/store";
import { productsApi } from "@/services/api/productsApi";

interface QuickStockEntryModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

export function QuickStockEntryModal({ open, onClose, onSuccess }: QuickStockEntryModalProps) {
  const { db, addProduct, recordPurchase, refreshFromBackend } = useStore();
  const [selectedProductId, setSelectedProductId] = useState<string>("__new__");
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
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState("");

  const isMobile = category.toLowerCase().includes("mobile") || category.toLowerCase().includes("phone");

  const handleProductSelect = (prodId: string) => {
    setSelectedProductId(prodId);
    if (prodId !== "__new__") {
      const p = db.products.find((x) => x.id === prodId);
      if (p) {
        setCategory(p.category || "Mobile");
        setBrand(p.brand || "");
        setModel(p.name || "");
        setVariant(p.variant || p.ramRom || "");
        if (p.buyPrice && !purchaseRate) setPurchaseRate(String(p.buyPrice));
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const numQty = Math.max(1, Number(qty) || 1);

    if (isMobile && !imei1.trim()) {
      setError("IMEI 1 is required for mobile phones.");
      return;
    }

    if (imei1.trim()) {
      const duplicate = db.units.find((u) => u.imei1 === imei1.trim() || u.imei2 === imei1.trim());
      if (duplicate) {
        setError(`IMEI ${imei1.trim()} already exists in inventory.`);
        return;
      }
    }

    setIsSaving(true);
    try {
      let productId = selectedProductId;
      let productName = model.trim();
      if (productId === "__new__") {
        if (!productName) {
          setError("Product Model is required.");
          setIsSaving(false);
          return;
        }
        const fullName = [brand.trim(), productName, variant.trim()].filter(Boolean).join(" ");
        const created = await productsApi.addProduct({
          id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: fullName,
          brand: brand.trim() || "Generic",
          category: category.trim() || "Mobile",
          model: productName,
          variant: variant.trim() || undefined,
          buyPrice: Number(purchaseRate) || 0,
          sellPrice: Number(purchaseRate) || 0,
          gstRate: 18,
          qty: 0,
          isImeiTracked: isMobile || Boolean(imei1.trim()),
        } as any);
        productId = created.id;
        productName = created.name;
      } else {
        const existing = db.products.find((p) => p.id === productId);
        productName = existing?.name || productName;
      }

      const rate = Number(purchaseRate) || 0;
      const imeisList: string[] = [];
      if (imei1.trim()) imeisList.push(imei1.trim());

      const invoiceNo = `NO-BILL-${Date.now().toString().slice(-4)}`;
      await recordPurchase({
        dealerId: dealerId || "",
        supplierId: dealerId || "",
        invoiceNo,
        date: entryDate,
        purchaseType: "NON_GST",
        rateMode: "INCLUSIVE",
        items: [
          {
            productId,
            name: productName,
            qty: numQty,
            price: rate,
            gstRate: 0,
            imeis: imeisList,
          },
        ],
        imeis: imeisList.length > 0 ? { [productId]: imeisList } : {},
        paid: 0,
        mode: "Credit",
        otherReferences: [
          notes.trim(),
          billFileName ? `Bill File: ${billFileName}` : "",
          imei2.trim() ? `IMEI2: ${imei2.trim()}` : "",
          subcategory.trim() ? `Subcategory: ${subcategory.trim()}` : "",
        ]
          .filter(Boolean)
          .join(" | "),
      } as any);

      await refreshFromBackend();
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

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label={isMobile ? "IMEI 1 (Required for Mobile) *" : "IMEI 1 (Optional)"}>
            <Input value={imei1} onChange={(e) => setImei1(e.target.value)} placeholder="15-digit IMEI 1" required={isMobile} />
          </Field>
          <Field label="IMEI 2 (Optional)">
            <Input value={imei2} onChange={(e) => setImei2(e.target.value)} placeholder="15-digit IMEI 2" />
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
