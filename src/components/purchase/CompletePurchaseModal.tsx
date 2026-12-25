import { useRef, useState } from "react";
import { Button, Field, Input, Modal, Select } from "@/components/ui";
import { inr2, todayISO } from "@/lib/format";
import { BILL_ACCEPT, purchaseErrorMessage, readBillFile } from "@/lib/purchaseBill";
import { useStore } from "@/lib/store";
import type { Purchase } from "@/lib/types";
import { purchasesApi } from "@/services/api";

interface CompletePurchaseModalProps {
  purchase: Purchase;
  onClose: () => void;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function CompletePurchaseModal({ purchase, onClose }: CompletePurchaseModalProps) {
  const { db, refreshFromBackend } = useStore();
  const [dealerId, setDealerId] = useState(purchase.supplierId === "sup_none" ? "" : purchase.supplierId);
  const [invoiceNo, setInvoiceNo] = useState("");
  const [date, setDate] = useState(todayISO());
  const [purchaseType, setPurchaseType] = useState<"GST" | "NON_GST">("GST");
  const [rateMode, setRateMode] = useState<"EXCLUSIVE" | "INCLUSIVE">("EXCLUSIVE");
  const [lines, setLines] = useState(() =>
    purchase.items.map((item) => ({
      productId: item.productId,
      name: item.name,
      qty: item.qty,
      rate: item.price > 0 ? String(item.price) : "",
      gstRate: String(db.products.find((p) => p.id === item.productId)?.gst ?? 18),
      discountAmount: "",
    }))
  );
  const [otherCharges, setOtherCharges] = useState("");
  const [roundOff, setRoundOff] = useState("");
  const [notes, setNotes] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const submitting = useRef(false);

  const setLine = (index: number, patch: Partial<(typeof lines)[number]>) =>
    setLines((current) => current.map((line, i) => (i === index ? { ...line, ...patch } : line)));

  // Mirrors the server calculation, which rejects the bill if the totals differ.
  const lineTotal = (line: (typeof lines)[number]) => {
    const net = round2(round2(round2(Number(line.rate) || 0) * line.qty) - round2(Number(line.discountAmount) || 0));
    if (purchaseType === "NON_GST" || rateMode === "INCLUSIVE") return net;
    return round2(net + round2((net * (Number(line.gstRate) || 0)) / 100));
  };
  const total = round2(
    lines.reduce((sum, line) => sum + lineTotal(line), 0) +
      round2(Number(otherCharges) || 0) +
      round2(Number(roundOff) || 0)
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setIsSaving(true);
    setError("");
    try {
      await purchasesApi.completePurchase(purchase.id, {
        supplierId: dealerId,
        invoiceNo: invoiceNo.trim(),
        date,
        purchaseType,
        rateMode,
        items: lines.map((line) => ({
          productId: line.productId,
          qty: line.qty,
          rate: Number(line.rate),
          gstRate: purchaseType === "GST" ? Number(line.gstRate) : 0,
          discountAmount: Number(line.discountAmount) || 0,
        })),
        otherCharges: Number(otherCharges) || 0,
        roundOff: Number(roundOff) || 0,
        total,
        notes: notes.trim(),
        attachments: file ? [await readBillFile(file)] : [],
      });
      await refreshFromBackend();
      onClose();
    } catch (err) {
      setError(purchaseErrorMessage(err, "Failed to complete the purchase"));
      submitting.current = false;
      setIsSaving(false);
    }
  };

  return (
    <Modal open onClose={isSaving ? () => {} : onClose} title={`Complete Purchase Details — ${purchase.invoiceNo}`} wide>
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs font-semibold text-destructive">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Dealer *">
            <Select value={dealerId} onChange={(e) => setDealerId(e.target.value)} required>
              <option value="">-- Choose Dealer --</option>
              {db.suppliers
                .filter((s) => s.id !== "sup_none")
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Bill / Invoice Number *">
            <Input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} placeholder="e.g. INV-2026-101" required />
          </Field>
          <Field label="Bill Date *">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </Field>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Bill Type">
            <Select value={purchaseType} onChange={(e) => setPurchaseType(e.target.value as "GST" | "NON_GST")}>
              <option value="GST">GST</option>
              <option value="NON_GST">Non-GST</option>
            </Select>
          </Field>
          {purchaseType === "GST" && (
            <Field label="Rates Are">
              <Select value={rateMode} onChange={(e) => setRateMode(e.target.value as "EXCLUSIVE" | "INCLUSIVE")}>
                <option value="EXCLUSIVE">Excluding GST</option>
                <option value="INCLUSIVE">Including GST</option>
              </Select>
            </Field>
          )}
        </div>

        {lines.map((line, index) => (
          <div key={line.productId} className="rounded-xl border border-border/60 bg-muted/20 p-3 space-y-2">
            <div className="flex justify-between gap-2 text-xs font-semibold">
              <span>{line.name} (×{line.qty})</span>
              <span className="font-mono">{inr2(lineTotal(line))}</span>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Field label="Rate per unit ₹ *">
                <Input type="number" min="0.01" step="0.01" value={line.rate} onChange={(e) => setLine(index, { rate: e.target.value })} required />
              </Field>
              {purchaseType === "GST" && (
                <Field label="GST %">
                  <Input type="number" min="0" max="100" step="0.01" value={line.gstRate} onChange={(e) => setLine(index, { gstRate: e.target.value })} required />
                </Field>
              )}
              <Field label="Discount ₹ (whole line)">
                <Input type="number" min="0" step="0.01" value={line.discountAmount} onChange={(e) => setLine(index, { discountAmount: e.target.value })} placeholder="0" />
              </Field>
            </div>
          </div>
        ))}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="Other Charges ₹">
            <Input type="number" min="0" step="0.01" value={otherCharges} onChange={(e) => setOtherCharges(e.target.value)} placeholder="0" />
          </Field>
          <Field label="Round Off ₹">
            <Input type="number" min="-10" max="10" step="0.01" value={roundOff} onChange={(e) => setRoundOff(e.target.value)} placeholder="0" />
          </Field>
          <Field label="Purchase Bill (PDF/JPEG/PNG/WebP, max 1 MB)">
            <Input type="file" accept={BILL_ACCEPT} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </Field>
        </div>

        <Field label="Notes">
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Any remarks..." />
        </Field>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <span className="text-sm font-bold">Bill Total: {inr2(total)}</span>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" onClick={onClose} disabled={isSaving}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={isSaving}>
              {isSaving ? "Saving..." : "Complete Purchase"}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
