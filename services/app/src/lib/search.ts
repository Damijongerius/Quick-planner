/** Pure search scoring, snippet extraction, and command palette helpers. */

export type SearchMatchSource = "title" | "description" | "comment" | "recent";

export interface SearchHit {
  id: string;
  title: string;
  status: string;
  nodeTypeName: string;
  nodeTypeIcon: string;
  nodeTypeColor: string;
  obsidianPath?: string | null;
  matchedIn: SearchMatchSource;
  snippet: string;
  updatedAt: string;
}

export interface ProjectHit {
  id: string;
  name: string;
  icon?: string | null;
  accentColor?: string | null;
  isArchived: boolean;
  updatedAt: string;
}

export interface WorkspaceSearchResult {
  items: SearchHit[];
  projects: ProjectHit[];
}

export interface PaletteCommand {
  id: string;
  label: string;
  href?: string;
  actionId?: string;
  keywords: string[];
  shortcut?: string;
  iconName: string;
}

export const COPY_MCP_ACTION_ID = "copy-mcp-url";

export const COPY_MCP_COMMAND: PaletteCommand = {
  id: "action-copy-mcp-url",
  label: "Copy MCP endpoint URL",
  actionId: COPY_MCP_ACTION_ID,
  keywords: ["mcp", "ai", "assistant", "claude", "cursor", "endpoint", "api", "copy", "url"],
  iconName: "Copy",
};

const BOUNDARY_CHARS = new Set([" ", "\t", "\n", "-", "_", "/", "(", "[", "{", ":", ".", ",", "!", "?"]);

function isBoundaryChar(ch: string | undefined): boolean {
  return !ch || BOUNDARY_CHARS.has(ch);
}

