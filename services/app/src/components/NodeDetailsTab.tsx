"use client";

import React from "react";
import { FormField } from "./ui/FormField";
import { DependencyManager } from "./DependencyManager";
import { CustomFieldRenderer } from "./CustomFieldRenderer";
import { MarkdownEditor } from "./markdown/MarkdownEditor";
import { AttachmentsSection } from "./attachments/AttachmentsSection";
import { ObsidianNodeLink } from "./obsidian/ObsidianNodeLink";
import { Select } from "./ui/Select";
import { Input } from "./ui/Input";
import { assignNodeToSprint, updateNodeStatus, updateNode, addDependency, removeDependency } from "@/lib/actions";
import { useProject } from "./ProjectContext";
import { useToast } from "./ui/Toast";
import { statusMeta, STATUS_OPTIONS } from "@/lib/statusMeta";
import { Node, Sprint, NodeType } from "@/lib/types";

interface NodeDetailsTabProps {
  node: Node;
  nodeTypes: NodeType[];
  title: string;
  setTitle: (val: string) => void;
  description: string;
  setDescription: (val: string) => void;
  status: string;
  setStatus: (val: string) => void;
  sprintId: string | null;
  setSprintId: (val: string | null) => void;
  assigneeId: string | null;
  setAssigneeId: (val: string | null) => void;
  startDate: string;
  setStartDate: (val: string) => void;
  endDate: string;
  setEndDate: (val: string) => void;
  content: Record<string, unknown>;
  setContent: (val: (prev: Record<string, unknown>) => Record<string, unknown>) => void;
  sprints: Sprint[];
  allNodes: Node[];
  projectId: string;
  isReadOnly?: boolean;
  onNodeUpdated?: () => void;
}

function useNodeDetailActions(props: Readonly<NodeDetailsTabProps>) {
  const { node, projectId, isReadOnly, status, setStatus, sprintId, setSprintId, assigneeId, setAssigneeId, onNodeUpdated } = props;
  const { toast } = useToast();

  const onSprintChange = async (newId: string | null) => {
    if (isReadOnly) return;
    const prev = sprintId;
    setSprintId(newId);
    try {
      await assignNodeToSprint(projectId, node.id, newId);
    } catch {
      setSprintId(prev);
      toast({ kind: "error", message: "Could not update sprint" });
    }
    onNodeUpdated?.();
  };

  const onStatusChange = async (newStatus: string) => {
    if (isReadOnly) return;
    const prev = status;
    setStatus(newStatus);
    try {
      await updateNodeStatus(projectId, node.id, newStatus);
      toast({
        message: `Status → ${statusMeta(newStatus).label}`,
        action: {
          label: "Undo",
          onClick: async () => {
            await updateNodeStatus(projectId, node.id, prev);
            setStatus(prev);
            onNodeUpdated?.();
          },
        },
      });
    } catch {
      setStatus(prev);
      toast({ kind: "error", message: "Could not update status" });
    }
    onNodeUpdated?.();
  };

  const onAssigneeChange = async (newId: string | null) => {
    if (isReadOnly) return;
    const prev = assigneeId;
    setAssigneeId(newId);
    const result = await updateNode(projectId, node.id, { assigneeId: newId });
    if (result?.error) {
      toast({ kind: "error", message: result.error });
      setAssigneeId(prev);
    }
    onNodeUpdated?.();
  };

  const onAddDependency = async (id: string) => {
    if (isReadOnly || id === "none") return;
    const result = await addDependency(projectId, node.id, id);
    if (result?.error) toast({ kind: "error", message: result.error });
    onNodeUpdated?.();
  };

  const onRemoveDependency = async (id: string) => {
    if (isReadOnly) return;
    await removeDependency(projectId, id);
    onNodeUpdated?.();
  };

  return { onSprintChange, onStatusChange, onAssigneeChange, onAddDependency, onRemoveDependency };
}

