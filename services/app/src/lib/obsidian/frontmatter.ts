import { clip, guessStatus, parseLooseDate } from "@/lib/importer/normalize";
import { IMPORT_LIMITS, type ImportItem, type ItemStatus } from "@/lib/importer/types";

export type FrontmatterScalar = string | number | boolean;
export type FrontmatterValue = FrontmatterScalar | FrontmatterScalar[] | Record<string, FrontmatterScalar>;
export type FrontmatterMap = Record<string, FrontmatterValue>;

export interface ObsidianNoteContext {
  projectName?: string;
  itemUrl?: string;
  parentNoteName?: string;
  blockerNoteNames?: string[];
}

const VALID_STATUSES = new Set<ItemStatus>(["TODO", "IN_PROGRESS", "REVIEW", "DONE"]);
const ILLEGAL_FILENAME_RE = /[/\\:*?"<>|\x00-\x1f]/g;
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const SPECIAL_YAML_RE = /[:#[\]{},&*!|>'"%@`?\n\r\t]/;
const YAML_BOOL_OR_NULL_RE = /^(true|false|yes|no|on|off|null|~)$/i;
const YAML_NUMBER_RE = /^-?\d+(?:\.\d+)?$/;

export function slugify(input: string, fallback = "item"): string {
  const slug = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug || fallback;
}

/**
 * Produces a cross-platform Obsidian note filename (without `.md`).
 * When `used` is provided, guarantees case-insensitive uniqueness and registers the chosen name.
 */
export function safeNoteFilename(title: string, fallbackId?: string, used?: Set<string>): string {
  const cleaned = title
    .replace(ILLEGAL_FILENAME_RE, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 100)
    .trim();

  const fallback = (fallbackId ?? "Untitled").replace(ILLEGAL_FILENAME_RE, "-").slice(0, 40).trim() || "Untitled";
  let base = cleaned || fallback;
  if (WINDOWS_RESERVED_RE.test(base)) base = `${base} note`;

  if (!used) return base;

  let candidate = base;
  let counter = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${counter})`;
    candidate = `${base.slice(0, Math.max(1, 100 - suffix.length))}${suffix}`;
    counter++;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function formatYamlScalar(value: FrontmatterScalar): string {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "0";
  const needsQuote =
    value.length === 0 ||
    value !== value.trim() ||
    SPECIAL_YAML_RE.test(value) ||
    YAML_BOOL_OR_NULL_RE.test(value) ||
    YAML_NUMBER_RE.test(value) ||
    value.startsWith("- ");
  if (!needsQuote) return value;
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

function formatYamlKey(key: string): string {
  return /[:#\n\r\t"]/.test(key) || key !== key.trim() ? formatYamlScalar(key) : key;
}

export function serializeFrontmatter(data: FrontmatterMap): string {
  const lines: string[] = ["---"];
  for (const [key, value] of Object.entries(data)) {
    if (Array.isArray(value)) {
      const items = value.map(formatYamlScalar).join(", ");
      lines.push(`${formatYamlKey(key)}: [${items}]`);
    } else if (typeof value === "object" && value !== null) {
      const entries = Object.entries(value);
      if (entries.length === 0) continue;
      lines.push(`${formatYamlKey(key)}:`);
      for (const [subKey, subVal] of entries) {
        lines.push(`  ${formatYamlKey(subKey)}: ${formatYamlScalar(subVal)}`);
      }
    } else {
      lines.push(`${formatYamlKey(key)}: ${formatYamlScalar(value)}`);
    }
  }
  lines.push("---");
  return lines.join("\n");
}

function buildItemFrontmatter(item: ImportItem, ctx: ObsidianNoteContext): FrontmatterMap {
  const fm: FrontmatterMap = {};
  if (item.ref) fm.qp_id = item.ref;
  if (ctx.projectName) fm.qp_project = ctx.projectName;
  if (item.type) fm.type = item.type;
  if (item.status) fm.status = item.status;
  else if (item.rawStatus) fm.status = item.rawStatus;
  if (item.sprint) fm.sprint = item.sprint;
  if (item.assignee) fm.assignee = item.assignee;
  if (item.startDate) fm.start_date = item.startDate;
  if (item.endDate) fm.end_date = item.endDate;
  if (item.completedAt) fm.completed_at = item.completedAt;
  fm.archived = Boolean(item.archived);
  if (ctx.itemUrl) fm.qp_url = ctx.itemUrl;

  const tags = ["quick-planner"];
  if (item.type) tags.push(slugify(item.type, "item"));
  fm.tags = [...new Set(tags)];

  if (item.fields && Object.keys(item.fields).length > 0) {
    fm.fields = { ...item.fields };
  }
  return fm;
}

export function serializeObsidianNote(item: ImportItem, ctx: ObsidianNoteContext = {}): string {
  const fm = serializeFrontmatter(buildItemFrontmatter(item, ctx));
  const sections: string[] = [fm, "", `# ${item.title}`];

  const metaLines: string[] = [];
  if (ctx.parentNoteName) metaLines.push(`> **Parent:** [[${ctx.parentNoteName}]]`);
  if (ctx.blockerNoteNames && ctx.blockerNoteNames.length > 0) {
    const links = ctx.blockerNoteNames.map((name) => `[[${name}]]`).join(", ");
    metaLines.push(`> **Blocked by:** ${links}`);
  }
  if (metaLines.length > 0) {
    sections.push("", ...metaLines);
  }
  if (item.description && item.description.trim()) {
    sections.push("", item.description.trim());
  }
  return `${sections.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// Frontmatter + Markdown parsing
// ---------------------------------------------------------------------------

function unescapeDoubleQuoted(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== "\\" || i + 1 >= raw.length) {
      out += ch;
      continue;
    }
    const next = raw[++i];
    if (next === "n") out += "\n";
    else if (next === "r") out += "\r";
    else if (next === "t") out += "\t";
    else out += next;
  }
  return out;
}

function parseYamlScalar(raw: string): FrontmatterScalar | null {
  const text = raw.trim();
  if (!text || text === "null" || text === "~") return null;
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    return unescapeDoubleQuoted(text.slice(1, -1));
  }
  if (text.startsWith("'") && text.endsWith("'") && text.length >= 2) {
    return text.slice(1, -1).replace(/''/g, "'");
  }
  if (text === "true") return true;
  if (text === "false") return false;
  if (YAML_NUMBER_RE.test(text)) {
    const num = Number(text);
    if (Number.isFinite(num)) return num;
  }
  return text;
}

function splitInlineArray(inner: string): FrontmatterScalar[] {
  const tokens: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote && ch === "\\" && quote === '"' && i + 1 < inner.length) {
      cur += ch + inner[++i];
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = quote === ch ? null : quote ?? ch;
      cur += ch;
      continue;
    }
    if (!quote && ch === ",") {
      tokens.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  tokens.push(cur);
  return tokens.map(parseYamlScalar).filter((v): v is FrontmatterScalar => v !== null);
}

function splitKeyValue(line: string): [string, string] | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  let colonIdx = -1;
  if (trimmed.startsWith('"')) {
    const endQuote = trimmed.indexOf('":', 1);
    if (endQuote > 0) colonIdx = endQuote + 1;
  } else {
    colonIdx = trimmed.indexOf(":");
  }
  if (colonIdx <= 0) return null;
  const rawKey = trimmed.slice(0, colonIdx).trim();
  const key = rawKey.startsWith('"') && rawKey.endsWith('"') ? unescapeDoubleQuoted(rawKey.slice(1, -1)) : rawKey;
  return [key, trimmed.slice(colonIdx + 1).trim()];
}

export function splitFrontmatter(rawMarkdown: string): { frontmatter: FrontmatterMap; body: string } {
  const normalized = rawMarkdown.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n") && normalized !== "---") {
    return { frontmatter: {}, body: normalized };
  }
  const closeIdx = normalized.indexOf("\n---", 3);
  if (closeIdx === -1) return { frontmatter: {}, body: normalized };
  const afterClose = closeIdx + 4;
  if (afterClose < normalized.length && normalized[afterClose] !== "\n") {
    return { frontmatter: {}, body: normalized };
  }
  const yamlBlock = normalized.slice(4, closeIdx);
  const body = normalized.slice(afterClose).replace(/^\n/, "");
  return { frontmatter: parseYamlBlock(yamlBlock), body };
}

function parseYamlBlock(yamlBlock: string): FrontmatterMap {
  const out: FrontmatterMap = {};
  const lines = yamlBlock.split("\n");
  let activeKey: string | null = null;
  let activeKind: "array" | "map" | null = null;

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indented = /^\s+/.test(line);
    if (indented && activeKey) {
      applyIndentedLine(out, activeKey, activeKind, line);
      continue;
    }
    activeKey = null;
    activeKind = null;
    const parsed = applyTopLevelLine(out, line);
    if (parsed) {
      activeKey = parsed.key;
      activeKind = parsed.kind;
    }
  }
  return out;
}

function applyTopLevelLine(
  out: FrontmatterMap,
  line: string
): { key: string; kind: "array" | "map" | null } | null {
  const pair = splitKeyValue(line);
  if (!pair) return null;
  const [key, rest] = pair;
  if (rest === "") return { key, kind: null };
  if (rest.startsWith("[") && rest.endsWith("]")) {
    out[key] = splitInlineArray(rest.slice(1, -1));
    return null;
  }
  const scalar = parseYamlScalar(rest);
  if (scalar !== null) out[key] = scalar;
  return null;
}

function applyIndentedLine(
  out: FrontmatterMap,
  activeKey: string,
  activeKind: "array" | "map" | null,
  line: string
): void {
  const trimmed = line.trim();
  if (trimmed.startsWith("- ") && activeKind !== "map") {
    const val = parseYamlScalar(trimmed.slice(2));
    if (val === null) return;
    const existing = Array.isArray(out[activeKey]) ? (out[activeKey] as FrontmatterScalar[]) : [];
    existing.push(val);
    out[activeKey] = existing;
    return;
  }
  const sub = splitKeyValue(trimmed);
  if (!sub) return;
  const val = parseYamlScalar(sub[1]);
  if (val === null) return;
  const current = out[activeKey];
  const map: Record<string, FrontmatterScalar> =
    typeof current === "object" && current !== null && !Array.isArray(current) ? current : {};
  map[sub[0]] = val;
  out[activeKey] = map;
}

export function extractWikilinks(text: string): string[] {
  const links: string[] = [];
  const regex = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;
  let match = regex.exec(text);
  while (match !== null) {
    const rawTarget = match[1].trim();
    const withoutHeading = rawTarget.split("#")[0].trim();
    const base = withoutHeading.split("/").pop()?.replace(/\.md$/i, "").trim();
    if (base) links.push(base);
    match = regex.exec(text);
  }
  return links;
}

function filenameStem(filename: string): string {
  const base = filename.replace(/\\/g, "/").split("/").pop() ?? filename;
  return base.replace(/\.md$/i, "").trim() || "Untitled";
}

function parseMetaLine(line: string): { kind: "parent"; target: string } | { kind: "blocked"; targets: string[] } | null {
  const clean = line.trim().replace(/^>\s*/, "").replace(/\*\*/g, "").trim();
  const parentMatch = /^parent\s*:\s*(.+)$/i.exec(clean);
  if (parentMatch) {
    const links = extractWikilinks(parentMatch[1]);
    return { kind: "parent", target: links[0] ?? parentMatch[1].trim() };
  }
  const blockerMatch = /^blocked\s+by\s*:\s*(.+)$/i.exec(clean);
  if (!blockerMatch) return null;
  const links = extractWikilinks(blockerMatch[1]);
  const fallback = blockerMatch[1].split(",").map((s) => s.trim()).filter(Boolean);
  return { kind: "blocked", targets: links.length > 0 ? links : fallback };
}

function extractBodyParts(body: string): {
  heading?: string;
  parentLink?: string;
  blockerLinks: string[];
  description?: string;
} {
  const lines = body.split("\n");
  let idx = 0;
  while (idx < lines.length && !lines[idx].trim()) idx++;

  let heading: string | undefined;
  if (idx < lines.length && /^#\s+/.test(lines[idx])) {
    heading = lines[idx++].replace(/^#\s+/, "").trim();
  }

  let parentLink: string | undefined;
  const blockerLinks: string[] = [];
  while (idx < lines.length) {
    if (!lines[idx].trim()) {
      idx++;
      continue;
    }
    const meta = parseMetaLine(lines[idx]);
    if (!meta) break;
    if (meta.kind === "parent") parentLink = meta.target;
    else blockerLinks.push(...meta.targets);
    idx++;
  }

  return { heading, parentLink, blockerLinks, description: clip(lines.slice(idx).join("\n").trim(), IMPORT_LIMITS.description) };
}

function readString(fm: FrontmatterMap, key: string): string | undefined {
  const val = fm[key];
  if (typeof val === "string" && val.trim()) return val.trim();
  if (typeof val === "number") return String(val);
  return undefined;
}

function extractCustomFields(fm: FrontmatterMap): Record<string, FrontmatterScalar> | undefined {
  const fields: Record<string, FrontmatterScalar> = {};
  const nested = fm.fields;
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    for (const [k, v] of Object.entries(nested)) fields[k] = v;
  }
  for (const [k, v] of Object.entries(fm)) {
    if (!k.startsWith("field_")) continue;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      fields[k.slice(6).replace(/_/g, " ")] = v;
    }
  }
  return Object.keys(fields).length > 0 ? fields : undefined;
}

function applyStatus(item: ImportItem, rawStatus: string | undefined): void {
  if (!rawStatus) return;
  const upper = rawStatus.toUpperCase() as ItemStatus;
  if (VALID_STATUSES.has(upper)) {
    item.status = upper;
    return;
  }
  const guessed = guessStatus(rawStatus);
  if (guessed) item.status = guessed;
  else item.rawStatus = rawStatus;
}

function extractFrontmatterBlockers(fm: FrontmatterMap): string[] {
  if (!Array.isArray(fm.blocked_by)) return [];
  const out: string[] = [];
  for (const entry of fm.blocked_by) {
    const str = String(entry).trim();
    const links = extractWikilinks(str);
    out.push(...(links.length > 0 ? links : str ? [str] : []));
  }
  return out;
}

function applyLinks(item: ImportItem, fm: FrontmatterMap, bodyParent?: string, bodyBlockers: string[] = []): void {
  const fmParent = readString(fm, "parent") ?? readString(fm, "qp_parent");
  const parentRaw = bodyParent ?? (fmParent ? extractWikilinks(fmParent)[0] ?? fmParent : undefined);
  if (parentRaw) item.parentRef = parentRaw;

  const blockers = [...new Set([...bodyBlockers, ...extractFrontmatterBlockers(fm)])];
  if (blockers.length > 0) item.blockedBy = blockers;
}

function applyDates(item: ImportItem, fm: FrontmatterMap): void {
  const startDate = parseLooseDate(readString(fm, "start_date") ?? readString(fm, "startDate"));
  const endDate = parseLooseDate(readString(fm, "end_date") ?? readString(fm, "endDate"));
  const completedAt = parseLooseDate(readString(fm, "completed_at") ?? readString(fm, "completedAt"));
  if (startDate) item.startDate = startDate;
  if (endDate) item.endDate = endDate;
  if (completedAt) item.completedAt = completedAt;
}

export function parseObsidianNote(filename: string, rawMarkdown: string): ImportItem {
  const { frontmatter: fm, body } = splitFrontmatter(rawMarkdown);
  const parts = extractBodyParts(body);
  const stem = filenameStem(filename);

  const item: ImportItem = {
    ref: readString(fm, "qp_id") ?? stem,
    title: clip(parts.heading ?? readString(fm, "title") ?? stem, IMPORT_LIMITS.title) ?? "Untitled",
  };
  if (parts.description) item.description = parts.description;

  const type = readString(fm, "type");
  const sprint = readString(fm, "sprint");
  const assignee = readString(fm, "assignee");
  if (type) item.type = type;
  if (sprint) item.sprint = sprint;
  if (assignee) item.assignee = assignee;

  applyStatus(item, readString(fm, "status"));
  applyDates(item, fm);
  if (fm.archived === true || readString(fm, "archived")?.toLowerCase() === "true") {
    item.archived = true;
  }

  const fields = extractCustomFields(fm);
  if (fields) item.fields = fields;

  applyLinks(item, fm, parts.parentLink, parts.blockerLinks);
  return item;
}
