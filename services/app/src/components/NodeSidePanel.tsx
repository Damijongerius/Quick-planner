"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import { X, Archive, ArchiveRestore, MessageSquare, Trash2, Bell, BellOff } from "lucide-react";
import { updateNode, getNode, archiveNode, deleteNode, undoDelete, isWatching, setWatching, markNodeNotificationsRead } from "@/lib/actions";
import { useToast } from "./ui/Toast";
import { useRealtime, NOTIFICATIONS_CHANGED } from "./realtime/RealtimeProvider";
import { PeerBadges } from "./realtime/PeerBadges";
import { Avatar } from "./ui/Avatar";
import { dirtyKeys, mergeRemote, type Conflict, type Fields } from "@/lib/mergeRemote";
import { ActivityTab } from "./ActivityTab";
import { IconRenderer } from "./IconPicker";
import { Button } from "./ui/Button";
import { Modal } from "./ui/Modal";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { SegmentedControl } from "./ui/SegmentedControl";
import { NodeDetailsTab } from "./NodeDetailsTab";
import { useProject } from "./ProjectContext";
import { Node, Sprint, NodeType } from "@/lib/types";

type ConflictWithAuthor = Conflict & { by: string };
type SavingStatus = "idle" | "saving" | "saved" | "error";

interface NodeSidePanelProps {
  projectId: string;
  node: Node;
  isOpen?: boolean;
  onClose: () => void;
  sprints: Sprint[];
  allNodes: Node[];
  nodeTypes: NodeType[];
  onNodeUpdated?: () => void;
}

function toDay(value: string | Date | null | undefined): string {
  return value ? new Date(value).toISOString().split("T")[0] : "";
}

function nodeToFields(n: Node): Fields {
  return {
    title: n.title || "",
    description: n.description || "",
    startDate: toDay(n.startDate),
    endDate: toDay(n.endDate),
    content: (n.content as Record<string, unknown>) || {},
  };
}

function buildActiveChildrenMap(nodesList: Node[]): Map<string, Node[]> {
  const childrenByParent = new Map<string, Node[]>();
  for (const n of nodesList) {
    if (n.isArchived) continue;
    for (const pl of n.parentLinks ?? []) {
      const parentId = pl.parentNode?.id;
      if (!parentId) continue;
      const siblings = childrenByParent.get(parentId);
      if (siblings) siblings.push(n);
      else childrenByParent.set(parentId, [n]);
    }
  }
  return childrenByParent;
}

function getRecursiveActiveChildren(nodeId: string, nodesList: Node[]): Node[] {
  if (!nodesList) return [];
  const childrenByParent = buildActiveChildrenMap(nodesList);
  const visited = new Set<string>([nodeId]);
  const descendants: Node[] = [];
  const queue = [nodeId];

  while (queue.length > 0) {
    const currentId = queue.shift();
    if (!currentId) continue;
    for (const child of childrenByParent.get(currentId) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      descendants.push(child);
      queue.push(child.id);
    }
  }
  return descendants;
}

function useNodeWatching(projectId: string, nodeId: string) {
  const { toast } = useToast();
  const [watching, setWatchingState] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void isWatching(projectId, nodeId)
      .then((w) => { if (!cancelled) setWatchingState(w); })
      .catch(() => { /* watching badge is best-effort on initial open */ });
    void markNodeNotificationsRead(projectId, nodeId)
      .then(() => window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED)))
      .catch(() => { /* clearing unread indicator is non-blocking */ });
    return () => { cancelled = true; };
  }, [projectId, nodeId]);

  const toggleWatching = useCallback(async () => {
    const next = !watching;
    setWatchingState(next);
    try {
      await setWatching(projectId, nodeId, next);
      toast({ message: next ? "You’ll be notified about changes to this item" : "You’ve stopped following this item" });
    } catch {
      setWatchingState((prev) => !prev);
    }
  }, [watching, projectId, nodeId, toast]);

  return { watching, toggleWatching };
}

