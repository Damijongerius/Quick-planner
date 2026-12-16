"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus } from "lucide-react";
import { createNode, updateNode } from "@/lib/actions/nodes";
import { getNodeTypes } from "@/lib/actions/nodeTypes";
import { getSprints } from "@/lib/actions/sprints";
import { STATUS_OPTIONS } from "@/lib/statusMeta";
import type { NodeType, Sprint } from "@/lib/types";
import { useProject } from "./ProjectContext";
import { Button } from "./ui/Button";
import { Modal } from "./ui/Modal";
import { useToast } from "./ui/Toast";

export const OPEN_QUICK_CREATE_EVENT = "qp:quick-create";

interface QuickCreateEventDetail {
  title?: string;
}

interface QuickCreateMeta {
  loading: boolean;
  nodeTypes: NodeType[];
  sprints: Sprint[];
  loadError: string | null;
}

function useQuickCreateMeta(projectId: string): QuickCreateMeta {
  const [meta, setMeta] = useState<QuickCreateMeta>({
    loading: true,
    nodeTypes: [],
    sprints: [],
    loadError: null,
  });

  useEffect(() => {
    let cancelled = false;
    Promise.all([getNodeTypes(projectId), getSprints(projectId)])
      .then(([nodeTypes, allSprints]) => {
        if (cancelled) return;
        const sprints = allSprints.filter(
          (sprint) => sprint.status === "ACTIVE" || sprint.status === "PLANNED"
        );
        setMeta({ loading: false, nodeTypes, sprints, loadError: null });
      })
      .catch(() => {
        if (cancelled) return;
        setMeta({
          loading: false,
          nodeTypes: [],
          sprints: [],
          loadError: "Could not load item types and sprints. Please try again.",
        });
      });

    return () => {
      cancelled = true;
    };
  }, [projectId]);

  return meta;
}

interface QuickCreateSelectRowProps {
  readonly nodeTypes: readonly NodeType[];
  readonly sprints: readonly Sprint[];
  readonly typeId: string;
  readonly status: string;
  readonly sprintId: string;
  readonly disabled: boolean;
  readonly onTypeChange: (value: string) => void;
  readonly onStatusChange: (value: string) => void;
  readonly onSprintChange: (value: string) => void;
}

