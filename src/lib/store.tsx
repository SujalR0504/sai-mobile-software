import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { emptyDB } from "./seed";
import { todayISO, uid } from "./format";
import type {
  Customer,
  DB,
  Expense,
  LineItem,
  PaymentEntry,
  Product,
  Purchase,
  Repair,
  RepairStatus,
  ReturnDoc,
  Sale,
  Settings,
  Supplier,
  Unit,
  InterestType,
  PaymentSplit,
  CreditNote,
  DebitNote,
} from "./types";
import {
  auditApi,
  customersApi,
  dealersApi,
  imeiApi,
  productsApi,
  purchasesApi,
  repairsApi,
  returnsApi,
  salesApi,
  settingsApi,
  ordersApi,
  creditNotesApi,
  debitNotesApi,
} from "../services/api";
import type {
  CustomerOrder,
  CreateOrderInput,
  ReceiveOrderPaymentInput,
  ConvertOrderToSaleInput,
  CancelOrderInput,
  OrderStatus,
} from "./types";

const STORAGE_KEY = "retail-erp-mobile-v2";

interface StoreValue {
  db: DB;
  ready: boolean;
  refreshFromBackend: () => Promise<void>;
  // creators
  addCustomer: (c: Omit<Customer, "id" | "createdAt">) => Customer;
  updateCustomer: (id: string, patch: Partial<Customer>) => void;
  deleteCustomer: (id: string, force?: boolean) => Promise<{ success: boolean; id: string; name: string }>;
  addSupplier: (s: Omit<Supplier, "id">) => Supplier;
  addProduct: (p: Omit<Product, "id">) => Product;
  updateProduct: (id: string, patch: Partial<Product>) => void;
  deleteProduct: (id: string) => Promise<void>;
  addUnits: (productId: string, rows: Array<Omit<Unit, "id" | "productId" | "status">>) => void;
  setUnitStatus: (unitId: string, status: Unit["status"]) => void;
  recordSale: (input: {
    customerId: string;
    invoiceType?: "GST" | "NON_GST";
    gstMode?: "EXCLUSIVE" | "INCLUSIVE";
    selectedTemplateId?: "template_modern" | "template_classic" | "template_compact" | string;
    items: LineItem[];
    discount: number;
    payments: PaymentSplit[];
    quotation?: boolean;
    note?: string;
    customerNote?: string;
    isEmi?: boolean;
    emiCompanyId?: string;
    emiDownPayment?: number;
    emiFinancedAmount?: number;
    financeReferenceNumber?: string;
    expectedPaymentDate?: string;
    interestRate?: number;
    interestType?: InterestType;
    tenureMonths?: number;
    firstEmiDate?: string;
  }) => Sale;
  cancelSale: (id: string, reason: string, user?: string, employeeId?: string, role?: string) => Promise<{ success: boolean; message: string }>;
  recordCustomerPayment: (input: {
    customerId: string;
    amount: number;
    paymentMethod: string;
    paymentAccountId?: string;
    referenceNo?: string;
    notes?: string;
    createdBy?: string;
  }) => Promise<any>;
  recordDealerPayment: (input: {
    dealerId: string;
    amount: number;
    paymentMethod: string;
    paymentAccountId?: string;
    referenceNo?: string;
    notes?: string;
    createdBy?: string;
  }) => Promise<any>;
  recordPurchase: (input: {
    entryType?: "STANDARD" | "QUICK_STOCK";
    secondaryImeis?: Record<string, string>;
    purchaseType?: "GST" | "NON_GST";
    supplierId?: string;
    dealerId?: string;
    invoiceNo?: string;
    date?: string;
    items: LineItem[];
    imeis?: Record<string, string[]>;
    imeiDetails?: Record<string, Array<{ imei: string; purchaseRate: number }>>;
    discount?: number;
    paid?: number;
    mode?: Purchase["mode"];
    originalInvoiceNo?: string;
    originalInvoiceDate?: string;
    referenceNo?: string;
    poNumber?: string;
    ewayBillNo?: string;
    deliveryNoteNo?: string;
    deliveryNoteDate?: string;
    dispatchDocNo?: string;
    dispatchDocDate?: string;
    dispatchedThrough?: string;
    destination?: string;
    termsOfDelivery?: string;
    paymentTerms?: string;
    dueDate?: string;
    placeOfSupply?: string;
    stateCode?: string;
    receivedBy?: string;
    debitNoteRef?: string;
    creditNoteRef?: string;
    otherReferences?: string;
    otherCharges?: number;
    tdsApplicable?: boolean;
    tdsSection?: string;
    tdsRate?: number;
    tdsAmount?: number;
    roundOff?: number;
    paymentAccountId?: string;
    purchaseMode?: string;
    allowDuplicate?: boolean;
    attachments?: Array<{ fileName: string; fileType: string; fileSize?: number; fileData: string }>;
  }) => Promise<Purchase>;
  updatePurchase: (id: string, input: any) => Promise<Purchase>;
  recordSaleReturn: (input: {
    saleId: string;
    items: LineItem[];
    reason: string;
    mode: ReturnDoc["mode"];
    destination?: "INVENTORY" | "DEALER";
    dealerId?: string;
  }) => Promise<void>;
  recordPurchaseReturn: (input: {
    purchaseId: string;
    items: LineItem[];
    reason: string;
  }) => Promise<void>;
  addRepair: (r: Omit<Repair, "id" | "jobId" | "createdAt" | "status">) => Repair;
  setRepairStatus: (id: string, status: RepairStatus) => void;
  addExpense: (e: Omit<Expense, "id">) => void;
  addPayment: (p: Omit<PaymentEntry, "id">) => void;
  updateSettings: (patch: Partial<Settings>) => void;
  resetDemo: () => void;
  wipeAllData: () => void;
  createOrder: (input: CreateOrderInput) => Promise<CustomerOrder>;
  receiveOrderPayment: (orderId: string, input: ReceiveOrderPaymentInput) => Promise<CustomerOrder>;
  convertOrderToSale: (orderId: string, input: ConvertOrderToSaleInput) => Promise<{ sale: Sale; order: CustomerOrder }>;
  cancelOrder: (orderId: string, input: CancelOrderInput) => Promise<CustomerOrder>;
  updateOrderStatus: (orderId: string, status: OrderStatus, remarks?: string) => Promise<CustomerOrder>;
  createCreditNote: (data: any) => Promise<CreditNote>;
  applyCreditNote: (id: string, data: { allocations: Array<{ saleId: string; amount: number }> }) => Promise<CreditNote>;
  refundCreditNote: (id: string, data: { amount: number; paymentMethod: string; paymentAccountId?: string; referenceNo?: string; notes?: string }) => Promise<CreditNote>;
  cancelCreditNote: (id: string, reason: string) => Promise<CreditNote>;
  createDebitNote: (data: any) => Promise<DebitNote>;
  applyDebitNote: (id: string, data: { allocations: Array<{ purchaseId: string; amount: number }> }) => Promise<DebitNote>;
  refundDebitNote: (id: string, data: { amount: number; paymentMethod: string; paymentAccountId?: string; referenceNo?: string; notes?: string }) => Promise<DebitNote>;
  cancelDebitNote: (id: string, reason: string) => Promise<DebitNote>;
}

