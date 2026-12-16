import { strFromU8, unzipSync } from "fflate";
import { sprintsFromItems } from "@/lib/importer/formats";
import { clip } from "@/lib/importer/normalize";
import { IMPORT_LIMITS, type ImportItem, type ParsedImport } from "@/lib/importer/types";
import { parseObsidianNote, splitFrontmatter } from "./frontmatter";

export interface UploadFileEntry {
  name: string;
  bytes: Uint8Array;
}

interface MarkdownEntry {
  path: string;
  markdown: string;
}

const MAX_EXTRACTED_BYTES = IMPORT_LIMITS.fileBytes * 4;
const MAX_ZIP_ENTRIES = IMPORT_LIMITS.items + 250;

const norm = (value: string) => value.trim().toLowerCase();

function isIgnoredMarkdownPath(rawPath: string): boolean {
  const normalized = rawPath.replace(/\\/g, "/");
  if (!normalized || normalized.endsWith("/")) return true;
  const segments = normalized.split("/").filter(Boolean);
  if (segments.some((seg) => seg.startsWith(".") || seg === "__MACOSX")) return true;
  const base = segments[segments.length - 1] ?? "";
  if (!base.toLowerCase().endsWith(".md")) return true;
  return base.toLowerCase() === "_project index.md";
}

function stemOfPath(rawPath: string): string {
  const base = rawPath.replace(/\\/g, "/").split("/").pop() ?? rawPath;
  return base.replace(/\.md$/i, "").trim();
}

function collectMarkdownEntries(
  files: UploadFileEntry[],
  warnings: string[]
): MarkdownEntry[] {
  const entries: MarkdownEntry[] = [];
  let totalBytes = 0;

  for (const file of files) {
    const lower = file.name.toLowerCase();
    if (lower.endsWith(".zip")) {
      totalBytes = extractZipEntries(file, entries, warnings, totalBytes);
      continue;
    }
    if (!isIgnoredMarkdownPath(file.name)) {
      totalBytes += file.bytes.byteLength;
      if (totalBytes > MAX_EXTRACTED_BYTES) {
        warnings.push("Some files were skipped because the total unpacked size exceeded the import limit.");
        break;
      }
      entries.push({ path: file.name, markdown: strFromU8(file.bytes) });
    }
  }
  return entries;
}

function extractZipEntries(
  file: UploadFileEntry,
  entries: MarkdownEntry[],
  warnings: string[],
  startBytes: number
): number {
  let totalBytes = startBytes;
  let unpacked: Record<string, Uint8Array>;
  try {
    unpacked = unzipSync(file.bytes);
  } catch {
    warnings.push(`Could not unzip "${file.name}". Make sure it is a valid .zip archive.`);
    return totalBytes;
  }

  let seen = 0;
  for (const [entryPath, bytes] of Object.entries(unpacked)) {
    seen++;
    if (seen > MAX_ZIP_ENTRIES) {
      warnings.push(`Archive "${file.name}" has more than ${MAX_ZIP_ENTRIES} entries; extra files were skipped.`);
      break;
    }
    if (isIgnoredMarkdownPath(entryPath)) continue;
    totalBytes += bytes.byteLength;
    if (totalBytes > MAX_EXTRACTED_BYTES) {
      warnings.push(`Archive "${file.name}" exceeded the maximum unpacked size; remaining notes were skipped.`);
      break;
    }
    entries.push({ path: entryPath, markdown: strFromU8(bytes) });
  }
  return totalBytes;
}

interface ParsedEntry {
  item: ImportItem;
  stem: string;
  rawParent?: string;
  rawBlockers: string[];
}