export function NodeDetailsTab(props: Readonly<NodeDetailsTabProps>) {
  const {
    node, nodeTypes, title, setTitle, description, setDescription, status,
    sprintId, assigneeId, startDate, setStartDate, endDate, setEndDate,
    content, setContent, sprints, allNodes, projectId, isReadOnly, onNodeUpdated,
  } = props;
  const { project, members, currentUserId } = useProject();
  const actions = useNodeDetailActions(props);

  const isGanttEnabled = node.type?.boardConfig?.preferredView !== "KANBAN";
  const isSprintEligible = node.type?.isSprintEligible !== false;
  const assigneeOptions = [
    { value: "none", label: "Unassigned" },
    ...members.map((m) => ({
      value: m.id,
      label: m.isYou ? `${m.name || m.email} (you)` : (m.name || m.email || "Member"),
    })),
  ];
  const sprintOptions = React.useMemo(() => {
    const activeAndPlanned = sprints.filter((s) => s.status !== "COMPLETED" || s.id === sprintId);
    return [{ value: "none", label: "Backlog" }, ...activeAndPlanned.map((s) => ({ value: s.id, label: s.name }))];
  }, [sprints, sprintId]);
  const fields = nodeTypes.find((nt) => nt.id === node.type?.id)?.fields || node.type?.fields || [];

  return (
    <div className="flex flex-col gap-5">
      <div>
        <Input variant="seamless" className="!text-xl" value={title} onChange={(e) => !isReadOnly && setTitle(e.target.value)} placeholder="Untitled" disabled={isReadOnly} aria-label="Title" />
        <p className="mt-1 text-xs text-faint" suppressHydrationWarning>
          Created {new Date(node.createdAt).toLocaleDateString()} · Updated {new Date(node.updatedAt).toLocaleDateString()}
        </p>
      </div>

      <div className="grid gap-3" style={{ gridTemplateColumns: isSprintEligible ? "1fr 1fr" : "1fr" }}>
        <FormField label="Status">
          <Select options={STATUS_OPTIONS} value={status} onChange={actions.onStatusChange} disabled={isReadOnly} />
        </FormField>
        {isSprintEligible && (
          <FormField label="Sprint">
            <Select options={sprintOptions} value={sprintId || "none"} onChange={(val) => actions.onSprintChange(val === "none" ? null : val)} disabled={isReadOnly} />
          </FormField>
        )}
      </div>

      <FormField label="Assignee">
        <Select options={assigneeOptions} value={assigneeId || "none"} onChange={(val) => actions.onAssigneeChange(val === "none" ? null : val)} disabled={isReadOnly} />
        {!isReadOnly && assigneeId !== currentUserId && currentUserId && (
          <button type="button" onClick={() => actions.onAssigneeChange(currentUserId)} className="mt-1 text-xs text-accent hover:underline">Assign to me</button>
        )}
      </FormField>

      {isGanttEnabled && (
        <div className="grid grid-cols-2 gap-3">
          <FormField label="Start date"><Input type="date" value={startDate} onChange={(e) => !isReadOnly && setStartDate(e.target.value)} disabled={isReadOnly} /></FormField>
          <FormField label="End date"><Input type="date" value={endDate} min={startDate || undefined} onChange={(e) => !isReadOnly && setEndDate(e.target.value)} disabled={isReadOnly} /></FormField>
        </div>
      )}

      <FormField label="Description">
        <MarkdownEditor value={description} onChange={(val) => !isReadOnly && setDescription(val)} projectId={projectId} nodeId={node.id} placeholder="Add details in Markdown… paste or drop images and PDFs" disabled={isReadOnly} ariaLabel="Description" />
      </FormField>

      <CustomFieldRenderer fields={fields} content={content} projectId={projectId} nodeId={node.id} onChange={(name, val) => !isReadOnly && setContent((p) => ({ ...p, [name]: val }))} disabled={isReadOnly} />

      <AttachmentsSection projectId={projectId} nodeId={node.id} coverAttachmentId={node.coverAttachmentId ?? null} coverColor={node.coverColor ?? null} isReadOnly={isReadOnly} onCoverChange={() => onNodeUpdated?.()} />

      <ObsidianNodeLink projectId={projectId} projectName={project.name} node={node} vaultName={project.obsidianVault} isReadOnly={isReadOnly} onPathSaved={() => onNodeUpdated?.()} />

      <DependencyManager dependencies={node.blockedBy || []} allNodes={allNodes} currentNodeId={node.id} disabled={isReadOnly} onAdd={actions.onAddDependency} onRemove={actions.onRemoveDependency} />
    </div>
  );
}
