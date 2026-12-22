import React, { useState } from "react";
import { Modal, Button, Input } from "@/components/ui";
import { inr } from "@/lib/format";
import type { Purchase } from "@/lib/types";
import { adminDeletionApi } from "@/services/api/adminDeletionApi";

interface PurchaseDeleteModalProps {
  open: boolean;
  onClose: () => void;
  purchase: Purchase | null;
  supplierName?: string;
  onSuccess?: () => void;
}

export function PurchaseDeleteModal({ open, onClose, purchase, supplierName, onSuccess }: PurchaseDeleteModalProps) {
  const [reason, setReason] = useState("");
  const [otp, setOtp] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  if (!open || !purchase) return null;

  const close = () => {
    if (loading) return;
    setReason("");
    setOtp("");
    setOtpSent(false);
    setError("");
    onClose();
  };

  const submit = async () => {
    const clean = reason.trim();
    if (clean.length < 5 || clean.length > 500) return setError("Reason must be 5–500 characters.");
    if (otpSent && !/^\d{6}$/.test(otp)) return setError("Enter the 6-digit OTP.");
    setLoading(true); setError("");
    try {
      if (!otpSent) {
        await adminDeletionApi.requestOtp("DELETE_PURCHASE", purchase.id, clean);
        setOtpSent(true);
      } else {
        await adminDeletionApi.confirm("DELETE_PURCHASE", purchase.id, clean, otp);
        setReason(""); setOtp(""); setOtpSent(false); onClose(); onSuccess?.();
      }
    } catch (e: any) { setError(e?.message || "Purchase deletion failed."); }
    finally { setLoading(false); }
  };

  return <Modal open={open} onClose={close} title="Delete Purchase Bill?">
    <div className="space-y-4 text-xs">
      <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-1">
        <div className="flex justify-between"><span>Invoice</span><b>{purchase.invoiceNo}</b></div>
        <div className="flex justify-between"><span>Supplier</span><b>{supplierName || "Supplier"}</b></div>
        <div className="flex justify-between"><span>Amount</span><b>{inr(purchase.total)}</b></div>
      </div>
      <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-destructive">
        Deletion is allowed only when the bill is unpaid, has no returns/debit notes/ledger or payment history, and every serialized unit is still available. Other bills are blocked to protect stock and accounting.
      </div>
      <label className="block space-y-1"><span className="font-semibold">Reason for deletion *</span>
        <Input value={reason} onChange={e => { setReason(e.target.value); setError(""); }} maxLength={500} disabled={loading || otpSent} placeholder="Why is this bill being deleted?" />
      </label>
      {otpSent && <label className="block space-y-1"><span className="font-semibold">6-digit OTP sent to administrator email</span>
        <Input value={otp} onChange={e => { setOtp(e.target.value.replace(/\D/g, "").slice(0, 6)); setError(""); }} inputMode="numeric" maxLength={6} placeholder="000000" disabled={loading} />
      </label>}
      {error && <p className="text-destructive font-semibold">{error}</p>}
      <div className="flex justify-end gap-2"><Button variant="ghost" onClick={close} disabled={loading}>Cancel</Button>
        <Button variant="destructive" onClick={submit} disabled={loading || reason.trim().length < 5 || (otpSent && otp.length !== 6)}>{loading ? "Please wait…" : otpSent ? "Verify OTP & Delete" : "Request OTP"}</Button></div>
    </div>
  </Modal>;
}
