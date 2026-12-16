"use client";

import React, { useState } from "react";
import { CalendarDays, CheckSquare, Layers, ListTree, Lock, MessageSquare, Paperclip } from "lucide-react";
import { Avatar } from "../ui/Avatar";
import { PeerBadges } from "../realtime/PeerBadges";
import { IconRenderer } from "../IconPicker";
import { useProject } from "../ProjectContext";
import { countMarkdownChecklists } from "@/lib/markdown";
import { getOptionColor } from "@/lib/utils/colorUtils";
import { formatShortDate } from "@/lib/statusMeta";

import { Node } from "@/lib/types";

interface KanbanCardProps {
  task: Node;
  onClick: () => void;
  isDragging?: boolean;
  projectId?: string;
}

export function KanbanCard({ task, onClick, isDragging, projectId }: Readonly<KanbanCardProps>) {
  const { project } = useProject();
  const resolvedProjectId = projectId ?? project.id ?? task.type?.projectId;
  const isDone = task.status === "DONE";
  const coverUrl =
    task.coverAttachmentId && resolvedProjectId
      ? `/api/projects/${encodeURIComponent(resolvedProjectId)}/attachments/${encodeURIComponent(task.coverAttachmentId)}`
      : null;

  const cardStyle: React.CSSProperties | undefined = task.coverColor
    ? {
        background: `color-mix(in srgb, ${task.coverColor} 10%, var(--bg-panel))`,
        boxShadow: `inset 3px 0 0 ${task.coverColor}`,
      }
    : undefined;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onClick();
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={handleKeyDown}
      style={cardStyle}
      className={[
        "cursor-pointer overflow-hidden rounded-md border bg-panel shadow-sm transition-[border-color,box-shadow] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
        isDragging ? "border-accent shadow-lg" : "border-border hover:border-border-strong hover:shadow-md",
        isDone ? "opacity-70" : "",
      ].join(" ")}
    >
      {coverUrl && (
        <div className="h-28 w-full overflow-hidden border-b border-border/60 bg-hover">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={coverUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
        </div>
      )}

      <div className="p-3">
        <KanbanCardHeader task={task} />
        <p className={`text-sm font-medium leading-snug ${isDone ? "text-muted line-through decoration-faint" : "text-fg"}`}>
          {task.title}
        </p>
        <KanbanCardFooter task={task} isDone={isDone} />
      </div>
    </div>
  );
}

function KanbanCardHeader({ task }: Readonly<{ task: Node }>) {
  const parentNode = task.parentLinks?.[0]?.parentNode;
  const color = task.type?.color || "var(--accent)";

  return (
    <div className="mb-1.5 flex items-center gap-1.5 text-xs text-muted">
      <span style={{ color }} className="flex">
        <IconRenderer name={task.type?.icon || "Target"} size={13} />
      </span>
      <span className="truncate">{task.type?.name}</span>
      {parentNode && (
        <>
          <Layers size={11} className="ml-1 shrink-0 text-faint" />
          <span className="truncate text-faint">{parentNode.title}</span>
        </>
      )}
      <span className="ml-auto shrink-0">
        <PeerBadges nodeId={task.id} />
      </span>
    </div>
  );
}

function KanbanMetaBadges({
  attachmentCount,
  commentCount,
  assignee,
}: Readonly<{
  attachmentCount: number;
  commentCount: number;
  assignee: Node["assignee"];
}>) {
  return (
    <>
      {attachmentCount > 0 && (
        <span
          className="inline-flex items-center gap-1 text-xs text-faint"
          title={`${attachmentCount} attachment${attachmentCount === 1 ? "" : "s"}`}
        >
          <Paperclip size={11} /> {attachmentCount}
        </span>
      )}
      {commentCount > 0 && (
        <span className="inline-flex items-center gap-1 text-xs text-faint" title={`${commentCount} comments`}>
          <MessageSquare size={11} /> {commentCount}
        </span>
      )}
      {assignee && (
        <span className="ml-auto" title={`Assigned to ${assignee.name || assignee.email}`}>
          <Avatar src={assignee.image} name={assignee.name} size="xs" />
        </span>
      )}
    </>
  );
}

