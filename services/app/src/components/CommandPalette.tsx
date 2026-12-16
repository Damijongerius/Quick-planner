"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BookOpen, CornerDownLeft, Loader2, Search, X } from "lucide-react";
import { searchWorkspace } from "@/lib/actions/search";
import {
  COPY_MCP_ACTION_ID,
  COPY_MCP_COMMAND,
  buildQuickCommands,
  filterCommands,
  type PaletteCommand,
  type ProjectHit,
  type SearchHit,
  type WorkspaceSearchResult,
} from "@/lib/search";
import { buildObsidianOpenUri } from "@/lib/obsidian/uri";
import { IconRenderer } from "./IconPicker";
import { useProject } from "./ProjectContext";
import { OPEN_QUICK_CREATE_EVENT } from "./QuickCreateModal";
import { useToast } from "./ui/Toast";

export const OPEN_PALETTE_EVENT = "qp:palette";

const QUICK_CREATE_ACTION_ID = "quick-create-item";
const SEARCH_DEBOUNCE_MS = 180;
const EMPTY_RESULTS: WorkspaceSearchResult = { items: [], projects: [] };
const LUCIDE_NAME_RE = /^[A-Z][A-Za-z0-9]*$/;

type PaletteEntry =
  | { kind: "item"; id: string; item: SearchHit }
  | { kind: "command"; id: string; command: PaletteCommand }
  | { kind: "project"; id: string; project: ProjectHit };

function launchObsidianUri(uri: string): void {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol !== "obsidian:") return;
    window.location.assign(parsed.toString());
  } catch {
    // Ignore malformed URI strings.
  }
}

function usePaletteTrigger(
  open: boolean,
  onToggle: () => void,
  onOpen: () => void,
  onClose: () => void
) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        onToggle();
        return;
      }
      if (open && e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(OPEN_PALETTE_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(OPEN_PALETTE_EVENT, onOpen);
    };
  }, [open, onToggle, onOpen, onClose]);
}

interface SearchState {
  settledKey: string;
  result: WorkspaceSearchResult;
  error: string | null;
}

function useWorkspaceSearch(projectId: string, query: string, open: boolean, openEpoch: number) {
  const requestKey = open ? `${projectId}\0${openEpoch}\0${query}` : "";
  const [state, setState] = useState<SearchState>({
    settledKey: "",
    result: EMPTY_RESULTS,
    error: null,
  });

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const delay = query.trim() ? SEARCH_DEBOUNCE_MS : 0;

    const timer = setTimeout(() => {
      searchWorkspace(projectId, query)
        .then((next) => {
          if (cancelled) return;
          setState({ settledKey: requestKey, result: next, error: null });
        })
        .catch(() => {
          if (cancelled) return;
          setState((prev) => ({
            settledKey: requestKey,
            result: prev.result,
            error: "Could not load search results. Please try again.",
          }));
        });
    }, delay);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [projectId, query, open, requestKey]);

  const loading = open && state.settledKey !== requestKey;
  const error = state.settledKey === requestKey ? state.error : null;
  return { result: state.result, loading, error };
}

function useActivateEntry(projectId: string, query: string, closePalette: () => void) {
  const router = useRouter();
  const { toast } = useToast();

  const copyMcpUrl = useCallback(async () => {
    const url = `${window.location.origin}/api/mcp`;
    try {
      await navigator.clipboard.writeText(url);
      toast({ message: `Copied MCP endpoint: ${url}`, kind: "success" });
    } catch {
      toast({ message: `MCP endpoint: ${url}`, kind: "info" });
    }
  }, [toast]);

  return useCallback(
    (entry: PaletteEntry) => {
      closePalette();
      if (entry.kind === "item") {
        router.push(
          `/project/${encodeURIComponent(projectId)}/backlog?nodeId=${encodeURIComponent(entry.item.id)}`
        );
        return;
      }
      if (entry.kind === "project") {
        router.push(`/project/${encodeURIComponent(entry.project.id)}/board`);
        return;
      }
      if (entry.command.actionId === QUICK_CREATE_ACTION_ID) {
        window.dispatchEvent(
          new CustomEvent(OPEN_QUICK_CREATE_EVENT, { detail: { title: query.trim() } })
        );
        return;
      }
      if (entry.command.actionId === COPY_MCP_ACTION_ID) {
        void copyMcpUrl();
        return;
      }
      if (entry.command.href) {
        router.push(entry.command.href);
      }
    },
    [closePalette, copyMcpUrl, projectId, query, router]
  );
}

