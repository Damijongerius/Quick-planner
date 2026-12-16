#!/usr/bin/env node
/**
 * Quick Planner <-> Obsidian two-way local folder sync CLI.
 * Zero-dependency Node.js 20+ ES module using built-in fetch, fs, path, and crypto.
 */

import { createHash } from "node:crypto";
import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const CONFIG_FILE = ".qp-sync.json";
const STATE_FILE = ".qp-sync-state.json";
const WATCH_INTERVAL_MS = 15_000;
const VALID_STATUSES = new Set(["TODO", "IN_PROGRESS", "REVIEW", "DONE"]);
const SYNCABLE_ATTACHMENT_KINDS = new Set(["ATTACHMENT", "INLINE", "NODE_COVER"]);
const ILLEGAL_FILENAME_RE = /[/\\:*?"<>|\x00-\x1f\x7f]/g;
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const EXTENSION_RE = /\.([a-zA-Z0-9]{1,10})$/;
const SPECIAL_YAML_RE = /[:#[\]{},&*!|>'"%@`?\n\r\t]/;
const YAML_BOOL_OR_NULL_RE = /^(true|false|yes|no|on|off|null|~)$/i;
const YAML_NUMBER_RE = /^-?\d+(?:\.\d+)?$/;
const ATTACHMENT_URL_RE = /\/api\/projects\/[^/\s)"'>?#]+\/attachments\/([^/\s)"'>?#]+)/g;
const PLANNER_LINK_RE =
  /(!?)\[([^\]]*)\]\((?:https?:\/\/[^/\s)]+)?\/api\/projects\/[^/\s)?#]+\/attachments\/([^/\s)?#]+)(?:\?[^)\s]*)?(?:\s+"[^"]*")?\)/g;
const OBSIDIAN_EMBED_RE = /!\[\[([^\]|#]+?)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
const ATTACHMENTS_PREFIX_RE = /^(?:\.\/)?attachments\//i;

const VALUE_FLAGS = { "--url": "url", "--project": "project", "--token": "token", "--dir": "dir" };

function parseArgs(argv) {
  const hasCommand = Boolean(argv[0] && !argv[0].startsWith("-"));
  const command = hasCommand ? argv[0] : "help";
  const flags = { dir: ".", dryRun: false, watch: false };
  for (let i = hasCommand ? 1 : 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") flags.dryRun = true;
    else if (arg === "--watch") flags.watch = true;
    else if (VALUE_FLAGS[arg] && argv[i + 1]) flags[VALUE_FLAGS[arg]] = argv[++i];
  }
  return { command, flags };
}

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const toPosix = (relPath) => relPath.split(path.sep).join("/");

function safeDecode(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

function slugify(input, fallback = "item") {
  const slug = String(input || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
  return slug || fallback;
}

function safeNoteFilename(title, fallbackId) {
  const cleaned = String(title || "").replace(ILLEGAL_FILENAME_RE, " ").replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 100).trim();
  const fallback = String(fallbackId || "Untitled").replace(ILLEGAL_FILENAME_RE, "-").slice(0, 40) || "Untitled";
  return cleaned || fallback;
}

function safeAttachmentFilename(filename, id, usedNames) {
  const baseName = String(filename || "").replace(/^.*[/\\]/, "").trim();
  const extMatch = EXTENSION_RE.exec(baseName);
  const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : "";
  const rawStem = extMatch ? baseName.slice(0, extMatch.index) : baseName;
  const cleanedStem = rawStem.replace(ILLEGAL_FILENAME_RE, " ").replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "");
  const fallbackStem = String(id || "attachment").replace(ILLEGAL_FILENAME_RE, "-").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 40).trim() || "attachment";

  let stem = cleanedStem || fallbackStem;
  if (WINDOWS_RESERVED_RE.test(stem)) stem = `${stem} file`;
  const maxStemLen = Math.max(1, 100 - ext.length);
  stem = stem.slice(0, maxStemLen).trimEnd() || "attachment";

  let candidate = `${stem}${ext}`;
  if (!usedNames) return candidate;
  let counter = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    const suffix = ` (${counter})`;
    candidate = `${stem.slice(0, Math.max(1, maxStemLen - suffix.length)).trimEnd()}${suffix}${ext}`;
    counter++;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function extractAttachmentIds(markdown) {
  if (!markdown) return [];
  const seen = new Set();
  const regex = new RegExp(ATTACHMENT_URL_RE.source, "g");
  for (let match = regex.exec(markdown); match !== null; match = regex.exec(markdown)) {
    const decoded = safeDecode(match[1]);
    if (decoded) seen.add(decoded);
  }
  return [...seen];
}

function rewritePlannerLinksToObsidian(markdown, filenameById) {
  if (!markdown || !filenameById || filenameById.size === 0) return markdown;
  const regex = new RegExp(PLANNER_LINK_RE.source, "g");
  return markdown.replace(regex, (fullMatch, _bang, _label, rawId) => {
    const filename = filenameById.get(rawId) ?? filenameById.get(safeDecode(rawId));
    return filename ? `![[${filename}]]` : fullMatch;
  });
}

function rewriteObsidianEmbedsToPlanner(markdown, projectId, idByFilename) {
  if (!markdown || !idByFilename || idByFilename.size === 0) return markdown;
  const lookup = new Map();
  for (const [key, entry] of idByFilename) {
    const clean = key.replace(/\\/g, "/").replace(ATTACHMENTS_PREFIX_RE, "");
    lookup.set(key.toLowerCase(), { filename: clean, entry });
    lookup.set(clean.toLowerCase(), { filename: clean, entry });
  }
  const encodedProject = encodeURIComponent(projectId);
  const regex = new RegExp(OBSIDIAN_EMBED_RE.source, "g");
  return markdown.replace(regex, (fullMatch, rawTarget) => {
    const trimmed = rawTarget.trim().replace(/\\/g, "/");
    const stripped = trimmed.replace(ATTACHMENTS_PREFIX_RE, "");
    const found = lookup.get(trimmed.toLowerCase()) ?? lookup.get(stripped.toLowerCase());
    if (!found) return fullMatch;
    const url = `/api/projects/${encodedProject}/attachments/${encodeURIComponent(found.entry.id)}`;
    const isPdf = found.entry.mimeType ? found.entry.mimeType.toLowerCase() === "application/pdf" : /\.pdf$/i.test(found.filename);
    return isPdf ? `[📄 ${found.filename}](${url})` : `![${found.filename}](${url})`;
  });
}

function resolveInsideDir(rootDir, relPath) {
  const normalizedRoot = path.resolve(rootDir);
  const full = path.resolve(normalizedRoot, relPath);
  const rel = path.relative(normalizedRoot, full);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Refusing to access path outside vault directory: ${relPath}`);
  }
  return full;
}

async function fileExists(fullPath) {
  try {
    await access(fullPath);
    return true;
  } catch (err) {
    if (err && err.code === "ENOENT") return false;
    throw err;
  }
}

// YAML frontmatter & Markdown helpers

function formatYamlScalar(value) {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "0";
  const str = String(value);
  const needsQuote = str.length === 0 || str !== str.trim() || SPECIAL_YAML_RE.test(str) || YAML_BOOL_OR_NULL_RE.test(str) || YAML_NUMBER_RE.test(str) || str.startsWith("- ");
  if (!needsQuote) return str;
  return `"${str.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t")}"`;
}

function formatFrontmatterEntry(key, value) {
  if (value === undefined || value === null || value === "") return [];
  if (Array.isArray(value)) return [`${key}: [${value.map(formatYamlScalar).join(", ")}]`];
  if (typeof value !== "object") return [`${key}: ${formatYamlScalar(value)}`];
  const entries = Object.entries(value).filter(([, v]) => v !== undefined && v !== null);
  if (entries.length === 0) return [];
  return [`${key}:`, ...entries.map(([subKey, subVal]) => `  ${subKey}: ${formatYamlScalar(subVal)}`)];
}

function serializeFrontmatter(data) {
  const body = Object.entries(data).flatMap(([key, value]) => formatFrontmatterEntry(key, value));
  return ["---", ...body, "---"].join("\n");
}

function parseYamlScalar(raw) {
  const text = raw.trim();
  if (!text || text === "null" || text === "~") return null;
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    return text.slice(1, -1).replace(/\\n/g, "\n").replace(/\\r/g, "\r").replace(/\\t/g, "\t").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  if (text.startsWith("'") && text.endsWith("'") && text.length >= 2) {
    return text.slice(1, -1).replace(/''/g, "'");
  }
  if (text === "true") return true;
  if (text === "false") return false;
  if (YAML_NUMBER_RE.test(text)) return Number(text);
  return text;
}

function splitFrontmatter(rawMarkdown) {
  const normalized = rawMarkdown.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return { frontmatter: {}, body: normalized };
  const closeIdx = normalized.indexOf("\n---", 3);
  if (closeIdx === -1) return { frontmatter: {}, body: normalized };
  const yamlText = normalized.slice(4, closeIdx);
  const body = normalized.slice(closeIdx + 4).replace(/^\n/, "");
  return { frontmatter: parseYamlBlock(yamlText), body };
}

function parseTopLevelYamlLine(out, line) {
  const colon = line.indexOf(":");
  if (colon <= 0) return null;
  const key = line.slice(0, colon).trim();
  const rest = line.slice(colon + 1).trim();
  if (!rest) return key;
  if (rest.startsWith("[") && rest.endsWith("]")) {
    out[key] = rest.slice(1, -1).split(",").map(parseYamlScalar).filter((v) => v !== null);
    return null;
  }
  const val = parseYamlScalar(rest);
  if (val !== null) out[key] = val;
  return null;
}

function parseYamlBlock(yamlText) {
  const out = {};
  let activeKey = null;
  for (const line of yamlText.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (/^\s+/.test(line) && activeKey) {
      parseIndentedYamlLine(out, activeKey, trimmed);
      continue;
    }
    activeKey = parseTopLevelYamlLine(out, line);
  }
  return out;
}

function parseIndentedYamlLine(out, activeKey, trimmed) {
  if (trimmed.startsWith("- ")) {
    const val = parseYamlScalar(trimmed.slice(2));
    if (val === null) return;
    if (!Array.isArray(out[activeKey])) out[activeKey] = [];
    out[activeKey].push(val);
    return;
  }
  const colon = trimmed.indexOf(":");
  if (colon <= 0) return;
  const subKey = trimmed.slice(0, colon).trim();
  const val = parseYamlScalar(trimmed.slice(colon + 1));
  if (val === null) return;
  if (typeof out[activeKey] !== "object" || out[activeKey] === null || Array.isArray(out[activeKey])) {
    out[activeKey] = {};
  }
  out[activeKey][subKey] = val;
}

function renderItemMarkdown(item, meta, attachmentCtx) {
  const sprintName = meta.sprintsById.get(item.sprintId)?.name;
  const fm = {
    qp_id: item.id,
    qp_project: meta.projectName,
    type: item.type?.name,
    status: item.status,
    sprint: sprintName,
    assignee: item.assignee?.email || item.assignee?.name,
    start_date: item.startDate,
    end_date: item.endDate,
    archived: Boolean(item.archived),
    qp_url: item.url,
    tags: [...new Set(["quick-planner", slugify(item.type?.name || "item")])],
    fields: item.fields && Object.keys(item.fields).length > 0 ? item.fields : undefined,
  };
  const parts = [serializeFrontmatter(fm), "", `# ${item.title}`];

  const rawDesc = item.description ? item.description.trim() : "";
  const inlineIds = new Set(extractAttachmentIds(rawDesc));
  const rewrittenDesc = attachmentCtx ? rewritePlannerLinksToObsidian(rawDesc, attachmentCtx.filenameById) : rawDesc;
  if (rewrittenDesc) {
    parts.push("", rewrittenDesc);
  }

  const nodeAttachments = attachmentCtx?.attachmentsByNodeId?.get(item.id) || [];
  const extraAttachments = nodeAttachments.filter((att) => !inlineIds.has(att.id));
  if (extraAttachments.length > 0) {
    parts.push("", "## Attachments", "", ...extraAttachments.map((att) => `- ![[${att.filename}]]`));
  }
  return `${parts.join("\n")}\n`;
}

function parseLocalNote(relPath, rawText) {
  const { frontmatter, body } = splitFrontmatter(rawText);
  const lines = body.split("\n");
  let idx = 0;
  while (idx < lines.length && !lines[idx].trim()) idx++;

  let heading = null;
  if (idx < lines.length && /^#\s+/.test(lines[idx])) {
    heading = lines[idx].replace(/^#\s+/, "").trim();
    idx++;
  }
  while (idx < lines.length) {
    const clean = lines[idx].trim().replace(/^>\s*/, "").replace(/\*\*/g, "");
    if (!clean || /^(parent|blocked\s+by)\s*:/i.test(clean)) {
      idx++;
      continue;
    }
    break;
  }
  const description = lines.slice(idx).join("\n").trim();
  const stem = path.basename(relPath, ".md");
  const title = heading || (typeof frontmatter.title === "string" ? frontmatter.title : stem);
  return { frontmatter, title, description };
}

// Config, State, and HTTP API client

async function readJsonFile(filePath, fallback) {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch (err) {
    if (err && err.code === "ENOENT") return fallback;
    throw err;
  }
}

async function loadConfig(dir) {
  const configPath = resolveInsideDir(dir, CONFIG_FILE);
  const cfg = await readJsonFile(configPath, null);
  if (!cfg || !cfg.url || !cfg.projectId) {
    throw new Error(`Missing ${CONFIG_FILE} in ${path.resolve(dir)}. Run "sync.mjs init" first.`);
  }
  const token = process.env.QP_API_TOKEN || cfg.token;
  if (!token) {
    throw new Error("No API token found. Set QP_API_TOKEN or re-run init with --token.");
  }
  return { url: cfg.url.replace(/\/+$/, ""), projectId: cfg.projectId, token };
}

async function loadState(dir) {
  const statePath = resolveInsideDir(dir, STATE_FILE);
  const loaded = await readJsonFile(statePath, { lastSyncAt: null, items: {}, attachments: {} });
  return {
    lastSyncAt: loaded.lastSyncAt ?? null,
    items: loaded.items || {},
    attachments: loaded.attachments || {},
  };
}

async function saveState(dir, state, dryRun) {
  if (dryRun) return;
  const statePath = resolveInsideDir(dir, STATE_FILE);
  await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

async function apiRequest(cfg, method, endpoint, body) {
  const url = `${cfg.url}${endpoint}`;
  const headers = { Authorization: `Bearer ${cfg.token}`, Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    throw new Error(`API ${method} ${endpoint} failed (${res.status}): ${text}`);
  }
  if (res.status === 204) return null;
  return res.json();
}

async function fetchProjectMeta(cfg) {
  const project = await apiRequest(cfg, "GET", `/api/v1/projects/${encodeURIComponent(cfg.projectId)}`);
  const sprintsById = new Map((project.sprints || []).map((s) => [s.id, s]));
  const sprintsByName = new Map((project.sprints || []).map((s) => [s.name.toLowerCase(), s]));
  return {
    projectName: project.name,
    types: project.types || [],
    sprintsById,
    sprintsByName,
  };
}

async function fetchAllItems(cfg, updatedSince = null) {
  const all = [];
  let cursor = null;
  do {
    const params = new URLSearchParams({ limit: "100" });
    if (cursor) params.set("cursor", cursor);
    if (updatedSince) params.set("updatedSince", updatedSince);
    const page = await apiRequest(cfg, "GET", `/api/v1/projects/${encodeURIComponent(cfg.projectId)}/items?${params}`);
    all.push(...(page.items || []));
    cursor = page.nextCursor || null;
  } while (cursor);
  return all;
}

async function fetchProjectAttachments(cfg) {
  const endpoint = `/api/v1/projects/${encodeURIComponent(cfg.projectId)}/attachments`;
  const res = await fetch(`${cfg.url}${endpoint}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${cfg.token}`, Accept: "application/json" },
  });
  if (res.status === 404) return [];
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    throw new Error(`API GET ${endpoint} failed (${res.status}): ${text}`);
  }
  const data = await res.json();
  const list = Array.isArray(data.attachments) ? data.attachments : [];
  return list.filter((att) => !att.kind || SYNCABLE_ATTACHMENT_KINDS.has(att.kind));
}

async function downloadAttachmentBytes(cfg, attachmentId) {
  const endpoint = `/api/v1/projects/${encodeURIComponent(cfg.projectId)}/attachments/${encodeURIComponent(attachmentId)}`;
  const res = await fetch(`${cfg.url}${endpoint}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${cfg.token}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    throw new Error(`API GET ${endpoint} failed (${res.status}): ${text}`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

function buildAttachmentIndexFromState(state) {
  const filenameById = new Map();
  const idByFilename = new Map();
  for (const [id, entry] of Object.entries(state.attachments || {})) {
    if (!entry || !entry.filename) continue;
    filenameById.set(id, entry.filename);
    idByFilename.set(entry.filename, { id, mimeType: entry.mimeType });
  }
  return { filenameById, idByFilename, attachmentsByNodeId: new Map(), downloaded: 0 };
}

async function writeBinaryFile(rootDir, relPath, bytes, dryRun) {
  if (dryRun) return;
  const full = resolveInsideDir(rootDir, relPath);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, bytes);
}

async function syncSingleAttachment(cfg, flags, state, att, filename) {
  const relPath = `Attachments/${filename}`;
  const fullPath = resolveInsideDir(flags.dir, relPath);
  const alreadyTracked = Boolean(state.attachments[att.id]);
  const existsOnDisk = await fileExists(fullPath);

  if (alreadyTracked && existsOnDisk) return false;

  console.log(`${flags.dryRun ? "[dry-run] " : ""}FETCH ${relPath} (${att.id})`);
  if (flags.dryRun) return true;

  const bytes = await downloadAttachmentBytes(cfg, att.id);
  if (!bytes) {
    console.warn(`WARN: attachment ${att.id} (${filename}) missing on server; skipped.`);
    return false;
  }
  await writeBinaryFile(flags.dir, relPath, bytes, false);
  state.attachments[att.id] = { filename, mimeType: att.mimeType || "" };
  return true;
}

async function syncAttachments(cfg, flags, state) {
  const remoteAttachments = await fetchProjectAttachments(cfg);
  const index = buildAttachmentIndexFromState(state);
  const usedNames = new Set([...index.filenameById.values()].map((name) => name.toLowerCase()));

  for (const att of remoteAttachments) {
    const existingName = state.attachments[att.id]?.filename;
    const filename = existingName || safeAttachmentFilename(att.filename, att.id, usedNames);
    const fetched = await syncSingleAttachment(cfg, flags, state, att, filename);
    if (fetched) index.downloaded++;

    index.filenameById.set(att.id, filename);
    index.idByFilename.set(filename, { id: att.id, mimeType: att.mimeType });
    if (att.nodeId) {
      const list = index.attachmentsByNodeId.get(att.nodeId) || [];
      list.push({ id: att.id, filename });
      index.attachmentsByNodeId.set(att.nodeId, list);
    }
  }
  return index;
}

// Local folder scanning & note path mapping

function shouldSkipScanEntry(entry, subDir) {
  if (entry.name.startsWith(".")) return true;
  return entry.isDirectory() && !subDir && entry.name === "Attachments";
}

function isSyncableMarkdown(name) {
  const lower = name.toLowerCase();
  return lower.endsWith(".md") && lower !== "_project index.md";
}

async function scanMarkdownFiles(rootDir, subDir = "") {
  const current = subDir ? resolveInsideDir(rootDir, subDir) : path.resolve(rootDir);
  let entries;
  try {
    entries = await readdir(current, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === "ENOENT") return [];
    throw err;
  }

  const found = [];
  for (const entry of entries) {
    if (shouldSkipScanEntry(entry, subDir)) continue;
    const rel = subDir ? path.join(subDir, entry.name) : entry.name;
    if (entry.isDirectory()) {
      found.push(...(await scanMarkdownFiles(rootDir, rel)));
    } else if (isSyncableMarkdown(entry.name)) {
      const raw = await readFile(resolveInsideDir(rootDir, rel), "utf8");
      found.push({ relPath: toPosix(rel), raw, hash: sha256(raw), parsed: parseLocalNote(rel, raw) });
    }
  }
  return found;
}

function chooseRelativePath(item, state) {
  const tracked = state.items[item.id]?.path;
  if (tracked) return tracked;
  if (item.obsidianPath && !item.obsidianPath.includes("..")) {
    const clean = item.obsidianPath.replace(/\\/g, "/").replace(/^\/+/, "");
    if (clean) return clean.toLowerCase().endsWith(".md") ? clean : `${clean}.md`;
  }
  return `Items/${safeNoteFilename(item.title, item.id)}.md`;
}

async function writeNoteFile(rootDir, relPath, content, dryRun) {
  if (dryRun) return;
  const full = resolveInsideDir(rootDir, relPath);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, content, "utf8");
}

function buildPatchPayload(note, relPath, meta, cfg, attachmentCtx) {
  const fm = note.parsed.frontmatter;
  const description = rewriteObsidianEmbedsToPlanner(
    note.parsed.description,
    cfg.projectId,
    attachmentCtx?.idByFilename
  );
  const payload = {
    title: note.parsed.title,
    description,
    obsidianPath: relPath.replace(/\.md$/i, ""),
  };
  if (typeof fm.status === "string" && VALID_STATUSES.has(fm.status.toUpperCase())) {
    payload.status = fm.status.toUpperCase();
  }
  if (typeof fm.start_date === "string") payload.startDate = fm.start_date;
  if (typeof fm.end_date === "string") payload.endDate = fm.end_date;
  if (typeof fm.archived === "boolean") payload.archived = fm.archived;
  if (typeof fm.sprint === "string") {
    const sprint = meta.sprintsByName.get(fm.sprint.toLowerCase());
    if (sprint) payload.sprintId = sprint.id;
  }
  if (fm.fields && typeof fm.fields === "object" && !Array.isArray(fm.fields)) {
    payload.fields = fm.fields;
  }
  return payload;
}

// Commands: init, pull, push, sync

async function cmdInit(flags) {
  if (!flags.url || !flags.project) {
    throw new Error("Usage: sync.mjs init --url <baseUrl> --project <projectId> [--token <qp_token>] --dir <vaultFolder>");
  }
  const parsedUrl = new URL(flags.url);
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error("URL must use http:// or https://");
  }
  const targetDir = path.resolve(flags.dir);
  await mkdir(targetDir, { recursive: true });
  const config = { url: flags.url.replace(/\/+$/, ""), projectId: flags.project };
  if (flags.token) config.token = flags.token;

  await writeFile(resolveInsideDir(targetDir, CONFIG_FILE), `${JSON.stringify(config, null, 2)}\n`, "utf8");
  console.log(`Initialized Quick Planner sync in ${targetDir}/${CONFIG_FILE}`);
  if (flags.token) {
    console.warn("WARNING: API token was saved to .qp-sync.json. Keep this file out of git, or remove \"token\" and set QP_API_TOKEN instead.");
  } else {
    console.log("Tip: export QP_API_TOKEN=\"qp_...\" before running pull, push, or sync.");
  }
}

async function cmdPull(flags) {
  const cfg = await loadConfig(flags.dir);
  const state = await loadState(flags.dir);
  const meta = await fetchProjectMeta(cfg);
  const attachmentCtx = await syncAttachments(cfg, flags, state);
  const items = await fetchAllItems(cfg);

  let written = 0;
  for (const item of items) {
    const relPath = chooseRelativePath(item, state);
    const content = renderItemMarkdown(item, meta, attachmentCtx);
    const hash = sha256(content);
    const existing = state.items[item.id];
    if (existing && existing.hash === hash && existing.path === relPath) continue;

    console.log(`${flags.dryRun ? "[dry-run] " : ""}PULL  ${relPath} (${item.id})`);
    await writeNoteFile(flags.dir, relPath, content, flags.dryRun);
    state.items[item.id] = { path: relPath, hash, updatedAt: item.updatedAt };
    written++;
  }
  state.lastSyncAt = new Date().toISOString();
  await saveState(flags.dir, state, flags.dryRun);
  const attSummary = attachmentCtx.downloaded > 0 ? `, ${attachmentCtx.downloaded} attachment(s) downloaded` : "";
  console.log(`Pull complete: ${written} note(s) updated, ${items.length} total remote item(s)${attSummary}.`);
}

async function pushNote(ctx, note) {
  const { cfg, flags, meta, state, attachmentCtx } = ctx;
  const fm = note.parsed.frontmatter;
  const existingId = typeof fm.qp_id === "string" && fm.qp_id.trim() ? fm.qp_id.trim() : null;

  if (!existingId) {
    const typeName = (typeof fm.type === "string" && fm.type.trim()) || meta.types[0]?.name || "Task";
    const body = { ...buildPatchPayload(note, note.relPath, meta, cfg, attachmentCtx), type: typeName };
    console.log(`${flags.dryRun ? "[dry-run] " : ""}CREATE ${note.relPath} -> type=${typeName}`);
    if (flags.dryRun) return "created";

    const created = await apiRequest(cfg, "POST", `/api/v1/projects/${encodeURIComponent(cfg.projectId)}/items`, body);
    const updatedMd = renderItemMarkdown(created, meta, attachmentCtx);
    await writeNoteFile(flags.dir, note.relPath, updatedMd, false);
    state.items[created.id] = { path: note.relPath, hash: sha256(updatedMd), updatedAt: created.updatedAt };
    return "created";
  }

  const tracked = state.items[existingId];
  if (tracked && tracked.hash === note.hash) return "unchanged";

  console.log(`${flags.dryRun ? "[dry-run] " : ""}PUSH  ${note.relPath} (${existingId})`);
  if (flags.dryRun) return "updated";

  const payload = buildPatchPayload(note, note.relPath, meta, cfg, attachmentCtx);
  const patched = await apiRequest(cfg, "PATCH", `/api/v1/projects/${encodeURIComponent(cfg.projectId)}/items/${encodeURIComponent(existingId)}`, payload);
  state.items[existingId] = { path: note.relPath, hash: note.hash, updatedAt: patched.updatedAt };
  return "updated";
}

async function cmdPush(flags) {
  const cfg = await loadConfig(flags.dir);
  const state = await loadState(flags.dir);
  const meta = await fetchProjectMeta(cfg);
  const attachmentCtx = buildAttachmentIndexFromState(state);
  const localNotes = await scanMarkdownFiles(flags.dir);
  const ctx = { cfg, flags, meta, state, attachmentCtx };

  let created = 0;
  let updated = 0;
  for (const note of localNotes) {
    const outcome = await pushNote(ctx, note);
    if (outcome === "created") created++;
    if (outcome === "updated") updated++;
  }
  state.lastSyncAt = new Date().toISOString();
  await saveState(flags.dir, state, flags.dryRun);
  console.log(`Push complete: ${created} created, ${updated} updated.`);
}

async function reconcileRemoteItem(ctx, item) {
  const { flags, meta, state, attachmentCtx, localById, counters } = ctx;
  const relPath = chooseRelativePath(item, state);
  const remoteMd = renderItemMarkdown(item, meta, attachmentCtx);
  const remoteHash = sha256(remoteMd);
  const tracked = state.items[item.id];
  const local = localById.get(item.id);

  if (!local) {
    console.log(`${flags.dryRun ? "[dry-run] " : ""}PULL  ${relPath} (new remote item ${item.id})`);
    await writeNoteFile(flags.dir, relPath, remoteMd, flags.dryRun);
    state.items[item.id] = { path: relPath, hash: remoteHash, updatedAt: item.updatedAt };
    counters.pulled++;
    return;
  }

  const remoteChanged = !tracked || tracked.updatedAt !== item.updatedAt;
  const localChanged = !tracked || local.hash !== tracked.hash;

  if (remoteChanged && localChanged && local.hash !== remoteHash) {
    console.warn(`CONFLICT: ${local.relPath} (${item.id}) modified both locally and remotely; skipped.`);
    counters.conflicts++;
    return;
  }

  if (remoteChanged) {
    console.log(`${flags.dryRun ? "[dry-run] " : ""}PULL  ${local.relPath} (${item.id})`);
    await writeNoteFile(flags.dir, local.relPath, remoteMd, flags.dryRun);
    state.items[item.id] = { path: local.relPath, hash: remoteHash, updatedAt: item.updatedAt };
    counters.pulled++;
  } else if (localChanged) {
    await pushNote(ctx, local);
    counters.pushed++;
  }
}

function partitionLocalNotes(localNotes) {
  const localById = new Map();
  const brandNewLocal = [];
  for (const note of localNotes) {
    const id = typeof note.parsed.frontmatter.qp_id === "string" ? note.parsed.frontmatter.qp_id.trim() : "";
    if (id) localById.set(id, note);
    else brandNewLocal.push(note);
  }
  return { localById, brandNewLocal };
}

async function pushRemainingLocalChanges(ctx, handledIds, brandNewLocal) {
  const { state, localById, counters } = ctx;
  for (const [id, local] of localById) {
    if (handledIds.has(id) || state.items[id]?.hash === local.hash) continue;
    await pushNote(ctx, local);
    counters.pushed++;
  }
  for (const note of brandNewLocal) {
    if ((await pushNote(ctx, note)) === "created") counters.created++;
  }
}

async function runSyncOnce(flags, updatedSince = null) {
  const cfg = await loadConfig(flags.dir);
  const state = await loadState(flags.dir);
  const meta = await fetchProjectMeta(cfg);
  const attachmentCtx = await syncAttachments(cfg, flags, state);
  const [remoteItems, localNotes] = await Promise.all([
    fetchAllItems(cfg, updatedSince),
    scanMarkdownFiles(flags.dir),
  ]);

  const { localById, brandNewLocal } = partitionLocalNotes(localNotes);
  const counters = { pulled: 0, pushed: 0, created: 0, conflicts: 0 };
  const ctx = { cfg, flags, meta, state, attachmentCtx, localById, counters };
  const handledIds = new Set();

  for (const item of remoteItems) {
    handledIds.add(item.id);
    await reconcileRemoteItem(ctx, item);
  }

  await pushRemainingLocalChanges(ctx, handledIds, brandNewLocal);
  state.lastSyncAt = new Date().toISOString();
  await saveState(flags.dir, state, flags.dryRun);
  const attSummary = attachmentCtx.downloaded > 0 ? `, ${attachmentCtx.downloaded} attachment(s) downloaded` : "";
  console.log(
    `Sync complete: ${counters.pulled} pulled, ${counters.pushed} pushed, ${counters.created} created, ${counters.conflicts} conflict(s)${attSummary}.`
  );
  return state.lastSyncAt;
}

async function cmdSync(flags) {
  let lastSync = await runSyncOnce(flags, null);
  if (!flags.watch) return;

  console.log(`Watching ${path.resolve(flags.dir)} every ${WATCH_INTERVAL_MS / 1000}s (Ctrl+C to stop)...`);
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      lastSync = await runSyncOnce(flags, lastSync);
    } catch (err) {
      console.error(`Watch cycle error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      running = false;
    }
  }, WATCH_INTERVAL_MS);

  const stop = () => {
    clearInterval(timer);
    console.log("Stopped watch mode.");
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

function printHelp() {
  console.log(`Quick Planner <-> Obsidian Sync CLI

Usage:
  node tools/obsidian-sync/sync.mjs init --url <baseUrl> --project <projectId> [--token <qp_token>] --dir <vaultFolder>
  node tools/obsidian-sync/sync.mjs pull [--dir <vaultFolder>] [--dry-run]
  node tools/obsidian-sync/sync.mjs push [--dir <vaultFolder>] [--dry-run]
  node tools/obsidian-sync/sync.mjs sync [--dir <vaultFolder>] [--dry-run] [--watch]

Environment:
  QP_API_TOKEN   Personal API token (preferred over storing token in .qp-sync.json)
`);
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (command === "init") await cmdInit(flags);
  else if (command === "pull") await cmdPull(flags);
  else if (command === "push") await cmdPush(flags);
  else if (command === "sync") await cmdSync(flags);
  else printHelp();
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
