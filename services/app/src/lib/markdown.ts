/**
 * Pure Markdown helpers for Quick Planner's rich text editing, rendering,
 * task-list toggling, mention conversion, and inline image/PDF uploads.
 */

export type FormatAction =
  | "bold"
  | "italic"
  | "heading"
  | "bullet"
  | "checklist"
  | "code"
  | "link";

export interface FormatResult {
  value: string;
  selectionStart: number;
  selectionEnd: number;
}

export interface UploadedAttachment {
  id?: string;
  filename: string;
  mimeType: string;
  sizeBytes?: number;
  url: string;
}

export const MENTION_HREF_PREFIX = "qp-mention://";

export const ACCEPTED_INLINE_ACCEPT =
  "image/png,image/jpeg,image/gif,image/webp,application/pdf";

export const ACCEPTED_INLINE_MIME_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
]);

const ALLOWED_PROTOCOLS: ReadonlySet<string> = new Set([
  "http:",
  "https:",
  "mailto:",
  "obsidian:",
]);

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;
const MENTION_URL_RE = /^qp-mention:\/\/[\w-]{1,64}$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const TASK_LINE_RE = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\](?:\s|$|\r))/;
const STORED_MENTION_RE = /\[@([^\]\n]{1,80})\]\(user:([\w-]{1,64})\)/g;
const ALT_MENTION_RE = /@\[([^\]\n]{1,80})\]\(([\w-]{1,64})\)/g;

interface FenceState {
  char: string;
  len: number;
}

function updateFenceState(line: string, current: FenceState | null): { fence: FenceState | null; isFenceLine: boolean } {
  const clean = line.endsWith("\r") ? line.slice(0, -1) : line;
  const match = FENCE_RE.exec(clean);
  if (!match) return { fence: current, isFenceLine: false };

  const marker = match[1];
  const rest = match[2];
  const char = marker[0];

  if (!current) {
    if (char === "`" && rest.includes("`")) {
      return { fence: null, isFenceLine: false };
    }
    return { fence: { char, len: marker.length }, isFenceLine: true };
  }

  if (char === current.char && marker.length >= current.len && rest.trim() === "") {
    return { fence: null, isFenceLine: true };
  }
  return { fence: current, isFenceLine: false };
}

/**
 * Allows only safe URLs: http:, https:, mailto:, obsidian:, relative `/api/projects/...`, and `#...`.
 * Rejects javascript:, data:, vbscript:, protocol-relative URLs, path traversal, and control characters.
 */
export function sanitizeHref(url: string | undefined): string {
  if (!url) return "";
  const trimmed = url.trim();
  if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return "";

  if (trimmed.startsWith("#")) return trimmed;

  if (trimmed.startsWith("/api/projects/")) {
    if (trimmed.includes("..") || trimmed.includes("\\")) return "";
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    return ALLOWED_PROTOCOLS.has(parsed.protocol) ? trimmed : "";
  } catch {
    // Unparseable or disallowed relative URL
    return "";
  }
}

/** Checks whether an href is an internal Quick Planner mention token link. */
export function isMentionHref(url: string | undefined): boolean {
  return typeof url === "string" && MENTION_URL_RE.test(url);
}

/** URL transform for react-markdown: permits safe hrefs plus internal mention pills. */
export function transformMarkdownUrl(url: string): string {
  if (isMentionHref(url)) return url;
  return sanitizeHref(url);
}

