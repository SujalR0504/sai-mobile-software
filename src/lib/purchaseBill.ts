export const BILL_ACCEPT = "application/pdf,image/jpeg,image/png,image/webp";
const MAX_BILL_BYTES = 1024 * 1024;

export interface BillAttachment {
  fileName: string;
  fileType: string;
  fileSize: number;
  fileData: string;
}

/** Reads a purchase bill for upload. The server checks type and size again. */
export function readBillFile(file: File): Promise<BillAttachment> {
  if (!BILL_ACCEPT.split(",").includes(file.type)) {
    return Promise.reject(new Error("Only PDF, JPEG, PNG or WebP bills can be uploaded."));
  }
  if (file.size > MAX_BILL_BYTES) {
    return Promise.reject(new Error("The bill file must be 1 MB or smaller."));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve({
        fileName: file.name,
        fileType: file.type,
        fileSize: file.size,
        fileData: reader.result as string,
      });
    reader.onerror = () => reject(new Error("The bill file could not be read."));
    reader.readAsDataURL(file);
  });
}

export function purchaseErrorMessage(err: any, fallback: string): string {
  if (err?.statusCode === 413 && !err?.errorCode) return "The bill file is too large for the server to accept.";
  if (err?.statusCode === 401) return "Your session has expired. Please log in again.";
  return err?.message || fallback;
}
