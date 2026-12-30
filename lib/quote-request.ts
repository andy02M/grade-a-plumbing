import { MAX_QUOTE_MEDIA_BYTES, validateQuoteMedia } from "./quote-media";

export type QuotePayload = {
  name: string;
  phone: string;
  email: string;
  suburb: string;
  service: string;
  message: string;
  source: string;
};
export type QuoteAttachment = { filename: string; content: string };

export class QuoteRequestError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const maxRequestBytes = MAX_QUOTE_MEDIA_BYTES + 64 * 1024;

async function boundedBody(request: Request) {
  const declaredLength = Number(request.headers.get("content-length"));
  if (declaredLength > maxRequestBytes) {
    throw new QuoteRequestError("Your request is too large. Attach up to 4 MB total.", 413);
  }
  if (!request.body) throw new QuoteRequestError("Please complete the quote form.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      length += result.value.byteLength;
      if (length > maxRequestBytes) {
        await reader.cancel();
        throw new QuoteRequestError("Your request is too large. Attach up to 4 MB total.", 413);
      }
      chunks.push(result.value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks);
}

function matchesMedia(bytes: Buffer, extension: string) {
  if (extension === "jpg" || extension === "jpeg") return bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
  if (extension === "png") return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (extension === "webp") return bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (extension === "webm") return bytes.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163]));
  if (bytes.toString("ascii", 4, 8) !== "ftyp") return false;
  const brand = bytes.toString("ascii", 8, 12);
  if (extension === "heic" || extension === "heif") return ["heic", "heix", "hevc", "hevx", "mif1", "msf1"].includes(brand);
  if (extension === "mov") return brand === "qt  ";
  return ["isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "M4V ", "MSNV", "dash"].includes(brand);
}

function cleanPayload(value: unknown): QuotePayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new QuoteRequestError("Please complete the quote form.");
  const data = value as Record<string, unknown>;
  const limits = { name: 120, phone: 60, email: 254, suburb: 200, service: 150, message: 8000, source: 200 };
  const payload = {} as QuotePayload;
  for (const [field, limit] of Object.entries(limits)) {
    const item = data[field];
    if (item !== undefined && typeof item !== "string") throw new QuoteRequestError("Please check the quote form fields.");
    const text = (item as string | undefined)?.trim() ?? "";
    if (text.length > limit) throw new QuoteRequestError("A form field is too long. Please shorten it and try again.");
    payload[field as keyof QuotePayload] = text;
  }
  if (!payload.name) throw new QuoteRequestError("Please enter your name.");
  const digits = payload.phone.replace(/\D/g, "");
  if (!/^[+()\d\s.-]+$/.test(payload.phone) || digits.length < 7 || digits.length > 15) {
    throw new QuoteRequestError("Please enter a valid phone number.");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) {
    throw new QuoteRequestError("Please enter a valid email address.");
  }
  if (!payload.suburb) throw new QuoteRequestError("Please enter your suburb.");
  if (!payload.service) throw new QuoteRequestError("Please select the plumbing service you need.");
  if (!payload.source) payload.source = "Website quote form";
  return payload;
}

export async function readQuoteRequest(request: Request) {
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^(application\/json|multipart\/form-data)(;|$)/i.test(contentType)) {
    throw new QuoteRequestError("Please submit the quote form again.", 415);
  }
  const body = await boundedBody(request);
  let data: unknown;
  let files: File[] = [];
  try {
    if (/^application\/json/i.test(contentType)) {
      data = JSON.parse(body.toString("utf8"));
    } else {
      const form = await new Response(body, { headers: { "content-type": contentType } }).formData();
      const fields: Record<string, string> = {};
      for (const [key, item] of form.entries()) {
        if (key === "attachments") {
          if (typeof item === "string") throw new QuoteRequestError("Please choose a photo or video attachment.");
          if (item.size || item.name) files.push(item);
        } else {
          if (typeof item !== "string" || key in fields) throw new QuoteRequestError("Please check the quote form fields.");
          fields[key] = item;
        }
      }
      data = fields;
    }
  } catch (error) {
    if (error instanceof QuoteRequestError) throw error;
    throw new QuoteRequestError("We could not read the form. Please try again.");
  }
  const payload = cleanPayload(data);
  const mediaError = validateQuoteMedia(files);
  if (mediaError) throw new QuoteRequestError(mediaError, files.reduce((sum, file) => sum + file.size, 0) > MAX_QUOTE_MEDIA_BYTES ? 413 : 400);
  const attachments: QuoteAttachment[] = [];
  for (const [index, file] of files.entries()) {
    const bytes = Buffer.from(await file.arrayBuffer());
    const extension = file.name.split(".").pop()!.toLowerCase();
    if (!matchesMedia(bytes, extension)) throw new QuoteRequestError("An attachment does not match its file format. Please choose another photo or video.");
    const safeName = file.name.split(/[\\/]/).pop()!.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-100);
    attachments.push({
      filename: String(index + 1) + "-" + safeName,
      content: bytes.toString("base64"),
    });
  }
  return { payload, attachments };
}