const StoreContext = createContext<StoreValue | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [db, setDb] = useState<DB>(() => emptyDB());
  const [ready, setReady] = useState(false);

  // Backend is authoritative. Never restore stale demo data from localStorage.
  const refreshFromBackend = useCallback(async () => {
    try {
      const data = await settingsApi.getDB();
      if (data) {
        setDb(data);
        return;
      }
      setDb(emptyDB());
    } catch (error) {
      // No session, or it expired: ask for a login instead of showing an empty shop.
      if ((error as any)?.statusCode === 401) {
        localStorage.removeItem("erp_user");
        if (window.location.pathname !== "/login") window.location.assign("/login");
      }
      console.error("Backend database unavailable:", error);
      setDb(emptyDB());
    }
  }, []);

  useEffect(() => {
    refreshFromBackend().finally(() => {
      setReady(true);
    });
  }, [refreshFromBackend]);

  const nextNo = useCallback((prefix: string, existing: string[]) => {
    const nums = existing
      .map((v) => Number(v.replace(/\D/g, "")))
      .filter((n) => !Number.isNaN(n));
    const next = (nums.length ? Math.max(...nums) : 2040) + 1;
    return `${prefix}${next}`;
  }, []);

  const addCustomer: StoreValue["addCustomer"] = useCallback((c) => {
    const created: Customer = { ...c, id: (c as any).id || uid("c"), createdAt: todayISO() };
    setDb((d) => ({ ...d, customers: [created, ...d.customers] }));

    customersApi
      .addCustomer(created)
      .then((saved) => {
        if (saved) {
          setDb((d) => ({
            ...d,
            customers: d.customers.map((item) => (item.id === created.id ? saved : item)),
          }));
        }
      })
      .catch((err) => {
        console.error("Failed to add customer on backend:", err);
      });

    return created;
  }, []);

  const updateCustomer: StoreValue["updateCustomer"] = useCallback((id, patch) => {
    setDb((d) => ({
      ...d,
      customers: d.customers.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    }));

    customersApi.updateCustomer(id, patch).catch(() => {});
  }, []);

  const deleteCustomer: StoreValue["deleteCustomer"] = useCallback(async (id, force = false) => {
    const res = await customersApi.deleteCustomer(id, force);
    if (res?.success) {
      setDb((d) => ({
        ...d,
        customers: d.customers.filter((c) => c.id !== id),
        sales: force ? d.sales.filter((s) => s.customerId !== id) : d.sales,
        customerLedger: force ? (d.customerLedger || []).filter((l) => l.customerId !== id) : d.customerLedger,
      }));
    }
    return res;
  }, []);

  const addSupplier: StoreValue["addSupplier"] = useCallback((s) => {
    const created: Supplier = { ...s, id: (s as any).id || uid("sup") };
    setDb((d) => ({ ...d, suppliers: [...d.suppliers, created] }));

    dealersApi
      .addDealer(created as any)
      .then((saved) => {
        if (saved) {
          setDb((d) => ({
            ...d,
            suppliers: d.suppliers.map((item) => (item.id === created.id ? saved : item)),
          }));
        }
      })
      .catch((err) => console.error("Error adding supplier to backend:", err));

    return created;
  }, []);

  const addProduct: StoreValue["addProduct"] = useCallback((p) => {
    const created: Product = { ...p, id: (p as any).id || uid("p") };
    setDb((d) => ({ ...d, products: [...d.products, created] }));

    productsApi
      .addProduct(created as any)
      .then((saved) => {
        if (saved) {
          setDb((d) => ({
            ...d,
            products: d.products.map((item) => (item.id === created.id ? saved : item)),
          }));
        }
      })
      .catch((err) => console.error("Error adding product to backend:", err));

    return created;
  }, []);

  const updateProduct: StoreValue["updateProduct"] = useCallback((id, patch) => {
    setDb((d) => ({
      ...d,
      products: d.products.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    }));

    productsApi.updateProduct(id, patch).catch(() => {});
  }, []);

  const deleteProduct: StoreValue["deleteProduct"] = useCallback(async (id) => {
    // Server-side OTP workflow has already deleted or archived the record.
    // Remove it from the active client catalog only; preserve units and history.
    setDb((d) => ({
      ...d,
      products: d.products.filter((p) => p.id !== id),
    }));
  }, []);

  const addUnits: StoreValue["addUnits"] = useCallback((productId, rows) => {
    const newUnits: Unit[] = rows.map((r) => ({
      ...r,
      id: uid("u"),
      productId,
      status: "available" as const,
    }));
    setDb((d) => ({
      ...d,
      units: [...d.units, ...newUnits],
    }));

    productsApi.addUnits(productId, rows).catch(() => {});
  }, []);

  const setUnitStatus: StoreValue["setUnitStatus"] = useCallback((unitId, status) => {
    setDb((d) => ({
      ...d,
      units: d.units.map((u) => (u.id === unitId ? { ...u, status } : u)),
    }));

    imeiApi.setUnitStatus(unitId, status).catch(() => {});
  }, []);

  const recordSale: StoreValue["recordSale"] = useCallback(
    ({ customerId, invoiceType, gstMode, selectedTemplateId, items, discount, payments, quotation, note, customerNote, isEmi, emiCompanyId, emiDownPayment, emiFinancedAmount, financeReferenceNumber, expectedPaymentDate, interestRate, interestType, tenureMonths, firstEmiDate }) => {
      const invType = invoiceType || "GST";
      const gross = items.reduce((s, i) => s + i.price * i.qty, 0);
      const isExclusive = invType === "GST" && gstMode === "EXCLUSIVE";
      const tax = invType === "NON_GST"
        ? 0
        : Math.round(
            items.reduce(
              (s, i) =>
                s +
                (isExclusive
                  ? (i.price * i.qty * i.gst) / 100
                  : (i.price * i.qty * i.gst) / (100 + i.gst)),
              0,
            ) * 100,
          ) / 100;
      const total = Math.max(
        0,
        Math.round((gross + (isExclusive ? tax : 0) - discount) * 100) / 100,
      );
      const paid = payments
        .filter((p) => p.mode !== "Credit" && p.mode !== "EMI")
        .reduce((s, p) => s + p.amount, 0);

      const effectiveNote = customerNote !== undefined ? customerNote : note;

      const sale: Sale = {
        id: uid("s"),
        invoiceNo: "",
        invoiceType: invType,
        selectedTemplateId: selectedTemplateId || "template_modern",
        date: todayISO(),
        customerId,
        items,
        discount,
        subtotal: Math.round((total - tax) * 100) / 100,
        tax,
        total,
        paid,
        payments,
        ...(quotation !== undefined ? { quotation } : {}),
        ...(effectiveNote !== undefined ? { note: effectiveNote, customerNote: effectiveNote } : {}),
        ...(isEmi !== undefined ? { isEmi } : {}),
        ...(emiCompanyId !== undefined ? { emiCompanyId } : {}),
        ...(emiDownPayment !== undefined ? { emiDownPayment } : {}),
        ...(emiFinancedAmount !== undefined ? { emiFinancedAmount } : {}),
        ...(financeReferenceNumber !== undefined ? { financeReferenceNumber } : {}),
        ...(expectedPaymentDate !== undefined ? { expectedPaymentDate } : {}),
      };

      setDb((d) => {
        sale.invoiceNo = nextNo(d.settings.invoicePrefix, d.sales.map((s) => s.invoiceNo));
        const units = d.units.map((u) => {
          if (quotation) return u;

          const item = items.find((i) => {
            if (i.bypassStock || i.isManual) {
              return Boolean(
                i.imei &&
                (i.imei === u.imei1 || i.imei === u.imei2)
              );
            }

            return (
              i.unitId === u.id ||
              Boolean(
                i.imei &&
                (i.imei === u.imei1 || i.imei === u.imei2)
              )
            );
          });

          return item
            ? { ...u, status: "sold" as const, saleId: sale.id, customerId }
            : u;
        });

        const products = quotation
          ? d.products
          : d.products.map((p) => {
              const inventoryItem = items.find(
                (i) =>
                  !i.bypassStock &&
                  !i.isManual &&
                  i.productId === p.id
              );

              const manualInventoryItem = items.find((i) => {
                if (!(i.bypassStock || i.isManual) || !i.imei) {
                  return false;
                }

                const unit = d.units.find(
                  (u) =>
                    u.imei1 === i.imei ||
                    u.imei2 === i.imei
                );

                return unit?.productId === p.id;
              });

              const item = inventoryItem || manualInventoryItem;

              return item
                ? {
                    ...p,
                    qty: Math.max(0, p.qty - item.qty),
                  }
                : p;
            });
        const newPayments: PaymentEntry[] = quotation
          ? []
          : payments
              .filter((p) => p.mode !== "Credit" && p.mode !== "EMI" && p.amount > 0)
              .map((p) => ({
                id: uid("pay"),
                date: sale.date,
                party: "customer" as const,
                partyId: customerId,
                refId: sale.id,
                amount: p.amount,
                mode: p.mode,
                note: `Invoice ${sale.invoiceNo}`,
              }));
        return quotation
          ? { ...d, quotations: [sale, ...(d.quotations || [])] }
          : {
              ...d,
              sales: [sale, ...d.sales],
              units,
              products,
              payments: [...d.payments, ...newPayments],
            };
      });

      // Synchronize with backend API
      salesApi
        .createSale({
          customerId,
          invoiceType: invType,
          gstMode,
          selectedTemplateId,
          items,
          discount,
          payments,
          quotation,
          note: effectiveNote,
          customerNote: effectiveNote,
          customInvoiceNo: sale.invoiceNo,
          isEmi,
          emiCompanyId,
          emiDownPayment,
          emiFinancedAmount,
          financeReferenceNumber,
          expectedPaymentDate,
          interestRate,
          interestType,
          tenureMonths,
          firstEmiDate,
        })
        .then(async (savedSale) => {
          if (savedSale) {
            setDb((d) => ({
              ...d,
              sales: d.sales.map((s) => (s.id === sale.id ? savedSale : s)),
            }));
            await refreshFromBackend();
          }
        })
        .catch((err) => {
          console.error("Backend salesApi.createSale error:", err);
        });

      return sale;
    },
    [nextNo, refreshFromBackend],
  );

  const cancelSale: StoreValue["cancelSale"] = useCallback(
    async (id, reason, user, employeeId, role) => {
      const res = await salesApi.cancelSale(id, reason, user, employeeId, role);
      await refreshFromBackend();
      return res;
    },
    [refreshFromBackend],
  );

  const recordPurchase: StoreValue["recordPurchase"] = useCallback(
    async (input) => {
      const savedPurchase = await purchasesApi.recordPurchase(input);
      // Refresh DB state from backend to synchronize units, stock movements, and ledger
      await refreshFromBackend();
      return savedPurchase;
    },
    [refreshFromBackend],
  );

  const updatePurchase: StoreValue["updatePurchase"] = useCallback(
    async (id, input) => {
      const updatedPurchase = await purchasesApi.updatePurchase(id, input);
      await refreshFromBackend();
      return updatedPurchase;
    },
    [refreshFromBackend],
  );

  const recordSaleReturn: StoreValue["recordSaleReturn"] = useCallback(
    async ({ saleId, items, reason, mode, destination = "INVENTORY", dealerId }) => {
      const isDealerReturn = destination === "DEALER";

      setDb((d) => {
        const sale = d.sales.find((s) => s.id === saleId || s.invoiceNo === saleId);
        if (!sale) return d;
        const amount = items.reduce((s, i) => s + i.price * i.qty, 0);
        const doc: ReturnDoc = {
          id: uid("ret"),
          type: "sale",
          refId: sale.id,
          refNo: sale.invoiceNo,
          date: todayISO(),
          partyId: sale.customerId,
          items,
          amount,
          reason,
          mode,
          destination,
          dealerId,
        };

        const units = d.units.map((u) => {
          const matched = items.some(
            (i) => i.unitId === u.id || (i.imei && (u.imei1 === i.imei || u.imei2 === i.imei))
          );
          if (!matched) return u;
          return {
            ...u,
            status: isDealerReturn ? ("PURCHASE_RETURNED" as const) : ("available" as const),
            saleId: undefined,
            customerId: undefined,
          };
        });

        const products = d.products.map((p) => {
          const line = items.filter((i) => i.productId === p.id);
          if (!line.length || isDealerReturn) return p;
          return { ...p, qty: p.qty + line.reduce((s, i) => s + i.qty, 0) };
        });

        const additionalReturns: ReturnDoc[] = [];
        if (isDealerReturn && dealerId) {
          additionalReturns.push({
            id: uid("ret"),
            type: "purchase",
            refId: sale.id,
            refNo: `DR-${sale.invoiceNo}`,
            date: todayISO(),
            partyId: dealerId,
            items,
            amount,
            reason: `Forwarded to Dealer from Sale Return ${sale.invoiceNo}: ${reason}`,
            mode: "Credit Note",
            destination: "DEALER",
            dealerId,
          });
        }

        return { ...d, returns: [...additionalReturns, doc, ...d.returns], units, products };
      });

      try {
        await returnsApi.recordSaleReturn({ saleId, items, reason, mode, destination, dealerId });
      } catch (err) {
        console.error("Backend recordSaleReturn failed:", err);
        throw err;
      } finally {
        await refreshFromBackend();
      }
    },
    [refreshFromBackend],
  );

  const recordPurchaseReturn: StoreValue["recordPurchaseReturn"] = useCallback(
    async ({ purchaseId, items, reason }) => {
      setDb((d) => {
        const pur = d.purchases.find((p) => p.id === purchaseId || p.invoiceNo === purchaseId);
        if (!pur) return d;
        const amount = items.reduce((s, i) => s + i.price * i.qty, 0);
        const doc: ReturnDoc = {
          id: uid("ret"),
          type: "purchase",
          refId: pur.id,
          refNo: pur.invoiceNo,
          date: todayISO(),
          partyId: pur.supplierId,
          items,
          amount,
          reason,
          mode: "Credit Note",
          destination: "DEALER",
          dealerId: pur.supplierId,
        };

        const units = d.units.map((u) => {
          const matched = items.some(
            (i) => i.unitId === u.id || (i.imei && (u.imei1 === i.imei || u.imei2 === i.imei))
          );
          if (!matched) return u;
          return { ...u, status: "PURCHASE_RETURNED" as const };
        });

        const products = d.products.map((p) => {
          const line = items.filter((i) => i.productId === p.id);
          if (!line.length) return p;
          return { ...p, qty: Math.max(0, p.qty - line.reduce((s, i) => s + i.qty, 0)) };
        });

        return { ...d, returns: [doc, ...d.returns], units, products };
      });

      try {
        await returnsApi.recordPurchaseReturn({ purchaseId, items, reason });
      } catch (err) {
        console.error("Backend recordPurchaseReturn failed:", err);
        throw err;
      } finally {
        await refreshFromBackend();
      }
    },
    [refreshFromBackend],
  );

  const addRepair: StoreValue["addRepair"] = useCallback(
    (r) => {
      const created: Repair = {
        ...r,
        id: uid("r"),
        jobId: "",
        status: "Received",
        createdAt: todayISO(),
      };
      setDb((d) => {
        created.jobId = nextNo("REP-", d.repairs.map((x) => x.jobId));
        return { ...d, repairs: [created, ...d.repairs] };
      });

      repairsApi
        .addRepair(r)
        .then((saved) => {
          if (saved) {
            setDb((d) => ({
              ...d,
              repairs: d.repairs.map((item) => (item.id === created.id ? saved : item)),
            }));
          }
        })
        .catch(() => {});

      return created;
    },
    [nextNo],
  );

  const setRepairStatus: StoreValue["setRepairStatus"] = useCallback((id, status) => {
    setDb((d) => ({
      ...d,
      repairs: d.repairs.map((r) => (r.id === id ? { ...r, status } : r)),
    }));

    repairsApi.setStatus(id, status).catch(() => {});
  }, []);

  const addExpense: StoreValue["addExpense"] = useCallback((e) => {
    const created: Expense = { ...e, id: uid("e") };
    setDb((d) => ({ ...d, expenses: [created, ...d.expenses] }));

    auditApi.addExpense(e).catch(() => {});
  }, []);

  const addPayment: StoreValue["addPayment"] = useCallback((p) => {
    const created: PaymentEntry = { ...p, id: uid("pay") };
    setDb((d) => ({ ...d, payments: [created, ...d.payments] }));

    auditApi.addPayment(p).catch(() => {});
  }, []);

  const recordCustomerPayment: StoreValue["recordCustomerPayment"] = useCallback(
    async (input) => {
      const payId = uid("pay");
      const date = todayISO();
      const newPay: PaymentEntry = {
        id: payId,
        date,
        party: "customer",
        partyId: input.customerId,
        amount: input.amount,
        mode: (input.paymentMethod as PaymentMode) || "UPI",
        note: input.notes || "Customer settlement",
      };

      setDb((d) => {
        const prevEntries = (d.customerLedger || []).filter((e) => e.customerId === input.customerId);
        const prevBal = prevEntries.length > 0 && typeof prevEntries[0].balance === "number"
          ? prevEntries[0].balance
          : customerDue(d, input.customerId);
        const newBal = Math.max(0, prevBal - input.amount);

        const newLedgerEntry: CustomerLedgerEntry = {
          id: uid("cldg"),
          businessId: "biz_default",
          customerId: input.customerId,
          date,
          type: "PAYMENT",
          referenceId: payId,
          debit: 0,
          credit: input.amount,
          balance: newBal,
          description: input.notes || "Payment received",
          paymentAccountId: input.paymentAccountId,
          paymentMethod: input.paymentMethod,
          referenceNo: input.referenceNo,
          createdAt: new Date().toISOString(),
        };

        return {
          ...d,
          payments: [newPay, ...(d.payments || [])],
          customerLedger: [newLedgerEntry, ...(d.customerLedger || [])],
        };
      });

      const res = await customersApi.recordCustomerPayment(input.customerId, {
        amount: input.amount,
        paymentMethod: input.paymentMethod,
        paymentAccountId: input.paymentAccountId,
        referenceNo: input.referenceNo,
        notes: input.notes,
        createdBy: input.createdBy,
      });
      await refreshFromBackend();
      return res;
    },
    [refreshFromBackend],
  );

  const recordDealerPayment: StoreValue["recordDealerPayment"] = useCallback(
    async (input) => {
      const payId = uid("pay");
      const date = todayISO();
      const newPay: PaymentEntry = {
        id: payId,
        date,
        party: "supplier",
        partyId: input.dealerId,
        amount: input.amount,
        mode: (input.paymentMethod as PaymentMode) || "Bank",
        note: input.notes || "Dealer settlement",
      };

      setDb((d) => {
        const prevEntries = (d.supplierLedger || []).filter((e) => e.supplierId === input.dealerId);
        const prevBal = prevEntries.length > 0 && typeof prevEntries[0].balance === "number"
          ? prevEntries[0].balance
          : supplierDue(d, input.dealerId);
        const newBal = Math.max(0, prevBal - input.amount);

        const newLedgerEntry: SupplierLedgerEntry = {
          id: uid("sldg"),
          businessId: "biz_default",
          supplierId: input.dealerId,
          date,
          type: "PAYMENT",
          referenceId: payId,
          debit: input.amount,
          credit: 0,
          balance: newBal,
          description: input.notes || "Payment to dealer",
          paymentAccountId: input.paymentAccountId,
          paymentMethod: input.paymentMethod,
          referenceNo: input.referenceNo,
          createdAt: new Date().toISOString(),
        };

        return {
          ...d,
          payments: [newPay, ...(d.payments || [])],
          supplierLedger: [newLedgerEntry, ...(d.supplierLedger || [])],
        };
      });

      const res = await dealersApi.recordDealerPayment(input.dealerId, {
        amount: input.amount,
        paymentMethod: input.paymentMethod,
        paymentAccountId: input.paymentAccountId,
        referenceNo: input.referenceNo,
        notes: input.notes,
        createdBy: input.createdBy,
      });
      await refreshFromBackend();
      return res;
    },
    [refreshFromBackend],
  );

  const updateSettings: StoreValue["updateSettings"] = useCallback((patch) => {
    setDb((d) => ({ ...d, settings: { ...d.settings, ...patch } }));

    settingsApi.updateSettings(patch).catch(() => {});
  }, []);

  const performCleanReset = useCallback(async () => {
    try {
      const data = await settingsApi.wipeAllData();

      if (!data?.success || !data?.db) {
        throw new Error("Backend clean reset was not confirmed.");
      }

      setDb(data.db);

      try {
        localStorage.removeItem(STORAGE_KEY);
        localStorage.removeItem("erp_user");
      } catch {}

      window.location.assign("/login");
    } catch (error) {
      console.error("Clean reset failed:", error);
      window.alert("Reset failed. No local session was cleared. Please check the server and try again.");
    }
  }, []);

  const resetDemo = useCallback(() => {
    void performCleanReset();
  }, [performCleanReset]);

  const wipeAllData = useCallback(() => {
    void performCleanReset();
  }, [performCleanReset]);

  const createOrder = useCallback(
    async (input: CreateOrderInput): Promise<CustomerOrder> => {
      const order = await ordersApi.createOrder(input);
      await refreshFromBackend();
      return order;
    },
    [refreshFromBackend],
  );

  const receiveOrderPayment = useCallback(
    async (orderId: string, input: ReceiveOrderPaymentInput): Promise<CustomerOrder> => {
      const order = await ordersApi.receivePayment(orderId, input);
      await refreshFromBackend();
      return order;
    },
    [refreshFromBackend],
  );

  const convertOrderToSale = useCallback(
    async (orderId: string, input: ConvertOrderToSaleInput): Promise<{ sale: Sale; order: CustomerOrder }> => {
      const result = await ordersApi.convertToSale(orderId, input);
      await refreshFromBackend();
      return result;
    },
    [refreshFromBackend],
  );

  const cancelOrder = useCallback(
    async (orderId: string, input: CancelOrderInput): Promise<CustomerOrder> => {
      const order = await ordersApi.cancelOrder(orderId, input);
      await refreshFromBackend();
      return order;
    },
    [refreshFromBackend],
  );

  const updateOrderStatus = useCallback(
    async (orderId: string, status: OrderStatus, remarks?: string): Promise<CustomerOrder> => {
      const order = await ordersApi.updateStatus(orderId, status, remarks);
      await refreshFromBackend();
      return order;
    },
    [refreshFromBackend],
  );

  const createCreditNote = useCallback(
    async (data: any): Promise<CreditNote> => {
      const res = await creditNotesApi.create(data);
      await refreshFromBackend();
      return res;
    },
    [refreshFromBackend],
  );

  const applyCreditNote = useCallback(
    async (id: string, data: { allocations: Array<{ saleId: string; amount: number }> }): Promise<CreditNote> => {
      const res = await creditNotesApi.apply(id, data);
      await refreshFromBackend();
      return res;
    },
    [refreshFromBackend],
  );

  const refundCreditNote = useCallback(
    async (id: string, data: { amount: number; paymentMethod: string; paymentAccountId?: string; referenceNo?: string; notes?: string }): Promise<CreditNote> => {
      const res = await creditNotesApi.refund(id, data);
      await refreshFromBackend();
      return res;
    },
    [refreshFromBackend],
  );

  const cancelCreditNote = useCallback(
    async (id: string, reason: string): Promise<CreditNote> => {
      const res = await creditNotesApi.cancel(id, reason);
      await refreshFromBackend();
      return res;
    },
    [refreshFromBackend],
  );

  const createDebitNote = useCallback(
    async (data: any): Promise<DebitNote> => {
      const res = await debitNotesApi.create(data);
      await refreshFromBackend();
      return res;
    },
    [refreshFromBackend],
  );

  const applyDebitNote = useCallback(
    async (id: string, data: { allocations: Array<{ purchaseId: string; amount: number }> }): Promise<DebitNote> => {
      const res = await debitNotesApi.apply(id, data);
      await refreshFromBackend();
      return res;
    },
    [refreshFromBackend],
  );

  const refundDebitNote = useCallback(
    async (id: string, data: { amount: number; paymentMethod: string; paymentAccountId?: string; referenceNo?: string; notes?: string }): Promise<DebitNote> => {
      const res = await debitNotesApi.refund(id, data);
      await refreshFromBackend();
      return res;
    },
    [refreshFromBackend],
  );

  const cancelDebitNote = useCallback(
    async (id: string, reason: string): Promise<DebitNote> => {
      const res = await debitNotesApi.cancel(id, reason);
      await refreshFromBackend();
      return res;
    },
    [refreshFromBackend],
  );

  const value = useMemo<StoreValue>(
    () => ({
      db,
      ready,
      refreshFromBackend,
      addCustomer,
      updateCustomer,
      deleteCustomer,
      addSupplier,
      addProduct,
      updateProduct,
      deleteProduct,
      addUnits,
      setUnitStatus,
      recordSale,
      cancelSale,
      recordPurchase,
      updatePurchase,
      recordSaleReturn,
      recordPurchaseReturn,
      addRepair,
      setRepairStatus,
      addExpense,
      addPayment,
      recordCustomerPayment,
      recordDealerPayment,
      updateSettings,
      resetDemo,
      wipeAllData,
      createOrder,
      receiveOrderPayment,
      convertOrderToSale,
      cancelOrder,
      updateOrderStatus,
      createCreditNote,
      applyCreditNote,
      refundCreditNote,
      cancelCreditNote,
      createDebitNote,
      applyDebitNote,
      refundDebitNote,
      cancelDebitNote,
    }),
    [
      db,
      ready,
      refreshFromBackend,
      addCustomer,
      updateCustomer,
      deleteCustomer,
      addSupplier,
      addProduct,
      updateProduct,
      deleteProduct,
      addUnits,
      setUnitStatus,
      recordSale,
      cancelSale,
      recordPurchase,
      updatePurchase,
      recordSaleReturn,
      recordPurchaseReturn,
      addRepair,
      setRepairStatus,
      addExpense,
      addPayment,
      recordCustomerPayment,
      recordDealerPayment,
      updateSettings,
      resetDemo,
      wipeAllData,
      createOrder,
      receiveOrderPayment,
      convertOrderToSale,
      cancelOrder,
      updateOrderStatus,
      createCreditNote,
      applyCreditNote,
      refundCreditNote,
      cancelCreditNote,
      createDebitNote,
      applyDebitNote,
      refundDebitNote,
      cancelDebitNote,
    ],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore() {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useStore must be used inside StoreProvider");
  return ctx;
}

/* ---------- derived helpers ---------- */

export const stockOf = (db: DB, productId: string) => {
  const p = (db.products || []).find((x) => x.id === productId);
  if (!p) return 0;
  if (!p.tracked) return p.qty ?? 0;
  const availableUnits = (db.units || []).filter((u) => u.productId === productId && (u.status === "available" || u.status === "IN_STOCK")).length;
  return availableUnits > 0 ? availableUnits : (p.qty ?? 0);
};

export const customerDue = (db: DB, customerId: string) => {
  const customerSales = (db.sales || []).filter((s) => s.customerId === customerId && !s.quotation);
  const totalBilled = customerSales.reduce((sum, s) => {
    // For EMI sales, customer only owes the down payment to the shop, not the financed amount
    const liability = s.isEmi
      ? (s.emiDownPayment !== undefined ? s.emiDownPayment : Math.max(0, s.total - (s.emiFinancedAmount || 0)))
      : s.total;
    return sum + liability;
  }, 0);

  const customerPayments = (db.payments || []).filter(
    (p) => p.party === "customer" && p.partyId === customerId
  );
  const totalPaid = customerPayments.reduce((sum, p) => sum + p.amount, 0);
  const computedBalance = Math.max(0, totalBilled - totalPaid);

  // 1. Authoritative Customer Ledger Balance if ledger entries exist
  if (db.customerLedger && db.customerLedger.length > 0) {
    const entries = db.customerLedger.filter((e) => e.customerId === customerId);
    if (entries.length > 0) {
      const latest = entries[0];
      if (latest && typeof latest.balance === "number") {
        return Math.max(0, Math.min(latest.balance, computedBalance));
      }
    }
  }

  return computedBalance;
};

export const saleDue = (db: DB, saleId: string) => {
  const s = (db.sales || []).find((x) => x.id === saleId);
  if (!s) return 0;
  const billed = s.isEmi
    ? (s.emiDownPayment !== undefined ? s.emiDownPayment : Math.max(0, s.total - (s.emiFinancedAmount || 0)))
    : s.total;
  const invoicePayments = (db.payments || [])
    .filter((p) => p.party === "customer" && p.refId === s.id)
    .reduce((a, p) => a + p.amount, 0);
  return Math.max(0, billed - Math.max(s.paid, invoicePayments));
};

export const supplierDue = (db: DB, supplierId: string) => {
  const supplierPurchases = (db.purchases || []).filter((p) => p.supplierId === supplierId);
  const totalPurchases = supplierPurchases.reduce((sum, p) => sum + p.total, 0);

  const supplierPayments = (db.payments || []).filter(
    (p) => (p.party === "supplier" || (p.party as any) === "dealer") && p.partyId === supplierId
  );
  const totalPaid = supplierPayments.reduce((sum, p) => sum + p.amount, 0);
  const computedBalance = Math.max(0, totalPurchases - totalPaid);

  // 1. Authoritative Supplier Ledger Balance if ledger entries exist
  if (db.supplierLedger && db.supplierLedger.length > 0) {
    const entries = db.supplierLedger.filter((e) => e.supplierId === supplierId);
    if (entries.length > 0) {
      const latest = entries[0];
      if (latest && typeof latest.balance === "number") {
        return Math.max(0, Math.min(latest.balance, computedBalance));
      }
    }
  }

  return computedBalance;
};

export const saleProfit = (s: Sale) =>
  s.items.reduce((a, i) => a + (i.price - i.costPrice) * i.qty, 0) - s.discount;

export const lowStockProducts = (db: DB) =>
  db.products
    .map((p) => ({ product: p, stock: stockOf(db, p.id) }))
    .filter((r) => r.stock <= r.product.reorderLevel)
    .sort((a, b) => a.stock - b.stock);

export const customerCreditBalance = (db: DB, customerId: string): number => {
  return (db.creditNotes || [])
    .filter((cn) => cn.customerId === customerId && (cn.status === "ISSUED" || cn.status === "PARTIALLY_ADJUSTED"))
    .reduce((sum, cn) => sum + (cn.remainingAmount ?? 0), 0);
};

export const dealerCreditBalance = (db: DB, supplierId: string): number => {
  return (db.debitNotes || [])
    .filter((dn) => dn.supplierId === supplierId && (dn.status === "ISSUED" || dn.status === "PARTIALLY_ADJUSTED"))
    .reduce((sum, dn) => sum + (dn.remainingAmount ?? 0), 0);
};