function useNodeAutosave(params: {
  projectId: string;
  nodeId: string;
  loadedFor: string;
  isReadOnly: boolean;
  fields: Fields;
  conflictsCount: number;
  baselineRef: React.MutableRefObject<Fields>;
  setEditing: (on: boolean) => void;
  onNodeUpdated?: () => void;
}) {
  const { projectId, nodeId, loadedFor, isReadOnly, fields, conflictsCount, baselineRef, setEditing, onNodeUpdated } = params;
  const [savingStatus, setSavingStatus] = useState<SavingStatus>("idle");
  const [saveError, setSaveError] = useState("");
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetStatusTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSaveRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    if (isReadOnly || loadedFor !== nodeId) return;
    if (dirtyKeys(baselineRef.current, fields).length === 0) {
      pendingSaveRef.current = null;
      setEditing(false);
      return;
    }
    setEditing(true);
    // A teammate changed something I'm also editing: hold my save until I choose, never overwrite silently.
    if (conflictsCount > 0) {
      setSavingStatus("idle");
      return;
    }

    setSavingStatus("saving");
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    const save = async () => {
      pendingSaveRef.current = null;
      try {
        const result = await updateNode(projectId, nodeId, {
          title: fields.title,
          description: fields.description,
          content: fields.content,
          startDate: fields.startDate || null,
          endDate: fields.endDate || null,
        });
        if (result?.error) {
          setSaveError(result.error);
          setSavingStatus("error");
          return;
        }
        baselineRef.current = fields;
        setSaveError("");
        setSavingStatus("saved");
        onNodeUpdated?.();
        if (resetStatusTimeoutRef.current) clearTimeout(resetStatusTimeoutRef.current);
        resetStatusTimeoutRef.current = setTimeout(() => setSavingStatus("idle"), 2000);
      } catch (error) {
        console.error("Autosave failed", error);
        setSaveError("");
        setSavingStatus("error");
      }
    };
    pendingSaveRef.current = save;
    saveTimeoutRef.current = setTimeout(save, 500);

    return () => {
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    };
  }, [fields, projectId, nodeId, loadedFor, conflictsCount, isReadOnly, baselineRef, setEditing, onNodeUpdated]);

  // Closing the panel (or switching nodes) within the debounce window must not drop the edit.
  useEffect(() => () => {
    if (pendingSaveRef.current) void pendingSaveRef.current();
    if (resetStatusTimeoutRef.current) clearTimeout(resetStatusTimeoutRef.current);
  }, []);

  return { savingStatus, saveError };
}

function useNodeRemoteSync(params: {
  projectId: string;
  nodeId: string;
  nodeIsArchived: boolean;
  currentUserId: string;
  baselineRef: React.MutableRefObject<Fields>;
  latestRef: React.MutableRefObject<Fields>;
  applyLocalFields: (fields: Fields) => void;
  applyServerMeta: (fresh: Node) => void;
  setCommentCount: React.Dispatch<React.SetStateAction<number>>;
  setConflicts: React.Dispatch<React.SetStateAction<ConflictWithAuthor[]>>;
  setRemoteRemoved: React.Dispatch<React.SetStateAction<string | null>>;
  onNodeUpdated?: () => void;
}) {
  const { subscribe } = useRealtime();
  const {
    projectId,
    nodeId,
    nodeIsArchived,
    currentUserId,
    baselineRef,
    latestRef,
    applyLocalFields,
    applyServerMeta,
    setCommentCount,
    setConflicts,
    setRemoteRemoved,
    onNodeUpdated,
  } = params;

  useEffect(
    () =>
      subscribe((event) => {
        if (event.nodeId !== nodeId && !event.resync) return;
        if (event.scope === "comments") {
          void getNode(projectId, nodeId)
            .then((n) => { if (n) setCommentCount(n._count?.comments ?? 0); })
            .catch(() => { /* comment badge refresh is non-critical */ });
          return;
        }
        if (event.by === currentUserId) return;
        void (async () => {
          let fresh: Node | null = null;
          try {
            fresh = await getNode(projectId, nodeId);
          } catch {
            return;
          }
          if (!fresh) {
            setRemoteRemoved(event.by);
            return;
          }

          const merged = mergeRemote(baselineRef.current, latestRef.current, nodeToFields(fresh));
          baselineRef.current = merged.baseline;
          applyLocalFields(merged.local);
          setConflicts((prev) => [
            ...prev.filter((c) => !merged.conflicts.some((n) => n.key === c.key)),
            ...merged.conflicts.map((c) => ({ ...c, by: event.by })),
          ]);
          applyServerMeta(fresh);
          if (fresh.isArchived !== nodeIsArchived) onNodeUpdated?.();
        })();
      }),
    [subscribe, currentUserId, projectId, nodeId, nodeIsArchived, baselineRef, latestRef, applyLocalFields, applyServerMeta, setCommentCount, setConflicts, setRemoteRemoved, onNodeUpdated],
  );
}