/** Gently removes common Markdown syntax noise and collapses text into a single clean line. */
function stripMarkdownNoise(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/```[^\n]*/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^[ \t]*(?:#{1,6}|>|-|\*|\+|\d+\.)[ \t]+/gm, "")
    .replace(/(\*\*|__|~~)/g, "")
    .replace(/(^|\s)[*_]+|[*_]+(?=\s|$)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateStart(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const sliceLen = Math.max(1, maxLen - 1);
  const raw = text.slice(0, sliceLen);
  const lastSpace = raw.lastIndexOf(" ");
  const cut = lastSpace > sliceLen * 0.6 ? raw.slice(0, lastSpace) : raw;
  return `${cut.trimEnd()}…`;
}

function snapWindowBounds(
  cleaned: string,
  matchIdx: number,
  needleLen: number,
  maxLen: number
): { start: number; end: number } {
  const halfContext = Math.floor((maxLen - needleLen) / 2);
  let start = Math.max(0, matchIdx - Math.max(0, halfContext));
  let end = start + maxLen;

  if (end > cleaned.length) {
    end = cleaned.length;
    start = Math.max(0, end - maxLen);
  }

  if (start > 0) {
    const nextSpace = cleaned.indexOf(" ", start);
    if (nextSpace !== -1 && nextSpace < matchIdx && nextSpace - start <= 16) {
      start = nextSpace + 1;
    }
  }

  if (end < cleaned.length) {
    const matchEnd = matchIdx + needleLen;
    const prevSpace = cleaned.lastIndexOf(" ", end);
    if (prevSpace >= matchEnd && end - prevSpace <= 16) {
      end = prevSpace;
    }
  }

  return { start, end };
}

/** Returns a single-line excerpt centered around the first match, or the truncated start when no match exists. */
export function snippetAround(
  text: string | null | undefined,
  query: string,
  maxLen = 120
): string {
  if (!text || maxLen <= 0) return "";
  const cleaned = stripMarkdownNoise(text);
  if (!cleaned) return "";
  if (cleaned.length <= maxLen) return cleaned;

  const needle = query.trim().toLowerCase();
  if (!needle) return truncateStart(cleaned, maxLen);

  const matchIdx = cleaned.toLowerCase().indexOf(needle);
  if (matchIdx === -1) return truncateStart(cleaned, maxLen);

  const { start, end } = snapWindowBounds(cleaned, matchIdx, needle.length, maxLen);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < cleaned.length ? "…" : "";
  return `${prefix}${cleaned.slice(start, end).trim()}${suffix}`;
}

function hasWordBoundaryMatch(haystack: string, needle: string): boolean {
  let pos = 0;
  while (pos <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) return false;
    if (idx === 0 || isBoundaryChar(haystack[idx - 1])) return true;
    pos = idx + 1;
  }
  return false;
}

/** Deterministic relevance score: exact (100) > startsWith (85) > word boundary (70) > contains (50) > all tokens (30). */
export function scoreMatch(text: string | null | undefined, query: string): number {
  const haystack = (text ?? "").trim().toLowerCase();
  const needle = query.trim().toLowerCase();
  if (!haystack || !needle) return 0;

  if (haystack === needle) return 100;
  if (haystack.startsWith(needle)) return 85;
  if (hasWordBoundaryMatch(haystack, needle)) return 70;
  if (haystack.includes(needle)) return 50;

  const tokens = needle.split(/\s+/).filter(Boolean);
  if (tokens.length > 1 && tokens.every((token) => haystack.includes(token))) {
    return 30;
  }
  return 0;
}

function sourceWeight(source: SearchMatchSource): number {
  if (source === "title") return 30;
  if (source === "description") return 15;
  if (source === "comment") return 10;
  return 0;
}

function hitScore(hit: SearchHit, query: string): number {
  if (!query.trim()) return 0;
  const titleScore = scoreMatch(hit.title, query);
  const snippetScore = scoreMatch(hit.snippet, query);
  return titleScore * 2 + snippetScore + sourceWeight(hit.matchedIn);
}

function timestampMs(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** Returns a new array of hits sorted by relevance descending, then updatedAt descending. */
export function rankSearchHits(hits: readonly SearchHit[], query: string): SearchHit[] {
  return [...hits].sort((a, b) => {
    const scoreDiff = hitScore(b, query) - hitScore(a, query);
    if (scoreDiff !== 0) return scoreDiff;
    const timeDiff = timestampMs(b.updatedAt) - timestampMs(a.updatedAt);
    if (timeDiff !== 0) return timeDiff;
    return a.title.localeCompare(b.title);
  });
}

interface NavCommandSpec {
  id: string;
  label: string;
  path: string;
  keywords: string[];
  shortcut?: string;
  iconName: string;
}

const PROJECT_NAV_SPECS: readonly NavCommandSpec[] = [
  { id: "nav-board", label: "Board", path: "board", keywords: ["kanban", "columns", "cards", "status", "work"], shortcut: "g b", iconName: "KanbanSquare" },
  { id: "nav-backlog", label: "Backlog", path: "backlog", keywords: ["list", "items", "tree", "tasks", "epics", "issues"], shortcut: "g l", iconName: "ListTree" },
  { id: "nav-timeline", label: "Timeline", path: "timeline", keywords: ["gantt", "roadmap", "schedule", "dates", "milestones"], shortcut: "g t", iconName: "GanttChartSquare" },
  { id: "nav-sprints", label: "Sprints", path: "sprints", keywords: ["iterations", "cycles", "velocity", "dates"], shortcut: "g s", iconName: "CalendarRange" },
  { id: "nav-planning", label: "Planning", path: "planning", keywords: ["sprint planning", "capacity", "assign", "scope"], shortcut: "g p", iconName: "ListChecks" },
  { id: "nav-reports", label: "Reports", path: "reports", keywords: ["analytics", "burndown", "velocity", "charts", "metrics"], shortcut: "g r", iconName: "BarChart3" },
  { id: "nav-item-types", label: "Item types", path: "settings/nodes", keywords: ["node types", "fields", "schema", "custom", "settings"], shortcut: "g i", iconName: "Shapes" },
  { id: "nav-members", label: "Members", path: "settings/members", keywords: ["team", "people", "invite", "roles", "permissions", "settings"], shortcut: "g m", iconName: "Users" },
  { id: "nav-import-export", label: "Import & export", path: "settings/data", keywords: ["csv", "json", "markdown", "obsidian", "backup", "data", "settings"], iconName: "ArrowLeftRight" },
  { id: "nav-integrations", label: "Integrations", path: "settings/integrations", keywords: ["webhooks", "mcp", "obsidian", "vault", "api", "tokens", "settings"], iconName: "Plug" },
  { id: "nav-history", label: "History", path: "history", keywords: ["audit", "activity", "log", "changes", "events"], shortcut: "g h", iconName: "History" },
];

const WORKSPACE_NAV_COMMANDS: readonly PaletteCommand[] = [
  { id: "nav-all-projects", label: "All projects", href: "/projects", keywords: ["workspace", "switch", "home", "dashboard"], iconName: "Folder" },
  { id: "nav-account", label: "Account", href: "/profile", keywords: ["profile", "user", "tokens", "api keys", "notifications", "settings"], iconName: "User" },
];

/** Navigation commands for the current project and workspace. */
export function buildQuickCommands(projectId: string): PaletteCommand[] {
  const base = `/project/${encodeURIComponent(projectId)}`;
  const projectCommands: PaletteCommand[] = PROJECT_NAV_SPECS.map((spec) => ({
    id: spec.id,
    label: spec.label,
    href: `${base}/${spec.path}`,
    keywords: spec.keywords,
    shortcut: spec.shortcut,
    iconName: spec.iconName,
  }));
  return [...projectCommands, ...WORKSPACE_NAV_COMMANDS];
}

function commandScore(command: PaletteCommand, query: string): number {
  const labelScore = scoreMatch(command.label, query);
  const keywordScore = command.keywords.reduce(
    (best, kw) => Math.max(best, scoreMatch(kw, query)),
    0
  );
  if (labelScore === 0 && keywordScore === 0) return 0;
  return labelScore > 0 ? labelScore + 10 : keywordScore;
}

/** Filters and ranks palette commands against a search query. */
export function filterCommands(
  commands: readonly PaletteCommand[],
  query: string
): PaletteCommand[] {
  const clean = query.trim();
  if (!clean) return [...commands];

  return commands
    .map((command, index) => ({ command, index, score: commandScore(command, clean) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => (b.score - a.score) || (a.index - b.index))
    .map((entry) => entry.command);
}
