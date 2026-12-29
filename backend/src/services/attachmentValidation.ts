import { HttpError } from "./httpError";

export const MAX_ATTACHMENT_BYTES = 1024 * 1024;
const MAX_ATTACHMENTS = 3;
/** Room for MAX_ATTACHMENTS base64-encoded files plus the bill itself. */
export const MAX_PURCHASE_REQUEST_BYTES = 5 * 1024 * 1024;

export interface ValidatedAttachment {
  fileName: string;
  fileType: string;
  fileSize: number;
  fileData: string;
}

function detectMimeType(bytes: Buffer): string | null {
  if (bytes.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (
    bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
    bytes.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

function invalid(message: string, status = 400): HttpError {
  return new HttpError(message, status, "INVALID_ATTACHMENT");
}

/**
 * Validates an uploaded purchase bill. The stored type and size are derived
 * from the decoded bytes; the values claimed by the client are ignored.
 */
export function validatePurchaseAttachment(input: any): ValidatedAttachment {
  const raw = input?.fileData;
  if (typeof raw !== "string" || !raw.trim()) throw invalid("Attachment file data is required.");

  let base64 = raw.trim();
  if (base64.startsWith("data:")) {
    const match = /^data:[a-z0-9.+/-]*;base64,/i.exec(base64.slice(0, 200));
    if (!match) throw invalid("Attachment must be a base64 data URL.");
    base64 = base64.slice(match[0].length);
  }

  // Refuse oversized input before spending memory on decoding it.
  if (base64.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4) {
    throw invalid("Attachment exceeds the 1 MB limit.", 413);
  }
  if (!base64 || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw invalid("Attachment is not valid base64 data.");
  }

  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > MAX_ATTACHMENT_BYTES) throw invalid("Attachment exceeds the 1 MB limit.", 413);

  const fileType = detectMimeType(bytes);
  if (!fileType) throw invalid("Only PDF, JPEG, PNG and WebP attachments are allowed.", 415);

  const fileName =
    String(input.fileName || "")
      .replace(/^.*[\\/]/, "")
      .replace(/[\u0000-\u001f\u007f<>"]/g, "")
      .trim()
      .slice(0, 200) || "purchase-bill";

  return { fileName, fileType, fileSize: bytes.length, fileData: `data:${fileType};base64,${base64}` };
}

export function validatePurchaseAttachments(input: unknown): ValidatedAttachment[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw invalid("Attachments must be a list.");
  if (input.length > MAX_ATTACHMENTS) throw invalid(`At most ${MAX_ATTACHMENTS} attachments can be uploaded at once.`);
  return input.map(validatePurchaseAttachment);
}
