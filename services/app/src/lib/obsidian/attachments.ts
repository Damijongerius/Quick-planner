const ILLEGAL_FILENAME_RE = /[/\\:*?"<>|\x00-\x1f\x7f]/g;
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const EXTENSION_RE = /\.([a-zA-Z0-9]{1,10})$/;
const MAX_FILENAME_LEN = 100;

const ATTACHMENT_URL_RE = /\/api\/projects\/[^/\s)"'>?#]+\/attachments\/([^/\s)"'>?#]+)/g;
const PLANNER_LINK_RE =
  /(!?)\[([^\]]*)\]\((?:https?:\/\/[^/\s)]+)?\/api\/projects\/[^/\s)?#]+\/attachments\/([^/\s)?#]+)(?:\?[^)\s]*)?(?:\s+"[^"]*")?\)/g;
const OBSIDIAN_EMBED_RE = /!\[\[([^\]|#]+?)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
const ATTACHMENTS_PREFIX_RE = /^(?:\.\/)?attachments\//i;

export interface AttachmentLinkTarget {
  id: string;
  mimeType?: string;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function splitStemAndExt(rawName: string): { stem: string; ext: string } {
  const baseName = rawName.replace(/^.*[/\\]/, "").trim();
  const extMatch = EXTENSION_RE.exec(baseName);
  const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : "";
  const rawStem = extMatch ? baseName.slice(0, extMatch.index) : baseName;
  const stem = rawStem
    .replace(ILLEGAL_FILENAME_RE, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  return { stem, ext };
}

/**
 * Produces a cross-platform Obsidian attachment filename preserving its extension.
 * When `usedNames` is provided, deduplicates collisions case-insensitively as `diagram (2).png`.
 */
export function safeAttachmentFilename(filename: string, id: string, usedNames?: Set<string>): string {
  const { stem: rawStem, ext } = splitStemAndExt(filename);
  const fallbackStem =
    id
      .replace(ILLEGAL_FILENAME_RE, "-")
      .replace(/^[.\s]+|[.\s]+$/g, "")
      .slice(0, 40)
      .trim() || "attachment";

  let stem = rawStem || fallbackStem;
  if (WINDOWS_RESERVED_RE.test(stem)) {
    stem = `${stem} file`;
  }

  const maxStemLen = Math.max(1, MAX_FILENAME_LEN - ext.length);
  stem = stem.slice(0, maxStemLen).trimEnd() || "attachment";

  const baseCandidate = `${stem}${ext}`;
  if (!usedNames) return baseCandidate;

  let candidate = baseCandidate;
  let counter = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    const suffix = ` (${counter})`;
    const clippedStem = stem.slice(0, Math.max(1, maxStemLen - suffix.length)).trimEnd();
    candidate = `${clippedStem}${suffix}${ext}`;
    counter++;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Extracts unique Quick Planner attachment IDs referenced in Markdown via
 * `/api/projects/<projectId>/attachments/<attachmentId>`.
 */
export function extractAttachmentIds(markdown: string): string[] {
  if (!markdown) return [];
  const seen = new Set<string>();
  const regex = new RegExp(ATTACHMENT_URL_RE.source, "g");
  let match = regex.exec(markdown);
  while (match !== null) {
    const decoded = safeDecode(match[1]);
    if (decoded) seen.add(decoded);
    match = regex.exec(markdown);
  }
  return [...seen];
}

/**
 * Rewrites Quick Planner attachment links (`![alt](/api/projects/.../attachments/<id>)`
 * and `[label](/api/projects/.../attachments/<id>)`) to Obsidian wikilink embeds (`![[<filename>]]`).
 * Unknown attachment IDs are left untouched.
 */
export function rewritePlannerLinksToObsidian(
  markdown: string,
  filenameById: Map<string, string>
): string {
  if (!markdown || filenameById.size === 0) return markdown;
  const regex = new RegExp(PLANNER_LINK_RE.source, "g");
  return markdown.replace(regex, (fullMatch, _bang: string, _label: string, rawId: string) => {
    const filename = filenameById.get(rawId) ?? filenameById.get(safeDecode(rawId));
    if (!filename) return fullMatch;
    return `![[${filename}]]`;
  });
}

function buildLookupMap(
  idByFilename: Map<string, AttachmentLinkTarget>
): Map<string, { filename: string; target: AttachmentLinkTarget }> {
  const normalized = new Map<string, { filename: string; target: AttachmentLinkTarget }>();
  for (const [key, target] of idByFilename) {
    const cleanName = key.replace(/\\/g, "/").replace(ATTACHMENTS_PREFIX_RE, "");
    normalized.set(key.toLowerCase(), { filename: cleanName, target });
    normalized.set(cleanName.toLowerCase(), { filename: cleanName, target });
  }
  return normalized;
}

function isPdfAttachment(filename: string, mimeType?: string): boolean {
  if (mimeType) return mimeType.toLowerCase() === "application/pdf";
  return /\.pdf$/i.test(filename);
}

/**
 * Rewrites Obsidian attachment embeds (`![[<filename>]]` or `![[Attachments/<filename>]]`)
 * back to Quick Planner attachment Markdown links.
 * Images become `![<filename>](/api/projects/<projectId>/attachments/<id>)` and PDFs become
 * `[📄 <filename>](/api/projects/<projectId>/attachments/<id>)`.
 */
export function rewriteObsidianEmbedsToPlanner(
  markdown: string,
  projectId: string,
  idByFilename: Map<string, AttachmentLinkTarget>
): string {
  if (!markdown || idByFilename.size === 0) return markdown;
  const lookup = buildLookupMap(idByFilename);
  const encodedProject = encodeURIComponent(projectId);
  const regex = new RegExp(OBSIDIAN_EMBED_RE.source, "g");

  return markdown.replace(regex, (fullMatch, rawTarget: string) => {
    const trimmed = rawTarget.trim().replace(/\\/g, "/");
    const stripped = trimmed.replace(ATTACHMENTS_PREFIX_RE, "");
    const found = lookup.get(trimmed.toLowerCase()) ?? lookup.get(stripped.toLowerCase());
    if (!found) return fullMatch;

    const url = `/api/projects/${encodedProject}/attachments/${encodeURIComponent(found.target.id)}`;
    if (isPdfAttachment(found.filename, found.target.mimeType)) {
      return `[📄 ${found.filename}](${url})`;
    }
    return `![${found.filename}](${url})`;
  });
}

/** Appends a clean `## Attachments` section with Obsidian embed bullets for non-inline item attachments. */
export function appendAttachmentsSection(markdown: string, filenames: string[]): string {
  if (filenames.length === 0) return markdown;
  const base = markdown.trimEnd();
  const list = filenames.map((name) => `- ![[${name}]]`).join("\n");
  return `${base}\n\n## Attachments\n\n${list}\n`;
}
