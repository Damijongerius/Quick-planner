import { safeNoteFilename, slugify } from "./frontmatter";

export interface ObsidianNewUriOptions {
  vault: string;
  fileName: string;
  content?: string;
}

/** Keeps generated `obsidian://new` URIs safely below Windows/macOS protocol handler limits. */
const MAX_URI_LENGTH = 4096;
const TRUNCATION_NOTICE = "\n\n... (truncated for obsidian:// URI limit)";

function normalizeVaultPath(filePath: string): string {
  return filePath
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/")
    .trim();
}

export function buildObsidianOpenUri(vault: string, filePath: string): string {
  const cleanVault = vault.trim();
  const cleanPath = normalizeVaultPath(filePath);
  const params = [`vault=${encodeURIComponent(cleanVault)}`];
  if (cleanPath) params.push(`file=${encodeURIComponent(cleanPath)}`);
  return `obsidian://open?${params.join("&")}`;
}

function fitContentToBudget(content: string, maxEncodedBytes: number): string {
  if (maxEncodedBytes <= 0) return "";
  const fullEncoded = encodeURIComponent(content);
  if (fullEncoded.length <= maxEncodedBytes) return fullEncoded;

  const suffixEncoded = encodeURIComponent(TRUNCATION_NOTICE);
  const target = Math.max(0, maxEncodedBytes - suffixEncoded.length);
  if (target === 0) return "";

  let low = 0;
  let high = content.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (encodeURIComponent(content.slice(0, mid)).length <= target) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return encodeURIComponent(content.slice(0, low)) + suffixEncoded;
}

export function buildObsidianNewUri({ vault, fileName, content }: ObsidianNewUriOptions): string {
  const cleanVault = vault.trim();
  const cleanName = normalizeVaultPath(fileName).replace(/\.md$/i, "");
  const base = `obsidian://new?vault=${encodeURIComponent(cleanVault)}&name=${encodeURIComponent(cleanName)}`;
  if (!content) return base;

  const prefix = `${base}&content=`;
  const remaining = MAX_URI_LENGTH - prefix.length;
  const encodedContent = fitContentToBudget(content, remaining);
  return encodedContent ? `${prefix}${encodedContent}` : base;
}

export function defaultNotePath(nodeTitle: string, projectName?: string): string {
  const noteName = safeNoteFilename(nodeTitle);
  const cleanProject = projectName?.trim();
  if (!cleanProject) return `Items/${noteName}`;
  return `${slugify(cleanProject, "project")}/Items/${noteName}`;
}
