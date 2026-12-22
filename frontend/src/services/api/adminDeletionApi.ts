import { apiClient } from "./apiClient";

export type AdminDeletionAction =
  | "DELETE_PRODUCT"
  | "DELETE_MODEL"
  | "DELETE_CUSTOMER"
  | "CANCEL_SALE"
  | "DELETE_PURCHASE";

export const adminDeletionApi = {
  requestOtp: (
    action: AdminDeletionAction,
    recordId: string,
    reason: string,
    options: { force?: boolean } = {}
  ) =>
    apiClient.post<{
      success: boolean;
      message: string;
      expiresInSeconds: number;
      resendAfterSeconds: number;
    }>("/api/admin-deletions/request-otp", {
      action,
      recordId,
      reason,
      ...options,
    }),

  confirm: (
    action: AdminDeletionAction,
    recordId: string,
    reason: string,
    otp: string
  ) =>
    apiClient.post<{
      success: boolean;
      id: string;
      action: string;
      message: string;
    }>("/api/admin-deletions/confirm", {
      action,
      recordId,
      reason,
      otp,
    }),
};