function useNodePresenceEditing(nodeId: string) {
  const { setPresence } = useRealtime();
  const editingRef = useRef(false);
  const editTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setPresence({ viewing: nodeId, editing: null });
    return () => setPresence({ viewing: null, editing: null });
  }, [nodeId, setPresence]);

  useEffect(() => () => {
    if (editTimer.current) clearTimeout(editTimer.current);
  }, []);

  return useCallback(
    (on: boolean) => {
      if (editTimer.current) {
        clearTimeout(editTimer.current);
        editTimer.current = null;
      }
      if (on) {
        if (!editingRef.current) {
          editingRef.current = true;
          setPresence({ editing: nodeId });
        }
      } else if (editingRef.current) {
        // linger briefly so "Sam is editing" doesn't flicker between keystrokes
        editTimer.current = setTimeout(() => {
          editingRef.current = false;
          setPresence({ editing: null });
        }, 2500);
      }
    },
    [nodeId, setPresence],
  );
}

function NodeSidePanelHeader({
  node,
  savingStatus,
  saveError,
  watching,
  onToggleWatching,
  onClose,
}: Readonly<{
  node: Node;
  savingStatus: SavingStatus;
  saveError: string;
  watching: boolean;
  onToggleWatching: () => void;
  onClose: () => void;
}>) {
  const typeColor = node.type?.color || "var(--accent)";

  return (
    <header className="flex items-center gap-2 border-b border-border px-4 py-2.5">
      <span
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
        style={{ color: typeColor, background: `color-mix(in srgb, ${typeColor} 14%, transparent)` }}
      >
        <IconRenderer name={node.type?.icon || "Target"} size={14} />
      </span>
      <span className="text-sm font-medium">{node.type?.name}</span>
      {node.isArchived && <span className="badge-archived">Archived</span>}
      <PeerBadges nodeId={node.id} max={3} />
      <span className="ml-auto text-xs text-faint" aria-live="polite">
        {savingStatus === "saving" && "Saving…"}
        {savingStatus === "saved" && "Saved"}
        {savingStatus === "error" && (
          <span className="text-danger" title={saveError}>
            {saveError || "Couldn’t save. Check your connection."}
          </span>
        )}
      </span>
      <button
        type="button"
        onClick={onToggleWatching}
        className="icon-button"
        aria-pressed={watching}
        aria-label={watching ? "Stop following this item" : "Follow this item"}
        title={watching ? "Following — click to stop" : "Follow to get notified"}
      >
        {watching ? <Bell size={15} className="text-accent" /> : <BellOff size={15} />}
      </button>
      <button type="button" onClick={onClose} className="icon-button" aria-label="Close panel">
        <X size={16} />
      </button>
    </header>
  );
}