function StatusBadge({ status }: Readonly<{ status: string }>) {
  const config =
    status === "DONE"
      ? { label: "Done", cls: "bg-success-soft text-success" }
      : status === "IN_PROGRESS"
        ? { label: "In progress", cls: "bg-info-soft text-info" }
        : { label: "To do", cls: "bg-hover text-muted" };

  return (
    <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${config.cls}`}>
      {config.label}
    </span>
  );
}

function ItemRow({
  item,
  index,
  isSelected,
  obsidianVault,
  onSelect,
  onHover,
}: Readonly<{
  item: SearchHit;
  index: number;
  isSelected: boolean;
  obsidianVault: string;
  onSelect: () => void;
  onHover: () => void;
}>) {
  const obsidianUri =
    obsidianVault && item.obsidianPath
      ? buildObsidianOpenUri(obsidianVault, item.obsidianPath)
      : null;

  return (
    <div
      id={`palette-opt-${index}`}
      role="option"
      aria-selected={isSelected}
      data-palette-index={index}
      onMouseEnter={onHover}
      className={`flex items-center gap-1 rounded-lg transition-colors ${isSelected ? "bg-accent-soft text-fg" : "text-fg hover:bg-hover"}`}
    >
      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-start gap-2.5 px-2.5 py-2 text-left"
      >
        <span
          className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md"
          style={{
            background: `color-mix(in srgb, ${item.nodeTypeColor} 14%, transparent)`,
          }}
        >
          <IconRenderer name={item.nodeTypeIcon} size={13} color={item.nodeTypeColor} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-sm font-medium text-fg">{item.title}</span>
            <StatusBadge status={item.status} />
          </span>
          {item.snippet && (
            <span className="mt-0.5 block truncate text-xs text-muted">
              {item.matchedIn === "comment" ? `Comment · ${item.snippet}` : item.snippet}
            </span>
          )}
        </span>
      </button>

      {obsidianUri && (
        <button
          type="button"
          onClick={() => launchObsidianUri(obsidianUri)}
          title="Open note in Obsidian"
          aria-label={`Open ${item.title} in Obsidian`}
          className="mr-1.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-panel hover:text-accent"
        >
          <BookOpen size={14} />
        </button>
      )}
    </div>
  );
}

function CommandRow({
  command,
  index,
  isSelected,
  onSelect,
  onHover,
}: Readonly<{
  command: PaletteCommand;
  index: number;
  isSelected: boolean;
  onSelect: () => void;
  onHover: () => void;
}>) {
  return (
    <div
      id={`palette-opt-${index}`}
      role="option"
      aria-selected={isSelected}
      data-palette-index={index}
      onMouseEnter={onHover}
      className={`rounded-lg transition-colors ${isSelected ? "bg-accent-soft text-fg" : "text-fg hover:bg-hover"}`}
    >
      <button
        type="button"
        onClick={onSelect}
        className="flex w-full items-center gap-2.5 px-2.5 py-2 text-left"
      >
        <span className="flex h-5 w-5 shrink-0 items-center justify-center text-muted">
          <IconRenderer name={command.iconName} size={14} />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm text-fg">{command.label}</span>
        {command.shortcut && (
          <kbd className="shrink-0 rounded border border-border-strong bg-bg px-1.5 py-0.5 font-mono text-[10px] text-faint">
            {command.shortcut}
          </kbd>
        )}
      </button>
    </div>
  );
}

function ProjectAvatar({ project }: Readonly<{ project: ProjectHit }>) {
  const customIcon = project.icon?.trim() ?? "";
  const isLucide = Boolean(customIcon && LUCIDE_NAME_RE.test(customIcon));
  const style = project.accentColor
    ? { background: project.accentColor, color: "#ffffff" }
    : undefined;

  return (
    <span
      className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-accent text-[11px] font-semibold text-accent-fg"
      style={style}
      aria-hidden
    >
      {isLucide ? (
        <IconRenderer name={customIcon} size={12} color="#ffffff" />
      ) : (
        customIcon || project.name.trim().charAt(0).toUpperCase() || "P"
      )}
    </span>
  );
}

function ProjectRow({
  project,
  isCurrent,
  index,
  isSelected,
  onSelect,
  onHover,
}: Readonly<{
  project: ProjectHit;
  isCurrent: boolean;
  index: number;
  isSelected: boolean;
  onSelect: () => void;
  onHover: () => void;
}>) {
  return (
    <div
      id={`palette-opt-${index}`}
      role="option"
      aria-selected={isSelected}
      data-palette-index={index}
      onMouseEnter={onHover}
      className={`rounded-lg transition-colors ${isSelected ? "bg-accent-soft text-fg" : "text-fg hover:bg-hover"}`}
    >
      <button
        type="button"
        onClick={onSelect}
        className="flex w-full items-center gap-2.5 px-2.5 py-2 text-left"
      >
        <ProjectAvatar project={project} />
        <span className="min-w-0 flex-1 truncate text-sm text-fg">{project.name}</span>
        {isCurrent && (
          <span className="shrink-0 rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent">
            Current
          </span>
        )}
        {project.isArchived && (
          <span className="shrink-0 rounded-full bg-danger-soft px-1.5 py-0.5 text-[10px] font-medium text-danger">
            Archived
          </span>
        )}
      </button>
    </div>
  );
}

function PaletteSection({
  title,
  children,
}: Readonly<{ title: string; children: React.ReactNode }>) {
  return (
    <div className="py-1.5">
      <p className="px-2.5 pb-1 text-[11px] font-medium text-faint">{title}</p>
      <div className="flex flex-col gap-0.5">{children}</div>
    </div>
  );
}

function PaletteSearchInput({
  inputRef,
  query,
  loading,
  safeIndex,
  onChange,
  onClear,
  onKeyDown,
}: Readonly<{
  inputRef: React.RefObject<HTMLInputElement | null>;
  query: string;
  loading: boolean;
  safeIndex: number;
  onChange: (next: string) => void;
  onClear: () => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}>) {
  return (
    <div className="flex items-center gap-2.5 border-b border-border px-3.5 py-2.5">
      {loading ? (
        <Loader2 size={16} className="shrink-0 animate-spin text-accent" />
      ) : (
        <Search size={16} className="shrink-0 text-faint" />
      )}
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Search items, descriptions, comments, pages, or projects…"
        aria-label="Search workspace and commands"
        aria-controls="command-palette-list"
        aria-activedescendant={safeIndex >= 0 ? `palette-opt-${safeIndex}` : undefined}
        className="min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-faint"
      />
      {query && (
        <button
          type="button"
          onClick={onClear}
          aria-label="Clear search"
          className="flex h-6 w-6 items-center justify-center rounded text-faint hover:bg-hover hover:text-fg"
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}

interface PaletteResultsListProps {
  readonly listRef: React.RefObject<HTMLDivElement | null>;
  readonly projectId: string;
  readonly obsidianVault: string;
  readonly query: string;
  readonly loading: boolean;
  readonly error: string | null;
  readonly items: readonly SearchHit[];
  readonly commands: readonly PaletteCommand[];
  readonly projects: readonly ProjectHit[];
  readonly entries: readonly PaletteEntry[];
  readonly safeIndex: number;
  readonly onHover: (idx: number) => void;
  readonly onActivate: (entry: PaletteEntry) => void;
}

function PaletteResultsList(props: PaletteResultsListProps) {
  const { listRef, projectId, obsidianVault, query, loading, error, items, commands, projects, entries, safeIndex, onHover, onActivate } = props;
  const commandsOffset = items.length;
  const projectsOffset = commandsOffset + commands.length;

  return (
    <div id="command-palette-list" ref={listRef} role="listbox" aria-label="Search results" className="max-h-[60vh] overflow-y-auto px-2 py-1">
      {error && (
        <p role="alert" className="mx-1.5 my-2 rounded-md bg-danger-soft px-3 py-2 text-xs text-danger">
          {error}
        </p>
      )}
      {items.length > 0 && (
        <PaletteSection title={query.trim() ? "Items" : "Recent items"}>
          {items.map((item, idx) => (
            <ItemRow key={item.id} item={item} index={idx} isSelected={idx === safeIndex} obsidianVault={obsidianVault} onHover={() => onHover(idx)} onSelect={() => onActivate(entries[idx])} />
          ))}
        </PaletteSection>
      )}
      {commands.length > 0 && (
        <PaletteSection title="Pages & Actions">
          {commands.map((command, idx) => {
            const flatIndex = commandsOffset + idx;
            return <CommandRow key={command.id} command={command} index={flatIndex} isSelected={flatIndex === safeIndex} onHover={() => onHover(flatIndex)} onSelect={() => onActivate(entries[flatIndex])} />;
          })}
        </PaletteSection>
      )}
      {projects.length > 0 && (
        <PaletteSection title="Switch Project">
          {projects.map((proj, idx) => {
            const flatIndex = projectsOffset + idx;
            return <ProjectRow key={proj.id} project={proj} isCurrent={proj.id === projectId} index={flatIndex} isSelected={flatIndex === safeIndex} onHover={() => onHover(flatIndex)} onSelect={() => onActivate(entries[flatIndex])} />;
          })}
        </PaletteSection>
      )}
      {!loading && entries.length === 0 && (
        <p className="py-10 text-center text-sm text-muted">No matching items, commands, or projects.</p>
      )}
    </div>
  );
}

function PaletteFooter() {
  return (
    <div className="flex items-center justify-between border-t border-border bg-bg/60 px-3.5 py-2 text-[11px] text-faint">
      <div className="flex items-center gap-3">
        <span className="flex items-center gap-1">
          <kbd className="rounded border border-border-strong bg-panel px-1 font-mono text-[10px]">↑</kbd>
          <kbd className="rounded border border-border-strong bg-panel px-1 font-mono text-[10px]">↓</kbd>
          Navigate
        </span>
        <span className="flex items-center gap-1">
          <kbd className="inline-flex items-center rounded border border-border-strong bg-panel px-1 font-mono text-[10px]">
            <CornerDownLeft size={10} />
          </kbd>
          Open
        </span>
      </div>
      <span className="flex items-center gap-1">
        <kbd className="rounded border border-border-strong bg-panel px-1 font-mono text-[10px]">Esc</kbd>
        Close
      </span>
    </div>
  );
}

interface PaletteNavOptions {
  readonly open: boolean;
  readonly query: string;
  readonly entries: readonly PaletteEntry[];
  readonly inputRef: React.RefObject<HTMLInputElement | null>;
  readonly listRef: React.RefObject<HTMLDivElement | null>;
  readonly activateEntry: (entry: PaletteEntry) => void;
}

function usePaletteNavigation({
  open,
  query,
  entries,
  inputRef,
  listRef,
  activateEntry,
}: PaletteNavOptions) {
  const navKey = `${query}\0${entries.length}`;
  const [selection, setSelection] = useState<{ key: string; index: number }>({ key: navKey, index: 0 });
  const activeIndex = selection.key === navKey ? selection.index : 0;
  const safeIndex = entries.length === 0 ? -1 : Math.min(activeIndex, entries.length - 1);

  const setActiveIndex = useCallback(
    (next: number | ((prev: number) => number)) => {
      setSelection((prev) => {
        const base = prev.key === navKey ? prev.index : 0;
        const index = typeof next === "function" ? next(base) : next;
        return { key: navKey, index };
      });
    },
    [navKey]
  );

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open, inputRef]);

  useEffect(() => {
    if (!open || safeIndex < 0) return;
    listRef.current?.querySelector<HTMLElement>(`[data-palette-index="${safeIndex}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, safeIndex, listRef]);

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" && entries.length > 0) {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % entries.length);
    } else if (e.key === "ArrowUp" && entries.length > 0) {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + entries.length) % entries.length);
    } else if (e.key === "Enter" && safeIndex >= 0) {
      e.preventDefault();
      activateEntry(entries[safeIndex]);
    }
  };

  return { safeIndex, setActiveIndex, handleInputKeyDown };
}