function KanbanProgressBadges({
  checklist,
  totalKids,
  doneKids,
}: Readonly<{
  checklist: { done: number; total: number };
  totalKids: number;
  doneKids: number;
}>) {
  const checklistDone = checklist.total > 0 && checklist.done === checklist.total;
  const kidsDone = totalKids > 0 && doneKids === totalKids;

  return (
    <>
      {checklist.total > 0 && (
        <span
          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs ${checklistDone ? "bg-success-soft text-success" : "bg-hover text-muted"}`}
          title={`Checklist: ${checklist.done} of ${checklist.total} done`}
        >
          <CheckSquare size={11} /> {checklist.done}/{checklist.total}
        </span>
      )}
      {totalKids > 0 && (
        <span
          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs ${kidsDone ? "bg-success-soft text-success" : "bg-hover text-muted"}`}
          title={`Subtasks: ${doneKids} of ${totalKids} done`}
        >
          <ListTree size={11} /> {doneKids}/{totalKids}
        </span>
      )}
    </>
  );
}

function KanbanCardFooter({ task, isDone }: Readonly<{ task: Node; isDone: boolean }>) {
  const [now] = useState(() => Date.now());
  const openBlockers = (task.blockedBy ?? []).filter((d) => d.blockingNode?.status !== "DONE");
  const isOverdue = !isDone && !!task.endDate && new Date(task.endDate).getTime() < now - 86_400_000;
  const pill = firstSelectPill(task);
  const checklist = countMarkdownChecklists(task.description);
  const childLinks = task.childLinks ?? [];
  const totalKids = childLinks.length;
  const doneKids = childLinks.filter((link) => link.childNode?.status === "DONE").length;
  const attachmentCount = task._count?.attachments ?? 0;
  const commentCount = task._count?.comments ?? 0;
  const hasFooter = Boolean(
    task.endDate ||
      pill ||
      openBlockers.length > 0 ||
      checklist.total > 0 ||
      totalKids > 0 ||
      task.assignee ||
      commentCount > 0 ||
      attachmentCount > 0
  );

  if (!hasFooter) return null;

  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
      {task.endDate && (
        <span
          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs ${isOverdue ? "bg-danger-soft text-danger" : "bg-hover text-muted"}`}
          suppressHydrationWarning
        >
          <CalendarDays size={11} /> {formatShortDate(task.endDate)}
        </span>
      )}
      {pill && (
        <span
          className="inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium"
          style={{ color: pill.color, background: `color-mix(in srgb, ${pill.color} 14%, transparent)` }}
        >
          {pill.value}
        </span>
      )}
      {openBlockers.length > 0 && (
        <span
          className="inline-flex items-center gap-1 rounded bg-warning-soft px-1.5 py-0.5 text-xs text-warning"
          title={`Blocked by: ${openBlockers.map((b) => b.blockingNode.title).join(", ")}`}
        >
          <Lock size={11} /> Blocked
        </span>
      )}
      <KanbanProgressBadges checklist={checklist} totalKids={totalKids} doneKids={doneKids} />
      <KanbanMetaBadges attachmentCount={attachmentCount} commentCount={commentCount} assignee={task.assignee} />
    </div>
  );
}

function optionColorFromList(options: unknown[] | null | undefined, value: string): string {
  const match = options?.find((opt) =>
    typeof opt === "string" ? opt === value : (opt as { value?: string })?.value === value
  );
  const customColor = match && typeof match !== "string" ? (match as { color?: string }).color : undefined;
  return customColor || getOptionColor(value);
}

/** The first SELECT custom field that has a value (e.g. Priority), as a coloured pill. */
function firstSelectPill(task: Node): { value: string; color: string } | null {
  const fields = task.type?.fields ?? [];
  const content = (task.content ?? {}) as Record<string, unknown>;
  for (const field of fields) {
    if (field.type !== "SELECT") continue;
    const value = content[field.name];
    if (typeof value !== "string" || !value) continue;
    return { value, color: optionColorFromList(field.options as unknown[] | null | undefined, value) };
  }
  return null;
}
