import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB

export const ALLOWED_ATTACHMENT_MIMES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
] as const;

export type AllowedAttachmentMime = (typeof ALLOWED_ATTACHMENT_MIMES)[number];

export const ATTACHMENT_KINDS = [
  "ATTACHMENT",
  "PROJECT_ICON",
  "PROJECT_COVER",
  "NODE_COVER",
  "INLINE",
] as const;

export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];

const MIME_TO_EXT: Record<AllowedAttachmentMime, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "application/pdf": "pdf",
};

const ATTACHMENT_KIND_SET = new Set<string>(ATTACHMENT_KINDS);
const SAFE_PROJECT_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const SAFE_STORAGE_KEY_RE = /^[a-zA-Z0-9_-]{1,64}\/[a-f0-9-]{36}\.(png|jpg|gif|webp|pdf)$/;

export class AttachmentValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AttachmentValidationError";
  }
}

export function isAttachmentKind(value: unknown): value is AttachmentKind {
  return typeof value === "string" && ATTACHMENT_KIND_SET.has(value);
}

export function isImageMime(mimeType: string): boolean {
  return mimeType.startsWith("image/") && mimeType !== "image/svg+xml";
}

export function attachmentUrl(projectId: string, attachmentId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/attachments/${encodeURIComponent(attachmentId)}`;
}

/**
 * Inspects file magic bytes to identify supported binary formats.
 * Never trusts client-supplied MIME types or extensions, blocking SVG/HTML/scripts.
 */
export function detectMimeFromBytes(bytes: Uint8Array): AllowedAttachmentMime | null {
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return "image/gif";
  }
  if (isWebpMagic(bytes)) {
    return "image/webp";
  }
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return "application/pdf";
  }
  return null;
}

function isWebpMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const isRiff = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
  const isWebp = bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  return isRiff && isWebp;
}

function normalizeReportedMime(raw: string | null | undefined): string {
  if (!raw) return "";
  const cleaned = raw.split(";")[0].trim().toLowerCase();
  return cleaned === "image/jpg" ? "image/jpeg" : cleaned;
}

/** Strips directory components, control chars, unsafe separators, and enforces length limits. */
export function sanitizeFilename(raw: string | null | undefined, fallbackExt = "bin"): string {
  const input = typeof raw === "string" ? raw : "";
  const withoutDirs = input.replace(/^.*[/\\]/, "");
  const cleaned = withoutDirs
    .replace(/\s+/g, " ")
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "")
    .replace(/^\.+/, "")
    .trim();

  if (!cleaned) {
    return `file.${fallbackExt}`;
  }
  if (cleaned.length <= 120) {
    return cleaned;
  }

  const dotIdx = cleaned.lastIndexOf(".");
  if (dotIdx > 0 && cleaned.length - dotIdx <= 12) {
    const ext = cleaned.slice(dotIdx);
    const stem = cleaned.slice(0, 120 - ext.length).trimEnd();
    return `${stem || "file"}${ext}`;
  }
  return cleaned.slice(0, 120).trimEnd() || `file.${fallbackExt}`;
}

export interface ValidatedAttachment {
  mimeType: AllowedAttachmentMime;
  ext: string;
  filename: string;
  sizeBytes: number;
}

export function validateAttachmentUpload(
  bytes: Uint8Array,
  options: { reportedMime?: string | null; originalFilename?: string | null; imagesOnly?: boolean } = {}
): ValidatedAttachment {
  if (bytes.byteLength === 0) {
    throw new AttachmentValidationError("File is empty");
  }
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new AttachmentValidationError("File exceeds the 10 MB limit");
  }

  const detected = detectMimeFromBytes(bytes);
  if (!detected) {
    throw new AttachmentValidationError("Unsupported file type. Allowed formats: PNG, JPEG, GIF, WEBP, and PDF");
  }

  const reported = normalizeReportedMime(options.reportedMime);
  if (reported && reported !== "application/octet-stream" && reported !== detected) {
    throw new AttachmentValidationError("File contents do not match the declared file type");
  }

  if (options.imagesOnly && !isImageMime(detected)) {
    throw new AttachmentValidationError("Only image files (PNG, JPEG, GIF, WEBP) are allowed here");
  }

  const ext = MIME_TO_EXT[detected];
  const filename = sanitizeFilename(options.originalFilename, ext);
  return { mimeType: detected, ext, filename, sizeBytes: bytes.byteLength };
}

export function getUploadsRoot(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.env.UPLOADS_DIR || path.join(/*turbopackIgnore: true*/ process.cwd(), "data", "uploads"));
}

export function buildStorageKey(projectId: string, ext: string): string {
  if (!SAFE_PROJECT_ID_RE.test(projectId)) {
    throw new AttachmentValidationError("Invalid project identifier");
  }
  const normalizedExt = ext.toLowerCase();
  if (!Object.values(MIME_TO_EXT).includes(normalizedExt)) {
    throw new AttachmentValidationError("Invalid file extension");
  }
  return `${projectId}/${crypto.randomUUID()}.${normalizedExt}`;
}

/**
 * Resolves a storageKey strictly inside the uploads root directory,
 * rejecting traversal segments, absolute paths, and malformed keys.
 */
export function resolveStoragePath(storageKey: string, rootDir: string = getUploadsRoot()): string {
  if (!storageKey || storageKey.includes("\0") || !SAFE_STORAGE_KEY_RE.test(storageKey)) {
    throw new AttachmentValidationError("Invalid storage key");
  }
  const resolvedRoot = path.resolve(/*turbopackIgnore: true*/ rootDir);
  const resolvedTarget = path.resolve(/*turbopackIgnore: true*/ resolvedRoot, storageKey);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new AttachmentValidationError("Storage path escapes uploads directory");
  }
  return resolvedTarget;
}

export async function saveAttachmentFile(
  projectId: string,
  bytes: Uint8Array,
  ext: string,
  rootDir: string = getUploadsRoot()
): Promise<string> {
  const storageKey = buildStorageKey(projectId, ext);
  const fullPath = resolveStoragePath(storageKey, rootDir);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, bytes);
  return storageKey;
}

export async function readAttachmentFile(
  storageKey: string,
  rootDir: string = getUploadsRoot()
): Promise<Buffer> {
  const fullPath = resolveStoragePath(storageKey, rootDir);
  return fs.readFile(fullPath);
}

export async function deleteAttachmentFile(
  storageKey: string,
  rootDir: string = getUploadsRoot()
): Promise<void> {
  const fullPath = resolveStoragePath(storageKey, rootDir);
  try {
    await fs.unlink(fullPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code !== "ENOENT") {
      throw error;
    }
  }
}

export async function deleteProjectAttachmentsDir(
  projectId: string,
  rootDir: string = getUploadsRoot()
): Promise<void> {
  if (!projectId || projectId.includes("\0") || !SAFE_PROJECT_ID_RE.test(projectId)) {
    throw new AttachmentValidationError("Invalid project identifier");
  }
  const resolvedRoot = path.resolve(/*turbopackIgnore: true*/ rootDir);
  const targetDir = path.resolve(/*turbopackIgnore: true*/ resolvedRoot, projectId);
  const rel = path.relative(resolvedRoot, targetDir);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new AttachmentValidationError("Project directory escapes uploads directory");
  }
  await fs.rm(targetDir, { recursive: true, force: true });
}

export function contentDispositionFilename(filename: string): string {
  const asciiSafe = filename
    .replace(/[\r\n"\\]/g, "_")
    .replace(/[^\x20-\x7e]/g, "_")
    .slice(0, 120) || "attachment";
  const encoded = encodeURIComponent(filename);
  return `filename="${asciiSafe}"; filename*=UTF-8''${encoded}`;
}