function QuickCreateSelectRow({
  nodeTypes,
  sprints,
  typeId,
  status,
  sprintId,
  disabled,
  onTypeChange,
  onStatusChange,
  onSprintChange,
}: QuickCreateSelectRowProps) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <div>
        <label htmlFor="quick-create-type" className="mb-1 block text-xs font-medium text-muted">
          Item type
        </label>
        <select
          id="quick-create-type"
          value={typeId}
          onChange={(e) => onTypeChange(e.target.value)}
          disabled={disabled || nodeTypes.length === 0}
          className="input-planner"
        >
          {nodeTypes.length === 0 ? (
            <option value="">No types available</option>
          ) : (
            nodeTypes.map((type) => (
              <option key={type.id} value={type.id}>
                {type.name}
              </option>
            ))
          )}
        </select>
      </div>

      <div>
        <label htmlFor="quick-create-status" className="mb-1 block text-xs font-medium text-muted">
          Status
        </label>
        <select
          id="quick-create-status"
          value={status}
          onChange={(e) => onStatusChange(e.target.value)}
          disabled={disabled}
          className="input-planner"
        >
          {STATUS_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor="quick-create-sprint" className="mb-1 block text-xs font-medium text-muted">
          Sprint
        </label>
        <select
          id="quick-create-sprint"
          value={sprintId}
          onChange={(e) => onSprintChange(e.target.value)}
          disabled={disabled}
          className="input-planner"
        >
          <option value="">Backlog</option>
          {sprints.map((sprint) => (
            <option key={sprint.id} value={sprint.id}>
              {sprint.status === "ACTIVE" ? `${sprint.name} (Active)` : sprint.name}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

interface SubmitQuickCreateArgs {
  projectId: string;
  nodeTypeId: string;
  title: string;
  sprintId: string;
  status: string;
  description: string;
}

async function submitQuickCreate({
  projectId,
  nodeTypeId,
  title,
  sprintId,
  status,
  description,
}: SubmitQuickCreateArgs): Promise<{ id: string; title: string; descError?: string }> {
  const created = await createNode(
    projectId,
    null,
    nodeTypeId,
    title,
    {},
    sprintId || null,
    status
  );
  const trimmedDesc = description.trim();
  if (!trimmedDesc) {
    return { id: created.id, title: created.title };
  }
  const res = await updateNode(projectId, created.id, { description: trimmedDesc });
  return { id: created.id, title: created.title, descError: res.error };
}

interface UseQuickCreateSubmitArgs {
  projectId: string;
  title: string;
  typeId: string;
  sprintId: string;
  status: string;
  description: string;
  titleRef: React.RefObject<HTMLInputElement | null>;
  onClose: () => void;
}

function useQuickCreateSubmit({
  projectId,
  title,
  typeId,
  sprintId,
  status,
  description,
  titleRef,
  onClose,
}: UseQuickCreateSubmitArgs) {
  const router = useRouter();
  const { toast } = useToast();
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setSubmitError("Please enter a title.");
      titleRef.current?.focus();
      return;
    }
    if (!typeId) {
      setSubmitError("Create at least one item type in Settings before adding items.");
      return;
    }

    setSubmitting(true);
    setSubmitError(null);

    try {
      const created = await submitQuickCreate({
        projectId,
        nodeTypeId: typeId,
        title: trimmedTitle,
        sprintId,
        status,
        description,
      });
      const itemHref = `/project/${encodeURIComponent(projectId)}/backlog?nodeId=${encodeURIComponent(created.id)}`;
      toast({
        message: created.descError
          ? `Created “${created.title}” (description not saved: ${created.descError})`
          : `Created “${created.title}”`,
        kind: created.descError ? "info" : "success",
        action: { label: "Open item", onClick: () => router.push(itemHref) },
      });
      router.refresh();
      onClose();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Could not create item. Please try again.");
      setSubmitting(false);
    }
  };

  return { submitting, submitError, handleSubmit };
}

interface QuickCreateFormProps {
  readonly projectId: string;
  readonly initialTitle: string;
  readonly onClose: () => void;
}

function QuickCreateForm({ projectId, initialTitle, onClose }: QuickCreateFormProps) {
  const meta = useQuickCreateMeta(projectId);
  const titleRef = useRef<HTMLInputElement>(null);

  const [title, setTitle] = useState(initialTitle);
  const [selectedTypeId, setSelectedTypeId] = useState<string | null>(null);
  const [status, setStatus] = useState("TODO");
  const [selectedSprintId, setSelectedSprintId] = useState<string | null>(null);
  const [description, setDescription] = useState("");

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  const activeSprint = meta.sprints.find((sprint) => sprint.status === "ACTIVE");
  const effectiveTypeId = selectedTypeId ?? meta.nodeTypes[0]?.id ?? "";
  const effectiveSprintId = selectedSprintId ?? (activeSprint ? activeSprint.id : "");

  const { submitting, submitError, handleSubmit } = useQuickCreateSubmit({
    projectId,
    title,
    typeId: effectiveTypeId,
    sprintId: effectiveSprintId,
    status,
    description,
    titleRef,
    onClose,
  });

  return (
    <QuickCreateFormFields
      titleRef={titleRef}
      meta={meta}
      title={title}
      typeId={effectiveTypeId}
      status={status}
      sprintId={effectiveSprintId}
      description={description}
      submitting={submitting}
      errorBanner={submitError || meta.loadError}
      onTitleChange={setTitle}
      onTypeChange={setSelectedTypeId}
      onStatusChange={setStatus}
      onSprintChange={setSelectedSprintId}
      onDescriptionChange={setDescription}
      onClose={onClose}
      onSubmit={handleSubmit}
    />
  );
}

interface QuickCreateFormFieldsProps {
  readonly titleRef: React.RefObject<HTMLInputElement | null>;
  readonly meta: QuickCreateMeta;
  readonly title: string;
  readonly typeId: string;
  readonly status: string;
  readonly sprintId: string;
  readonly description: string;
  readonly submitting: boolean;
  readonly errorBanner: string | null;
  readonly onTitleChange: (value: string) => void;
  readonly onTypeChange: (value: string) => void;
  readonly onStatusChange: (value: string) => void;
  readonly onSprintChange: (value: string) => void;
  readonly onDescriptionChange: (value: string) => void;
  readonly onClose: () => void;
  readonly onSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
}

function QuickCreateFormFields(props: QuickCreateFormFieldsProps) {
  const {
    titleRef, meta, title, typeId, status, sprintId, description, submitting, errorBanner,
    onTitleChange, onTypeChange, onStatusChange, onSprintChange, onDescriptionChange, onClose, onSubmit,
  } = props;

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      {errorBanner && (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-xs text-danger">
          {errorBanner}
        </p>
      )}
      <div>
        <label htmlFor="quick-create-title" className="mb-1 block text-xs font-medium text-muted">
          Title
        </label>
        <input
          id="quick-create-title"
          ref={titleRef}
          type="text"
          required
          maxLength={200}
          value={title}
          onChange={(e) => onTitleChange(e.target.value)}
          disabled={submitting}
          placeholder="What needs to be done?"
          className="input-planner"
        />
      </div>
      {meta.loading ? (
        <div className="flex items-center gap-2 rounded-md border border-border bg-bg px-3 py-2.5 text-xs text-muted">
          <Loader2 size={14} className="animate-spin text-accent" />
          Loading item types and sprints…
        </div>
      ) : (
        <QuickCreateSelectRow
          nodeTypes={meta.nodeTypes}
          sprints={meta.sprints}
          typeId={typeId}
          status={status}
          sprintId={sprintId}
          disabled={submitting}
          onTypeChange={onTypeChange}
          onStatusChange={onStatusChange}
          onSprintChange={onSprintChange}
        />
      )}
      <div>
        <label htmlFor="quick-create-description" className="mb-1 block text-xs font-medium text-muted">
          Description <span className="text-faint">(optional Markdown)</span>
        </label>
        <textarea
          id="quick-create-description"
          rows={3}
          value={description}
          onChange={(e) => onDescriptionChange(e.target.value)}
          disabled={submitting}
          placeholder="Add notes or a checklist (- [ ] First step)…"
          className="input-planner resize-y"
        />
      </div>
      <div className="flex items-center justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" onClick={onClose} disabled={submitting}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          loading={submitting}
          disabled={meta.loading || !typeId || !title.trim()}
          icon={<Plus size={14} />}
        >
          Create item
        </Button>
      </div>
    </form>
  );
}

/** Global Quick-Create dialog triggered via the C shortcut or the Command Palette. */
export function QuickCreateModal({ projectId }: Readonly<{ projectId: string }>) {
  const { isReadOnly } = useProject();
  const [openState, setOpenState] = useState<{
    open: boolean;
    initialTitle: string;
    instanceKey: number;
  }>({ open: false, initialTitle: "", instanceKey: 0 });

  const handleClose = useCallback(() => {
    setOpenState((prev) => (prev.open ? { ...prev, open: false } : prev));
  }, []);

  useEffect(() => {
    const onOpen = (event: Event) => {
      if (isReadOnly) return;
      const custom = event as CustomEvent<QuickCreateEventDetail | undefined>;
      const initialTitle = typeof custom.detail?.title === "string" ? custom.detail.title : "";
      setOpenState((prev) => ({
        open: true,
        initialTitle,
        instanceKey: prev.instanceKey + 1,
      }));
    };

    window.addEventListener(OPEN_QUICK_CREATE_EVENT, onOpen);
    return () => {
      window.removeEventListener(OPEN_QUICK_CREATE_EVENT, onOpen);
    };
  }, [isReadOnly]);

  if (!openState.open || isReadOnly) return null;

  return (
    <Modal
      isOpen={openState.open}
      onClose={handleClose}
      title="Quick-create item"
      subtitle="Add a new item from anywhere in the project."
      maxWidth="520px"
    >
      <QuickCreateForm
        key={openState.instanceKey}
        projectId={projectId}
        initialTitle={openState.initialTitle}
        onClose={handleClose}
      />
    </Modal>
  );
}
