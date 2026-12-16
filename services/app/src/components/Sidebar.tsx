"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ArrowLeftRight,
  BarChart3,
  CalendarRange,
  ChevronsUpDown,
  GanttChartSquare,
  History,
  KanbanSquare,
  Keyboard,
  ListChecks,
  ListTree,
  LogOut,
  Palette,
  Pencil,
  Plug,
  Shapes,
  Users,
  X,
} from "lucide-react";

import { UserMenu } from "@/components/UserMenu";
import { archiveProject, unarchiveProject, removeMember, renameProject } from "@/lib/actions";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { IconRenderer } from "./IconPicker";
import { ProjectAppearanceModal } from "./projects/ProjectAppearanceModal";
import { ROLE_LABEL } from "@/lib/roles";
import { PresencePanel } from "./realtime/PresencePanel";
import { useProject } from "./ProjectContext";

export interface SidebarProject {
  readonly id: string;
  readonly name: string;
  readonly icon?: string | null;
  readonly iconAttachmentId?: string | null;
  readonly coverAttachmentId?: string | null;
  readonly accentColor?: string | null;
  readonly obsidianVault?: string | null;
}

interface SidebarProps {
  readonly project: SidebarProject | ({ readonly id: string; readonly name: string } & Record<string, unknown>);
  readonly isOpen?: boolean;
  readonly onClose?: () => void;
}

const LUCIDE_NAME_RE = /^[A-Z][A-Za-z0-9]*$/;

function optString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function normalizeSidebarProject(prop: SidebarProps["project"], ctx: SidebarProject): SidebarProject {
  return {
    id: prop.id || ctx.id,
    name: prop.name || ctx.name,
    icon: optString(prop.icon) ?? ctx.icon ?? null,
    iconAttachmentId: optString(prop.iconAttachmentId) ?? ctx.iconAttachmentId ?? null,
    coverAttachmentId: optString(prop.coverAttachmentId) ?? ctx.coverAttachmentId ?? null,
    accentColor: optString(prop.accentColor) ?? ctx.accentColor ?? null,
    obsidianVault: optString(prop.obsidianVault) ?? ctx.obsidianVault ?? null,
  };
}

export function Sidebar({ project, isOpen, onClose }: SidebarProps) {
  const pathname = usePathname();
  const { project: ctxProject, isArchived, isOwner, role, currentUserId } = useProject();
  const resolvedProject = normalizeSidebarProject(project, ctxProject);
  const base = `/project/${resolvedProject.id}`;

  const workItems = [
    { name: "Board", href: `${base}/board`, icon: KanbanSquare },
    { name: "Backlog", href: `${base}/backlog`, icon: ListTree },
    { name: "Timeline", href: `${base}/timeline`, icon: GanttChartSquare },
    { name: "Sprints", href: `${base}/sprints`, icon: CalendarRange },
    { name: "Planning", href: `${base}/planning`, icon: ListChecks },
    { name: "Reports", href: `${base}/reports`, icon: BarChart3 },
  ];
  const settingsItems = [
    { name: "Members", href: `${base}/settings/members`, icon: Users },
    { name: "Item types", href: `${base}/settings/nodes`, icon: Shapes },
    { name: "Import & export", href: `${base}/settings/data`, icon: ArrowLeftRight },
    { name: "Integrations", href: `${base}/settings/integrations`, icon: Plug },
    { name: "History", href: `${base}/history`, icon: History },
  ];

  return (
    <aside
      className={[
        "sidebar-planner z-[100] flex h-screen w-[var(--sidebar-width)] flex-col border-r border-border bg-sidebar",
        "max-lg:fixed max-lg:left-0 max-lg:top-0 max-lg:-translate-x-full max-lg:transition-transform max-lg:duration-200",
        isOpen ? "max-lg:translate-x-0 max-lg:shadow-lg" : "",
      ].join(" ")}
    >
      <div className="flex items-center gap-1 p-3 pb-2">
        <ProjectSwitcher
          project={resolvedProject}
          isArchived={isArchived}
          isOwner={isOwner}
          roleLabel={isOwner ? null : ROLE_LABEL[role]}
          currentUserId={currentUserId}
        />
        <button type="button" onClick={onClose} className="icon-button lg:hidden" aria-label="Close menu">
          <X size={18} />
        </button>
      </div>

      <nav className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-3 py-2" aria-label="Project">
        {workItems.map((item) => (
          <NavLink key={item.name} {...item} active={pathname === item.href} onNavigate={onClose} />
        ))}

        <p className="mb-1 mt-5 px-2.5 text-xs font-medium text-faint">Settings</p>
        {settingsItems.map((item) => (
          <NavLink key={item.name} {...item} active={pathname.startsWith(item.href)} onNavigate={onClose} />
        ))}
      </nav>

      <div className="border-t border-border pt-2">
        <PresencePanel />
      </div>

      <div className="border-t border-border p-2">
        <button
          type="button"
          onClick={() => window.dispatchEvent(new Event("qp:help"))}
          className="mb-1 flex h-7 w-full items-center gap-2 rounded-md px-2.5 text-xs text-faint transition-colors hover:bg-hover hover:text-fg"
        >
          <Keyboard size={13} /> Keyboard shortcuts <kbd className="ml-auto rounded border border-border-strong px-1 font-mono text-[10px]">?</kbd>
        </button>
        <UserMenu />
      </div>
    </aside>
  );
}