function buildLinkResolver(parsedEntries: ParsedEntry[]): (token: string) => string | undefined {
  const byRef = new Map<string, string>();
  const stemCounts = new Map<string, number>();
  const byStem = new Map<string, string>();
  const titleCounts = new Map<string, number>();
  const byTitle = new Map<string, string>();

  for (const entry of parsedEntries) {
    byRef.set(norm(entry.item.ref), entry.item.ref);
    const stemKey = norm(entry.stem);
    stemCounts.set(stemKey, (stemCounts.get(stemKey) ?? 0) + 1);
    byStem.set(stemKey, entry.item.ref);

    const titleKey = norm(entry.item.title);
    titleCounts.set(titleKey, (titleCounts.get(titleKey) ?? 0) + 1);
    byTitle.set(titleKey, entry.item.ref);
  }

  return (token: string): string | undefined => {
    const key = norm(token);
    if (!key) return undefined;
    const direct = byRef.get(key);
    if (direct) return direct;
    if (stemCounts.get(key) === 1) return byStem.get(key);
    if (titleCounts.get(key) === 1) return byTitle.get(key);
    return undefined;
  };
}

function resolveEntryLinks(
  entry: ParsedEntry,
  resolve: (token: string) => string | undefined
): number {
  delete entry.item.parentRef;
  delete entry.item.blockedBy;

  let unresolved = 0;
  if (entry.rawParent) {
    const target = resolve(entry.rawParent);
    if (!target) unresolved++;
    else if (target !== entry.item.ref) entry.item.parentRef = target;
  }

  const blockers = new Set<string>();
  for (const rawBlocker of entry.rawBlockers) {
    const target = resolve(rawBlocker);
    if (!target) unresolved++;
    else if (target !== entry.item.ref) blockers.add(target);
  }
  if (blockers.size > 0) entry.item.blockedBy = [...blockers];
  return unresolved;
}

function resolveCrossNoteLinks(parsedEntries: ParsedEntry[], warnings: string[]): void {
  const resolve = buildLinkResolver(parsedEntries);
  let unresolved = 0;
  for (const entry of parsedEntries) {
    unresolved += resolveEntryLinks(entry, resolve);
  }
  if (unresolved > 0) {
    warnings.push(
      `${unresolved} wikilink${unresolved === 1 ? "" : "s"} pointed to notes outside this import and ${unresolved === 1 ? "was" : "were"} ignored.`
    );
  }
}

export function parseObsidianUpload(files: UploadFileEntry[]): ParsedImport {
  const warnings: string[] = [];
  const markdownEntries = collectMarkdownEntries(files, warnings);
  if (markdownEntries.length === 0) {
    warnings.push("No Markdown (.md) notes were found to import.");
    return { source: "quick-planner", items: [], sprints: [], milestones: [], warnings };
  }

  let limitedEntries = markdownEntries;
  if (markdownEntries.length > IMPORT_LIMITS.items) {
    warnings.push(`Only the first ${IMPORT_LIMITS.items} notes were read (import limit reached).`);
    limitedEntries = markdownEntries.slice(0, IMPORT_LIMITS.items);
  }

  const usedRefs = new Set<string>();
  const parsedEntries: ParsedEntry[] = [];
  let projectName: string | undefined;

  for (let i = 0; i < limitedEntries.length; i++) {
    const entry = limitedEntries[i];
    if (!projectName) {
      const { frontmatter } = splitFrontmatter(entry.markdown);
      if (typeof frontmatter.qp_project === "string" && frontmatter.qp_project.trim()) {
        projectName = clip(frontmatter.qp_project, 120);
      }
    }
    const item = parseObsidianNote(entry.path, entry.markdown);
    let ref = item.ref;
    while (usedRefs.has(ref)) ref = `${item.ref}#${i + 1}`;
    usedRefs.add(ref);
    item.ref = ref;

    parsedEntries.push({
      item,
      stem: stemOfPath(entry.path),
      rawParent: item.parentRef,
      rawBlockers: item.blockedBy ?? [],
    });
  }

  resolveCrossNoteLinks(parsedEntries, warnings);
  const items = parsedEntries.map((e) => e.item);
  return {
    source: "quick-planner",
    projectName,
    items,
    sprints: sprintsFromItems(items),
    milestones: [],
    warnings,
  };
}
