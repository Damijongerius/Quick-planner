"use client";

import { Menu, Search, ShieldAlert } from "lucide-react";
import { OPEN_PALETTE_EVENT } from "./CommandPalette";
import { useProject } from "./ProjectContext";

interface TopAppBarProps {
  readonly projectId: string;
  readonly onMenuClick?: () => void;
}

/** Mobile menu trigger, global search button, and read-only banner. */
export function TopAppBar({ onMenuClick }: Readonly<TopAppBarProps>) {
  const { project, isReadOnly, isArchived } = useProject();

  return (
    <>
      <header className="sticky top-0 z-40 flex h-12 items-center gap-2 border-b border-border bg-bg px-3 lg:px-6">
        <button type="button" onClick={onMenuClick} className="icon-button lg:hidden" aria-label="Open menu">
          <Menu size={18} />
        </button>
        <span className="truncate text-sm font-semibold lg:hidden">{project.name}</span>

        <button
          type="button"
          onClick={() => window.dispatchEvent(new Event(OPEN_PALETTE_EVENT))}
          aria-label="Search workspace and commands"
          className="ml-auto flex h-8 items-center gap-2 rounded-lg border border-border bg-panel px-2.5 text-xs text-muted shadow-sm transition-colors hover:border-border-strong hover:bg-hover hover:text-fg sm:w-56"
        >
          <Search size={13} className="shrink-0 text-faint" />
          <span className="truncate">Search…</span>
          <kbd className="ml-auto hidden rounded border border-border-strong bg-hover px-1.5 py-0.5 font-mono text-[10px] text-faint sm:inline-block">
            Ctrl K
          </kbd>
        </button>
      </header>

      {isReadOnly && (
        <div role="status" className="flex items-center gap-2 border-b border-border bg-danger-soft px-6 py-2 text-sm text-danger">
          <ShieldAlert size={14} />
          {isArchived
            ? "This project is archived and read-only. The owner can restore it from the project menu."
            : "You have view-only access to this project. You can still read everything and leave comments."}
        </div>
      )}
    </>
  );
}