/** Classifies a safe URL as a PDF, project attachment, or regular link. */
export function classifyAttachmentHref(url: string | undefined): "pdf" | "attachment" | null {
  if (!url) return null;
  const pathPart = url.split(/[?#]/, 1)[0].toLowerCase();
  if (pathPart.endsWith(".pdf")) return "pdf";
  if (/^\/api\/projects\/[^/]+\/attachments\/[^/]+/.test(pathPart)) return "attachment";
  return null;
}

export interface ChecklistProgress {
  done: number;
  total: number;
}

/**
 * Counts GFM task list checkboxes (`- [ ]`, `* [ ]`, `+ [ ]`, `1. [ ]`, and `[x]`/`[X]`)
 * in `markdown`, ignoring anything inside fenced code blocks (``` or ~~~).
 */
export function countMarkdownChecklists(markdown: string | null | undefined): ChecklistProgress {
  if (!markdown) return { done: 0, total: 0 };

  const lines = markdown.split("\n");
  let fence: FenceState | null = null;
  let done = 0;
  let total = 0;

  for (const line of lines) {
    const state = updateFenceState(line, fence);
    fence = state.fence;
    if (state.isFenceLine || fence) continue;

    const match = TASK_LINE_RE.exec(line);
    if (!match) continue;

    total++;
    if (match[2] !== " ") done++;
  }

  return { done, total };
}

/**
 * Toggles the 0-based Nth GFM task list checkbox (`- [ ]` / `- [x]`) in `markdown`,
 * ignoring anything inside fenced code blocks (``` or ~~~).
 */
export function toggleTaskCheckbox(markdown: string, checkboxIndex: number): string {
  if (!Number.isInteger(checkboxIndex) || checkboxIndex < 0) return markdown;

  const lines = markdown.split("\n");
  let fence: FenceState | null = null;
  let seen = 0;

  for (let i = 0; i < lines.length; i++) {
    const state = updateFenceState(lines[i], fence);
    fence = state.fence;
    if (state.isFenceLine || fence) continue;

    const match = TASK_LINE_RE.exec(lines[i]);
    if (!match) continue;

    if (seen === checkboxIndex) {
      const nextMark = match[2] === " " ? "x" : " ";
      lines[i] = lines[i].replace(TASK_LINE_RE, `$1${nextMark}$3`);
      return lines.join("\n");
    }
    seen++;
  }

  return markdown;
}

function clampSelection(text: string, selStart: number, selEnd: number): [number, number] {
  const s = Math.max(0, Math.min(text.length, selStart));
  const e = Math.max(0, Math.min(text.length, selEnd));
  return s <= e ? [s, e] : [e, s];
}

function applyInlineWrap(
  text: string,
  start: number,
  end: number,
  delim: string,
  placeholder: string,
): FormatResult {
  const before = text.slice(0, start);
  const selected = text.slice(start, end);
  const after = text.slice(end);
  const len = delim.length;

  if (selected && before.endsWith(delim) && after.startsWith(delim)) {
    const value = before.slice(0, -len) + selected + after.slice(len);
    return { value, selectionStart: start - len, selectionEnd: end - len };
  }

  const inner = selected || placeholder;
  const value = `${before}${delim}${inner}${delim}${after}`;
  return { value, selectionStart: start + len, selectionEnd: start + len + inner.length };
}

function applyCodeFormat(text: string, start: number, end: number): FormatResult {
  const selected = text.slice(start, end);
  if (!selected.includes("\n")) {
    return applyInlineWrap(text, start, end, "`", "code");
  }

  const before = text.slice(0, start);
  const after = text.slice(end);
  const prefix = before.length > 0 && !before.endsWith("\n") ? "\n```\n" : "```\n";
  const suffix = after.length > 0 && !after.startsWith("\n") ? "\n```\n" : "\n```";
  const value = `${before}${prefix}${selected}${suffix}${after}`;
  const innerStart = before.length + prefix.length;
  return { value, selectionStart: innerStart, selectionEnd: innerStart + selected.length };
}

function togglePrefixOnLine(line: string, prefix: string, stripPattern: RegExp): string {
  if (stripPattern.test(line)) {
    return line.replace(stripPattern, "");
  }
  return `${prefix}${line}`;
}

function applyLinePrefix(
  text: string,
  start: number,
  end: number,
  prefix: string,
  stripPattern: RegExp,
): FormatResult {
  const lineStart = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const nextNewline = text.indexOf("\n", end);
  const lineEnd = nextNewline === -1 ? text.length : nextNewline;

  const block = text.slice(lineStart, lineEnd);
  const lines = block.split("\n");
  const updated = lines.map((line) => togglePrefixOnLine(line, prefix, stripPattern)).join("\n");
  const value = text.slice(0, lineStart) + updated + text.slice(lineEnd);

  if (start === end) {
    const delta = updated.length - block.length;
    const caret = Math.max(lineStart, start + delta);
    return { value, selectionStart: caret, selectionEnd: caret };
  }

  return { value, selectionStart: lineStart, selectionEnd: lineStart + updated.length };
}

function applyLinkFormat(text: string, start: number, end: number): FormatResult {
  const before = text.slice(0, start);
  const selected = text.slice(start, end);
  const after = text.slice(end);

  if (/^https?:\/\//i.test(selected)) {
    const label = "link text";
    const value = `${before}[${label}](${selected})${after}`;
    return { value, selectionStart: start + 1, selectionEnd: start + 1 + label.length };
  }

  const label = selected || "link text";
  const urlPlaceholder = "https://";
  const value = `${before}[${label}](${urlPlaceholder})${after}`;

  if (selected) {
    const urlStart = start + 1 + label.length + 2;
    return { value, selectionStart: urlStart, selectionEnd: urlStart + urlPlaceholder.length };
  }
  return { value, selectionStart: start + 1, selectionEnd: start + 1 + label.length };
}

/** Applies a formatting toolbar action to `text` at the given selection range. */
export function applyFormat(
  text: string,
  selStart: number,
  selEnd: number,
  action: FormatAction,
): FormatResult {
  const [start, end] = clampSelection(text, selStart, selEnd);

  switch (action) {
    case "bold":
      return applyInlineWrap(text, start, end, "**", "bold text");
    case "italic":
      return applyInlineWrap(text, start, end, "*", "italic text");
    case "code":
      return applyCodeFormat(text, start, end);
    case "heading":
      return applyLinePrefix(text, start, end, "## ", /^#{1,6}\s+/);
    case "bullet":
      return applyLinePrefix(text, start, end, "- ", /^[-*+]\s+/);
    case "checklist":
      return applyLinePrefix(text, start, end, "- [ ] ", /^[-*+]\s+\[[ xX]\]\s+/);
    case "link":
      return applyLinkFormat(text, start, end);
  }
}

/** Inserts a text snippet at the given selection range, returning updated text and caret. */
export function insertAtRange(
  text: string,
  selStart: number,
  selEnd: number,
  snippet: string,
): FormatResult {
  const [start, end] = clampSelection(text, selStart, selEnd);
  const before = text.slice(0, start);
  const after = text.slice(end);
  const value = `${before}${snippet}${after}`;
  const caret = start + snippet.length;
  return { value, selectionStart: caret, selectionEnd: caret };
}

/** Produces Markdown syntax for an uploaded image (`![name](url)`) or PDF (`[📄 name](url)`). */
export function markdownForUpload(attachment: {
  filename: string;
  mimeType: string;
  url: string;
}): string {
  const safeName =
    attachment.filename.replace(/[\r\n]+/g, " ").replace(/[[\]]/g, "").trim() || "attachment";
  const safeUrl = sanitizeHref(attachment.url);
  if (!safeUrl) return safeName;

  const mime = attachment.mimeType.toLowerCase();
  if (mime.startsWith("image/")) {
    return `![${safeName}](${safeUrl})`;
  }
  if (mime === "application/pdf" || safeName.toLowerCase().endsWith(".pdf")) {
    return `[📄 ${safeName}](${safeUrl})`;
  }
  return `[${safeName}](${safeUrl})`;
}

/**
 * Converts Quick Planner mention tokens (`[@Name](user:id)` and `@[Name](id)`)
 * into safe markdown links (`[mention:@Name](qp-mention://id)`) outside fenced code blocks.
 */
export function mentionsToMarkdown(body: string): string {
  const lines = body.split("\n");
  let fence: FenceState | null = null;

  for (let i = 0; i < lines.length; i++) {
    const state = updateFenceState(lines[i], fence);
    fence = state.fence;
    if (state.isFenceLine || fence) continue;

    lines[i] = lines[i]
      .replace(STORED_MENTION_RE, "[mention:@$1](qp-mention://$2)")
      .replace(ALT_MENTION_RE, "[mention:@$1](qp-mention://$2)");
  }

  return lines.join("\n");
}

/** Checks whether a file is a supported inline image or PDF for upload. */
export function isSupportedInlineFile(file: { type: string; name: string }): boolean {
  if (ACCEPTED_INLINE_MIME_TYPES.has(file.type.toLowerCase())) return true;
  return /\.(png|jpe?g|gif|webp|pdf)$/i.test(file.name);
}

/** Uploads an image or PDF as an inline project attachment and returns its metadata. */
export async function uploadInlineAttachment(
  projectId: string,
  file: File,
  nodeId?: string,
): Promise<UploadedAttachment> {
  if (!isSupportedInlineFile(file)) {
    throw new Error("Only PNG, JPEG, GIF, WebP images and PDF files are supported.");
  }

  const form = new FormData();
  form.append("file", file);
  form.append("kind", "INLINE");
  if (nodeId) form.append("nodeId", nodeId);

  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/attachments`, {
    method: "POST",
    body: form,
  });

  const payload = (await res.json().catch(() => ({}))) as {
    attachment?: UploadedAttachment;
    error?: string;
  };

  if (!res.ok || !payload.attachment) {
    throw new Error(payload.error || `Upload failed (${res.status})`);
  }

  return payload.attachment;
}