function NodeRealtimeBanners({
  nodeId,
  removedBy,
  conflicts,
  nameOf,
  onResolveConflict,
}: Readonly<{
  nodeId: string;
  removedBy: string | null;
  conflicts: ConflictWithAuthor[];
  nameOf: (userId: string) => string;
  onResolveConflict: (key: string, choice: "mine" | "theirs") => void;
}>) {
  const { peersFor } = useRealtime();
  const editingPeers = peersFor(nodeId).filter((p) => p.editing === nodeId);

  return (
    <>
      {removedBy && (
        <div role="alert" className="mb-4 rounded-md border border-danger/30 bg-danger-soft p-3 text-sm text-danger">
          <strong>{nameOf(removedBy)}</strong> deleted this item. Close the panel to continue.
        </div>
      )}
      {!removedBy && editingPeers.length > 0 && (
        <div role="status" className="mb-4 flex items-center gap-2 rounded-md border border-border bg-hover px-3 py-2 text-sm text-muted">
          {editingPeers.map((p) => <Avatar key={p.userId} src={p.image} name={p.name} size="xs" />)}
          {editingPeers.map((p) => p.name ?? "Someone").join(", ")} {editingPeers.length > 1 ? "are" : "is"} editing this item right now.
        </div>
      )}
      {conflicts.length > 0 && (
        <div role="alert" className="mb-4 flex flex-col gap-3 rounded-md border border-warning/40 bg-warning-soft p-3 text-sm">
          <p className="font-medium text-warning">Someone changed what you&apos;re editing</p>
          <p className="text-xs text-muted">Your changes are paused until you choose, so nothing is overwritten.</p>
          {conflicts.map((c) => (
            <div key={c.key} className="rounded-md bg-panel p-2.5">
              <p className="text-xs text-muted">
                <strong className="text-fg">{nameOf(c.by)}</strong> changed <strong className="text-fg">{c.label}</strong>
              </p>
              <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-xs">
                <span className="text-faint">Theirs: </span>{c.theirs || "(empty)"}
              </p>
              <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap break-words text-xs">
                <span className="text-faint">Yours: </span>{c.mine || "(empty)"}
              </p>
              <div className="mt-2 flex gap-2">
                <Button type="button" size="sm" variant="secondary" onClick={() => onResolveConflict(c.key, "theirs")}>Use theirs</Button>
                <Button type="button" size="sm" onClick={() => onResolveConflict(c.key, "mine")}>Keep mine</Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function useNodeFormState(
  projectId: string,
  node: Node,
  isReadOnly: boolean,
  currentUserId: string,
  scrollAreaRef: React.RefObject<HTMLDivElement | null>,
  onNodeUpdated?: () => void,
) {
  const [title, setTitle] = useState(node.title || "");
  const [description, setDescription] = useState(node.description || "");
  const [startDate, setStartDate] = useState(toDay(node.startDate));
  const [endDate, setEndDate] = useState(toDay(node.endDate));
  const [content, setContent] = useState<Record<string, unknown>>((node.content as Record<string, unknown>) || {});
  const [sprintId, setSprintId] = useState<string | null>(node.sprintId || null);
  const [assigneeId, setAssigneeId] = useState<string | null>(node.assigneeId || null);
  const [status, setStatus] = useState(node.status || "TODO");
  const [commentCount, setCommentCount] = useState(node._count?.comments ?? 0);
  const [loadedFor, setLoadedFor] = useState(node.id);
  const [conflicts, setConflicts] = useState<ConflictWithAuthor[]>([]);
  const [removedBy, setRemoteRemoved] = useState<string | null>(null);

  const baselineRef = useRef<Fields>(nodeToFields(node));
  const latestRef = useRef<Fields>(nodeToFields(node));
  const fields = React.useMemo<Fields>(() => ({ title, description, startDate, endDate, content }), [title, description, startDate, endDate, content]);
  useEffect(() => { latestRef.current = fields; }, [fields]);

  const applyLocalFields = useCallback((next: Fields) => {
    setTitle(next.title);
    setDescription(next.description);
    setStartDate(next.startDate);
    setEndDate(next.endDate);
    setContent(next.content);
  }, []);

  const applyServerMeta = useCallback((fresh: Node) => {
    setStatus(fresh.status || "TODO");
    setSprintId(fresh.sprintId || null);
    setAssigneeId(fresh.assigneeId || null);
  }, []);

  useEffect(() => {
    const initial = nodeToFields(node);
    baselineRef.current = initial;
    applyLocalFields(initial);
    applyServerMeta(node);
    setCommentCount(node._count?.comments ?? 0);
    setConflicts([]);
    setRemoteRemoved(null);
    setLoadedFor(node.id);
    if (scrollAreaRef.current) scrollAreaRef.current.scrollTop = 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id]);

  const setEditing = useNodePresenceEditing(node.id);
  const { savingStatus, saveError } = useNodeAutosave({
    projectId,
    nodeId: node.id,
    loadedFor,
    isReadOnly,
    fields,
    conflictsCount: conflicts.length,
    baselineRef,
    setEditing,
    onNodeUpdated,
  });

  useNodeRemoteSync({
    projectId,
    nodeId: node.id,
    nodeIsArchived: !!node.isArchived,
    currentUserId,
    baselineRef,
    latestRef,
    applyLocalFields,
    applyServerMeta,
    setCommentCount,
    setConflicts,
    setRemoteRemoved,
    onNodeUpdated,
  });

  const resolveConflict = useCallback((conflictKey: string, choice: "mine" | "theirs") => {
    const conflict = conflicts.find((c) => c.key === conflictKey);
    if (!conflict) return;
    if (choice === "theirs") {
      if (conflictKey.startsWith("content:")) setContent((prev) => ({ ...prev, [conflictKey.slice(8)]: conflict.theirs }));
      else if (conflictKey === "title") setTitle(conflict.theirs);
      else if (conflictKey === "description") setDescription(conflict.theirs);
      else if (conflictKey === "startDate") setStartDate(conflict.theirs);
      else if (conflictKey === "endDate") setEndDate(conflict.theirs);
    }
    setConflicts((prev) => prev.filter((c) => c.key !== conflictKey));
  }, [conflicts]);

  return {
    title, setTitle,
    description, setDescription,
    startDate, setStartDate,
    endDate, setEndDate,
    content, setContent,
    sprintId, setSprintId,
    assigneeId, setAssigneeId,
    status, setStatus,
    commentCount, setCommentCount,
    savingStatus, saveError,
    conflicts, removedBy,
    resolveConflict,
  };
}

function useNodeLifecycleActions(params: {
  projectId: string;
  node: Node;
  allNodes: Node[];
  onClose: () => void;
  onNodeUpdated?: () => void;
}) {
  const { projectId, node, allNodes, onClose, onNodeUpdated } = params;
  const { toast } = useToast();
  const [isArchiveConfirmOpen, setIsArchiveConfirmOpen] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const doArchiveToggle = async () => {
    try {
      if (node.isArchived) {
        await archiveNode(projectId, node.id, false);
        toast({ message: `Restored “${node.title}”`, action: { label: "Undo", onClick: async () => { await archiveNode(projectId, node.id, true); onNodeUpdated?.(); } } });
        onNodeUpdated?.();
        onClose();
      } else if (getRecursiveActiveChildren(node.id, allNodes).length > 0) {
        setIsArchiveConfirmOpen(true);
      } else {
        await archiveNode(projectId, node.id, true);
        toast({ message: `Archived “${node.title}”`, action: { label: "Undo", onClick: async () => { await archiveNode(projectId, node.id, false); onNodeUpdated?.(); } } });
        onNodeUpdated?.();
        onClose();
      }
    } catch (error) {
      console.error("Archive failed", error);
      toast({ kind: "error", message: "Could not update this item." });
    }
  };

  const archiveWith = (withChildren: boolean) => async () => {
    setIsArchiving(true);
    try {
      await archiveNode(projectId, node.id, true, withChildren);
      onNodeUpdated?.();
      setIsArchiveConfirmOpen(false);
      onClose();
    } catch (error) {
      console.error("Archive failed", error);
      toast({ kind: "error", message: "Could not archive this item." });
    } finally {
      setIsArchiving(false);
    }
  };

  const confirmDelete = async () => {
    setIsDeleting(true);
    try {
      const { undoId } = await deleteNode(projectId, node.id);
      toast({
        message: `Deleted “${node.title}”`,
        durationMs: 10_000,
        action: undoId
          ? {
              label: "Undo",
              onClick: async () => {
                const r = await undoDelete(projectId, undoId);
                if (r.error) toast({ kind: "error", message: r.error });
                onNodeUpdated?.();
              },
            }
          : undefined,
      });
      setIsDeleteConfirmOpen(false);
      onNodeUpdated?.();
      onClose();
    } catch (error) {
      console.error("Delete failed", error);
      toast({ kind: "error", message: "Could not delete this item." });
    } finally {
      setIsDeleting(false);
    }
  };

  return {
    isArchiveConfirmOpen,
    setIsArchiveConfirmOpen,
    isArchiving,
    isDeleteConfirmOpen,
    setIsDeleteConfirmOpen,
    isDeleting,
    doArchiveToggle,
    archiveWith,
    confirmDelete,
  };
}

export function NodeSidePanel({
  projectId,
  node,
  onClose,
  sprints,
  allNodes,
  nodeTypes,
  onNodeUpdated,
}: Readonly<NodeSidePanelProps>) {
  const { isReadOnly, isArchived, members, currentUserId } = useProject();
  const [activeTab, setActiveTab] = useState<"details" | "activity">("details");
  const scrollAreaRef = useRef<HTMLDivElement>(null);

  const form = useNodeFormState(projectId, node, isReadOnly, currentUserId, scrollAreaRef, onNodeUpdated);
  const { watching, toggleWatching } = useNodeWatching(projectId, node.id);
  const lifecycle = useNodeLifecycleActions({ projectId, node, allNodes, onClose, onNodeUpdated });

  const nameOf = useCallback(
    (userId: string) => {
      const m = members.find((x) => x.id === userId.replace(/^api:/, ""));
      return m ? m.name || m.email || "A teammate" : "A teammate";
    },
    [members],
  );

  if (!node) return null;

  return (
    <div className="flex h-full max-h-[inherit] flex-col overflow-hidden rounded-lg border border-border bg-panel shadow-md">
      <NodeSidePanelHeader
        node={node}
        savingStatus={form.savingStatus}
        saveError={form.saveError}
        watching={watching}
        onToggleWatching={toggleWatching}
        onClose={onClose}
      />

      <div className="border-b border-border px-4 py-2">
        <SegmentedControl
          layoutId="side-panel-tabs"
          options={[
            { id: "details", label: "Details" },
            { id: "activity", label: form.commentCount > 0 ? `Activity · ${form.commentCount}` : "Activity", icon: <MessageSquare size={13} /> },
          ]}
          value={activeTab}
          onChange={(id) => setActiveTab(id as "details" | "activity")}
        />
      </div>

      <div ref={scrollAreaRef} className="flex-1 overflow-y-auto p-4">
        <NodeRealtimeBanners
          nodeId={node.id}
          removedBy={form.removedBy}
          conflicts={form.conflicts}
          nameOf={nameOf}
          onResolveConflict={form.resolveConflict}
        />
        {activeTab === "details" ? (
          <NodeDetailsTab
            node={node}
            nodeTypes={nodeTypes}
            title={form.title}
            setTitle={form.setTitle}
            description={form.description}
            setDescription={form.setDescription}
            status={form.status}
            setStatus={form.setStatus}
            sprintId={form.sprintId}
            setSprintId={form.setSprintId}
            assigneeId={form.assigneeId}
            setAssigneeId={form.setAssigneeId}
            startDate={form.startDate}
            setStartDate={form.setStartDate}
            endDate={form.endDate}
            setEndDate={form.setEndDate}
            content={form.content}
            setContent={form.setContent}
            sprints={sprints}
            allNodes={allNodes}
            projectId={projectId}
            onNodeUpdated={onNodeUpdated}
            isReadOnly={isReadOnly}
          />
        ) : (
          <ActivityTab projectId={projectId} nodeId={node.id} canComment={!isArchived} onCountChange={form.setCommentCount} />
        )}
      </div>

      {!isReadOnly && (
        <footer className="flex items-center justify-between border-t border-border px-4 py-2.5">
          <Button type="button" variant="ghost" size="sm" onClick={lifecycle.doArchiveToggle} icon={node.isArchived ? <ArchiveRestore size={14} /> : <Archive size={14} />}>
            {node.isArchived ? "Restore item" : "Archive item"}
          </Button>
          <Button type="button" variant="ghost" size="sm" className="hover:!text-danger" onClick={() => lifecycle.setIsDeleteConfirmOpen(true)} icon={<Trash2 size={14} />}>
            Delete
          </Button>
        </footer>
      )}

      <Modal
        isOpen={lifecycle.isArchiveConfirmOpen}
        onClose={() => lifecycle.setIsArchiveConfirmOpen(false)}
        title="Archive child items too?"
        subtitle="This item has active children."
        footer={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => lifecycle.setIsArchiveConfirmOpen(false)} disabled={lifecycle.isArchiving}>Cancel</Button>
            <Button type="button" variant="secondary" loading={lifecycle.isArchiving} onClick={lifecycle.archiveWith(false)}>Archive item only</Button>
            <Button type="button" variant="danger" loading={lifecycle.isArchiving} onClick={lifecycle.archiveWith(true)}>Archive all</Button>
          </div>
        }
      >
        <p className="text-sm leading-relaxed text-muted">
          Children can be archived along with this item, or stay active — they will then appear in the backlog without this parent.
        </p>
      </Modal>

      <ConfirmDialog
        isOpen={lifecycle.isDeleteConfirmOpen}
        title={`Delete “${node.title}”?`}
        message="Its comments are removed too and child items become top-level. You can undo this for a few minutes."
        confirmLabel="Delete"
        variant="danger"
        loading={lifecycle.isDeleting}
        onConfirm={lifecycle.confirmDelete}
        onCancel={() => lifecycle.setIsDeleteConfirmOpen(false)}
      />
    </div>
  );
}