function NavLink({ name, href, icon: Icon, active, onNavigate }: Readonly<{
  name: string;
  href: string;
  icon: React.ComponentType<{ size?: number; strokeWidth?: number }>;
  active: boolean;
  onNavigate?: () => void;
}>) {
  return (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={[
        "flex h-8 items-center gap-2.5 rounded-md px-2.5 text-sm no-underline transition-colors",
        active ? "bg-active font-medium text-fg" : "text-muted hover:bg-hover hover:text-fg",
      ].join(" ")}
    >
      <Icon size={16} strokeWidth={active ? 2.25 : 1.75} />
      {name}
    </Link>
  );
}

function SwitcherIcon({ project }: Readonly<{ project: SidebarProject }>) {
  if (project.iconAttachmentId) {
    const src = `/api/projects/${encodeURIComponent(project.id)}/attachments/${encodeURIComponent(project.iconAttachmentId)}`;
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={src} alt="" className="h-7 w-7 shrink-0 rounded-md border border-border object-cover" />
    );
  }

  const customIcon = project.icon?.trim() || "";
  const isLucide = Boolean(customIcon && LUCIDE_NAME_RE.test(customIcon));
  const style = project.accentColor ? { background: project.accentColor, color: "#ffffff" } : undefined;

  return (
    <span
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-accent text-sm font-semibold text-accent-fg"
      style={style}
      aria-hidden
    >
      {isLucide ? (
        <IconRenderer name={customIcon} size={15} color="#ffffff" />
      ) : (
        customIcon || project.name.trim().charAt(0).toUpperCase() || "P"
      )}
    </span>
  );
}

function useOutsideClick(ref: React.RefObject<HTMLDivElement | null>, onOutside: () => void) {
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOutside();
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [onOutside, ref]);
}

function ProjectSwitcher({ project, isArchived, isOwner, roleLabel, currentUserId }: Readonly<{
  project: SidebarProject;
  isArchived: boolean;
  isOwner: boolean;
  roleLabel: string | null;
  currentUserId: string;
}>) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState<"none" | "appearance" | "rename" | "leave">("none");
  const ref = useRef<HTMLDivElement>(null);
  const router = useRouter();

  useOutsideClick(ref, () => setOpen(false));

  const toggleArchive = async () => {
    setBusy(true);
    try {
      if (isArchived) {
        await unarchiveProject(project.id);
        router.refresh();
      } else {
        await archiveProject(project.id);
        router.push("/projects");
      }
    } catch (error) {
      console.error("Failed to archive/unarchive project:", error);
    } finally {
      setBusy(false);
      setOpen(false);
    }
  };

  const openModal = (next: "appearance" | "rename" | "leave") => {
    setModal(next);
    setOpen(false);
  };

  return (
    <div ref={ref} className="relative min-w-0 flex-1">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 rounded-md p-1.5 text-left transition-colors hover:bg-hover"
      >
        <SwitcherIcon project={project} />
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-sm font-semibold text-fg">{project.name}</span>
          {isArchived ? (
            <span className="block text-xs text-danger">Archived · read-only</span>
          ) : roleLabel ? (
            <span className="block text-xs text-faint">{roleLabel}</span>
          ) : null}
        </span>
        <ChevronsUpDown size={14} className="shrink-0 text-faint" />
      </button>

      {open && (
        <ProjectSwitcherMenu
          isOwner={isOwner}
          isArchived={isArchived}
          busy={busy}
          onClose={() => setOpen(false)}
          onOpenAppearance={() => openModal("appearance")}
          onOpenRename={() => openModal("rename")}
          onToggleArchive={toggleArchive}
          onOpenLeave={() => openModal("leave")}
        />
      )}

      {modal === "appearance" && (
        <ProjectAppearanceModal isOpen onClose={() => setModal("none")} project={project} />
      )}
      {modal === "rename" && (
        <RenameProjectModal isOpen onClose={() => setModal("none")} projectId={project.id} initialName={project.name} />
      )}
      {modal === "leave" && (
        <LeaveProjectModal
          isOpen
          onClose={() => setModal("none")}
          projectId={project.id}
          projectName={project.name}
          currentUserId={currentUserId}
        />
      )}
    </div>
  );
}