function buildCreateCommand(query: string): PaletteCommand {
  const trimmed = query.trim();
  return {
    id: "action-quick-create",
    label: trimmed ? `Create “${trimmed}”…` : "Create new item…",
    actionId: QUICK_CREATE_ACTION_ID,
    keywords: ["create", "new", "add", "item", "task"],
    shortcut: "C",
    iconName: "Plus",
  };
}

/** Global Ctrl/Cmd+K command palette and workspace search across items, comments, pages, and projects. */
export function CommandPalette({ projectId }: Readonly<{ projectId: string }>) {
  const { project, isReadOnly } = useProject();
  const [openState, setOpenState] = useState({ open: false, epoch: 0 });
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const open = openState.open;

  const openPalette = useCallback(() => {
    setQuery("");
    setOpenState((prev) => ({ open: true, epoch: prev.epoch + 1 }));
  }, []);
  const closePalette = useCallback(() => {
    setOpenState((prev) => (prev.open ? { ...prev, open: false } : prev));
  }, []);
  const togglePalette = useCallback(() => {
    if (open) closePalette();
    else openPalette();
  }, [open, closePalette, openPalette]);

  usePaletteTrigger(open, togglePalette, openPalette, closePalette);
  const { result, loading, error } = useWorkspaceSearch(projectId, query, open, openState.epoch);
  const activateEntry = useActivateEntry(projectId, query, closePalette);

  const allCommands = useMemo(() => [...buildQuickCommands(projectId), COPY_MCP_COMMAND], [projectId]);
  const filteredCommands = useMemo(() => {
    const matched = filterCommands(allCommands, query);
    return isReadOnly ? matched : [buildCreateCommand(query), ...matched];
  }, [allCommands, query, isReadOnly]);
  const entries = useMemo<PaletteEntry[]>(
    () => [
      ...result.items.map((item): PaletteEntry => ({ kind: "item", id: `i-${item.id}`, item })),
      ...filteredCommands.map((command): PaletteEntry => ({ kind: "command", id: `c-${command.id}`, command })),
      ...result.projects.map((proj): PaletteEntry => ({ kind: "project", id: `p-${proj.id}`, project: proj })),
    ],
    [result.items, filteredCommands, result.projects]
  );

  const { safeIndex, setActiveIndex, handleInputKeyDown } = usePaletteNavigation({
    open, query, entries, inputRef, listRef, activateEntry,
  });

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[400] flex items-start justify-center px-3 pt-[12vh]">
      <button type="button" tabIndex={-1} aria-label="Close command palette" onClick={closePalette} className="fixed inset-0 cursor-default bg-black/50 backdrop-blur-[2px]" />
      <div role="dialog" aria-modal="true" aria-label="Command palette" className="relative z-10 flex w-full max-w-xl animate-pop-in flex-col overflow-hidden rounded-xl border border-border-strong bg-panel shadow-lg">
        <PaletteSearchInput
          inputRef={inputRef}
          query={query}
          loading={loading}
          safeIndex={safeIndex}
          onChange={setQuery}
          onClear={() => { setQuery(""); inputRef.current?.focus(); }}
          onKeyDown={handleInputKeyDown}
        />
        <PaletteResultsList
          listRef={listRef}
          projectId={projectId}
          obsidianVault={project.obsidianVault?.trim() ?? ""}
          query={query}
          loading={loading}
          error={error}
          items={result.items}
          commands={filteredCommands}
          projects={result.projects}
          entries={entries}
          safeIndex={safeIndex}
          onHover={setActiveIndex}
          onActivate={activateEntry}
        />
        <PaletteFooter />
      </div>
    </div>
  );
}
