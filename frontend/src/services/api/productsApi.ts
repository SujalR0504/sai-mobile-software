import type { Product, Unit } from "../../lib/types";
import { apiClient } from "./apiClient";

export const productsApi = {
  getProducts: () => apiClient.get<Product[]>("/api/products"),

  addProduct: (product: Omit<Product, "id"> & { id?: string; employeeId?: string }) =>
    apiClient.post<Product>("/api/products", product),

  updateProduct: (id: string, patch: Partial<Product>) =>
    apiClient.patch<Product>(`/api/products/${id}`, patch),

  requestDeletionOtp: (input: {
    action: "DELETE_PRODUCT" | "DELETE_MODEL";
    recordId: string;
    reason: string;
  }) =>
    apiClient.post<{ success: boolean; message: string; expiresInSeconds: number; resendAfterSeconds: number }>(
      "/api/admin-deletions/request-otp",
      input
    ),

  confirmDeletion: (input: {
    action: "DELETE_PRODUCT" | "DELETE_MODEL";
    recordId: string;
    reason: string;
    otp: string;
  }) =>
    apiClient.post<{ success: boolean; id: string; action: string; message: string }>(
      "/api/admin-deletions/confirm",
      input
    ),

  addUnits: (productId: string, rows: Array<Omit<Unit, "id" | "productId" | "status">>) =>
    apiClient.post<Unit[]>(`/api/products/${productId}/units`, { rows }),

  lookupBarcode: (code: string) =>
    apiClient.get<{ found: boolean; type?: "PRODUCT" | "IMEI"; product?: Product; unit?: Unit; availableUnits?: Unit[]; code?: string }>(
      `/api/barcode/lookup?code=${encodeURIComponent(code)}`
    ),
};