function ProjectSwitcherMenu({
  isOwner,
  isArchived,
  busy,
  onClose,
  onOpenAppearance,
  onOpenRename,
  onToggleArchive,
  onOpenLeave,
}: Readonly<{
  isOwner: boolean;
  isArchived: boolean;
  busy: boolean;
  onClose: () => void;
  onOpenAppearance: () => void;
  onOpenRename: () => void;
  onToggleArchive: () => void;
  onOpenLeave: () => void;
}>) {
  return (
    <div role="menu" className="absolute left-0 right-0 top-full z-50 mt-1 animate-pop-in rounded-lg border border-border bg-panel p-1 shadow-lg">
      <Link href="/projects" role="menuitem" className="flex h-8 items-center rounded-md px-2.5 text-sm text-fg no-underline hover:bg-hover" onClick={onClose}>
        All projects
      </Link>
      <div className="my-1 h-px bg-border" />
      {isOwner ? (
        <>
          <button type="button" role="menuitem" onClick={onOpenAppearance} className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-sm hover:bg-hover">
            <Palette size={14} /> Appearance
          </button>
          <button type="button" role="menuitem" onClick={onOpenRename} className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-sm hover:bg-hover">
            <Pencil size={14} /> Rename project
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={onToggleArchive}
            disabled={busy}
            className={`flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-sm hover:bg-hover disabled:opacity-50 ${isArchived ? "text-fg" : "text-danger"}`}
          >
            {isArchived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
            {isArchived ? "Restore project" : "Archive project"}
          </button>
        </>
      ) : (
        <button type="button" role="menuitem" onClick={onOpenLeave} disabled={busy} className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-sm text-danger hover:bg-hover disabled:opacity-50">
          <LogOut size={14} /> Leave project
        </button>
      )}
    </div>
  );
}

function RenameProjectModal({
  isOpen,
  onClose,
  projectId,
  initialName,
}: Readonly<{ isOpen: boolean; onClose: () => void; projectId: string; initialName: string }>) {
  const router = useRouter();
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const saveName = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    const result = await renameProject(projectId, name);
    setBusy(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    onClose();
    router.refresh();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Rename project"
      maxWidth="420px"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="rename-project-form" loading={busy}>Save</Button>
        </div>
      }
    >
      <form id="rename-project-form" onSubmit={saveName} className="pt-2">
        <label htmlFor="project-name" className="sr-only">Project name</label>
        <input id="project-name" autoFocus className="input-planner" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
        {error && <p className="mt-2 text-sm text-danger" role="alert">{error}</p>}
      </form>
    </Modal>
  );
}

function LeaveProjectModal({
  isOpen,
  onClose,
  projectId,
  projectName,
  currentUserId,
}: Readonly<{ isOpen: boolean; onClose: () => void; projectId: string; projectName: string; currentUserId: string }>) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const confirmLeave = async () => {
    setBusy(true);
    setError("");
    const result = await removeMember(projectId, currentUserId);
    setBusy(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    onClose();
    router.push("/projects");
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Leave project"
      maxWidth="420px"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="button" variant="danger" onClick={confirmLeave} loading={busy}>Leave project</Button>
        </div>
      }
    >
      <p className="pt-1 text-sm text-muted">
        Leave &ldquo;{projectName}&rdquo;? You&apos;ll lose access until someone invites you again.
      </p>
      {error && <p className="mt-2 text-sm text-danger" role="alert">{error}</p>}
    </Modal>
  );
}
