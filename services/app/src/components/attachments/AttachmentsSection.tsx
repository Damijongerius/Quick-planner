"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Download, FileText, Image as ImageIcon, Paperclip, Trash2, Upload } from "lucide-react";
import { deleteAttachmentAction, listNodeAttachments } from "@/lib/actions/attachments";
import { updateNode } from "@/lib/actions/nodes";
import type { Attachment } from "@/lib/types";
import { AttachmentLightbox } from "./AttachmentLightbox";

export interface AttachmentsSectionProps {
  readonly projectId: string;
  readonly nodeId: string;
  readonly coverAttachmentId?: string | null;
  readonly coverColor?: string | null;
  readonly isReadOnly?: boolean;
  readonly onCoverChange?: (next: { coverAttachmentId?: string | null; coverColor?: string | null }) => void;
  readonly onCountChange?: (count: number) => void;
}

const CARD_TINT_SWATCHES = [
  "#3b82f6",
  "#8b5cf6",
  "#ec4899",
  "#ef4444",
  "#f59e0b",
  "#10b981",
  "#06b6d4",
  "#64748b",
] as const;

const ACCEPTED_TYPES = "image/png,image/jpeg,image/gif,image/webp,application/pdf";

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function uploadSingleFile(projectId: string, nodeId: string, file: File): Promise<Attachment> {
  const form = new FormData();
  form.append("file", file);
  form.append("nodeId", nodeId);
  form.append("kind", "ATTACHMENT");

  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/attachments`, {
    method: "POST",
    body: form,
  });

  const payload = (await res.json().catch(() => ({}))) as { attachment?: Attachment; error?: string };
  if (!res.ok || !payload.attachment) {
    throw new Error(payload.error || "Upload failed");
  }
  return payload.attachment;
}

function useAttachmentCover({
  projectId,
  nodeId,
  coverAttachmentId,
  coverColor,
  isReadOnly,
  onCoverChange,
  onError,
}: {
  projectId: string;
  nodeId: string;
  coverAttachmentId?: string | null;
  coverColor?: string | null;
  isReadOnly?: boolean;
  onCoverChange?: (next: { coverAttachmentId?: string | null; coverColor?: string | null }) => void;
  onError: (msg: string) => void;
}) {
  const [coverOverride, setCoverOverride] = useState<{ nodeId: string; id?: string | null; tint?: string | null } | null>(null);
  const [savingCover, setSavingCover] = useState(false);

  const activeCoverId =
    coverOverride && coverOverride.nodeId === nodeId && coverOverride.id !== undefined
      ? coverOverride.id
      : (coverAttachmentId ?? null);
  const activeTint =
    coverOverride && coverOverride.nodeId === nodeId && coverOverride.tint !== undefined
      ? coverOverride.tint
      : (coverColor ?? null);

  const setActiveCoverId = useCallback(
    (id: string | null) => {
      setCoverOverride((prev) => ({
        nodeId,
        tint: prev?.nodeId === nodeId ? prev.tint : undefined,
        id,
      }));
    },
    [nodeId]
  );

  const handleToggleCover = useCallback(
    async (attachmentId: string) => {
      if (isReadOnly || savingCover) return;
      const nextId = activeCoverId === attachmentId ? null : attachmentId;
      const prevId = activeCoverId;
      setActiveCoverId(nextId);
      setSavingCover(true);
      onError("");
      const result = await updateNode(projectId, nodeId, { coverAttachmentId: nextId });
      setSavingCover(false);
      if (result.error) {
        setActiveCoverId(prevId);
        onError(result.error);
        return;
      }
      onCoverChange?.({ coverAttachmentId: nextId });
    },
    [activeCoverId, isReadOnly, nodeId, onCoverChange, onError, projectId, savingCover, setActiveCoverId]
  );

  const handleSelectTint = useCallback(
    async (nextColor: string | null) => {
      if (isReadOnly || savingCover) return;
      const prevColor = activeTint;
      setCoverOverride((prev) => ({
        nodeId,
        id: prev?.nodeId === nodeId ? prev.id : undefined,
        tint: nextColor,
      }));
      setSavingCover(true);
      onError("");
      const result = await updateNode(projectId, nodeId, { coverColor: nextColor });
      setSavingCover(false);
      if (result.error) {
        setCoverOverride((prev) => ({
          nodeId,
          id: prev?.nodeId === nodeId ? prev.id : undefined,
          tint: prevColor,
        }));
        onError(result.error);
        return;
      }
      onCoverChange?.({ coverColor: nextColor });
    },
    [activeTint, isReadOnly, nodeId, onCoverChange, onError, projectId, savingCover]
  );

  return { activeCoverId, setActiveCoverId, activeTint, savingCover, handleToggleCover, handleSelectTint };
}

function useNodeAttachments(props: AttachmentsSectionProps) {
  const { projectId, nodeId, isReadOnly, onCoverChange, onCountChange } = props;
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [loadedNodeId, setLoadedNodeId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loading = loadedNodeId !== nodeId;
  const cover = useAttachmentCover({ ...props, onError: setError });

  useEffect(() => {
    let cancelled = false;
    listNodeAttachments(projectId, nodeId)
      .then((list) => {
        if (cancelled) return;
        setAttachments(list);
        setError("");
        onCountChange?.(list.length);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load attachments");
      })
      .finally(() => {
        if (!cancelled) setLoadedNodeId(nodeId);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, nodeId, onCountChange]);

  const handleFiles = useCallback(
    async (files: FileList | File[]) => {
      const items = Array.from(files);
      if (isReadOnly || items.length === 0) return;

      setUploading(true);
      setError("");
      const created: Attachment[] = [];
      let firstError = "";

      for (const file of items) {
        try {
          created.push(await uploadSingleFile(projectId, nodeId, file));
        } catch (err) {
          if (!firstError) firstError = err instanceof Error ? err.message : `Failed to upload ${file.name}`;
        }
      }

      if (created.length > 0) {
        setAttachments((prev) => {
          const next = [...created.reverse(), ...prev];
          onCountChange?.(next.length);
          return next;
        });
      }
      if (firstError) setError(firstError);
      setUploading(false);
    },
    [isReadOnly, nodeId, onCountChange, projectId]
  );

  const handleDelete = useCallback(
    async (attachmentId: string) => {
      setDeletingId(attachmentId);
      setError("");
      const result = await deleteAttachmentAction(projectId, attachmentId);
      setDeletingId(null);
      setConfirmDeleteId(null);
      if (result.error) {
        setError(result.error);
        return;
      }
      setAttachments((prev) => {
        const next = prev.filter((a) => a.id !== attachmentId);
        onCountChange?.(next.length);
        return next;
      });
      if (cover.activeCoverId === attachmentId) {
        cover.setActiveCoverId(null);
        onCoverChange?.({ coverAttachmentId: null });
      }
    },
    [cover, onCountChange, onCoverChange, projectId]
  );

  return {
    attachments,
    loading,
    uploading,
    error,
    activeCoverId: cover.activeCoverId,
    activeTint: cover.activeTint,
    savingCover: cover.savingCover,
    confirmDeleteId,
    deletingId,
    setConfirmDeleteId,
    handleFiles,
    handleToggleCover: cover.handleToggleCover,
    handleSelectTint: cover.handleSelectTint,
    handleDelete,
  };
}

export function AttachmentsSection(props: AttachmentsSectionProps) {
  const { projectId, isReadOnly = false } = props;
  const state = useNodeAttachments(props);
  const [dragActive, setDragActive] = useState(false);
  const [preview, setPreview] = useState<Attachment | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
          <Paperclip size={13} /> Attachments
          {state.attachments.length > 0 && <span className="text-faint">({state.attachments.length})</span>}
        </h4>
        {!isReadOnly && (
          <button
            type="button"
            disabled={state.uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-bg px-2.5 py-1 text-xs font-medium text-fg transition-colors hover:bg-hover disabled:opacity-50"
          >
            <Upload size={12} /> {state.uploading ? "Uploading…" : "Add image / PDF"}
          </button>
        )}
      </div>

      {!isReadOnly && (
        <UploadDropZone
          dragActive={dragActive}
          uploading={state.uploading}
          fileInputRef={fileInputRef}
          onDragActive={setDragActive}
          onFiles={state.handleFiles}
        />
      )}

      {state.error && (
        <p className="rounded-md bg-danger-soft px-2.5 py-1.5 text-xs text-danger" role="alert">
          {state.error}
        </p>
      )}

      <AttachmentGallery
        projectId={projectId}
        attachments={state.attachments}
        loading={state.loading}
        activeCoverId={state.activeCoverId}
        isReadOnly={isReadOnly}
        savingCover={state.savingCover}
        confirmDeleteId={state.confirmDeleteId}
        deletingId={state.deletingId}
        onPreview={setPreview}
        onToggleCover={state.handleToggleCover}
        onAskDelete={state.setConfirmDeleteId}
        onConfirmDelete={state.handleDelete}
      />

      <CardTintPicker
        activeColor={state.activeTint}
        isReadOnly={isReadOnly}
        disabled={state.savingCover}
        onSelect={state.handleSelectTint}
      />

      <AttachmentLightbox attachment={preview} onClose={() => setPreview(null)} />
    </section>
  );
}

interface AttachmentGalleryProps {
  readonly projectId: string;
  readonly attachments: Attachment[];
  readonly loading: boolean;
  readonly activeCoverId: string | null;
  readonly isReadOnly: boolean;
  readonly savingCover: boolean;
  readonly confirmDeleteId: string | null;
  readonly deletingId: string | null;
  readonly onPreview: (attachment: Attachment) => void;
  readonly onToggleCover: (id: string) => void;
  readonly onAskDelete: (id: string | null) => void;
  readonly onConfirmDelete: (id: string) => void;
}

function AttachmentGallery({
  projectId,
  attachments,
  loading,
  activeCoverId,
  isReadOnly,
  savingCover,
  confirmDeleteId,
  deletingId,
  onPreview,
  onToggleCover,
  onAskDelete,
  onConfirmDelete,
}: AttachmentGalleryProps) {
  if (loading) return <p className="text-xs text-faint">Loading attachments…</p>;
  if (attachments.length === 0) return <p className="text-xs text-faint">No files attached yet.</p>;

  const images = attachments.filter((a) => a.mimeType.startsWith("image/"));
  const documents = attachments.filter((a) => !a.mimeType.startsWith("image/"));

  return (
    <div className="flex flex-col gap-3">
      {images.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {images.map((att) => (
            <ImageAttachmentCard
              key={att.id}
              projectId={projectId}
              attachment={att}
              isCover={activeCoverId === att.id}
              isReadOnly={isReadOnly}
              savingCover={savingCover}
              isConfirmingDelete={confirmDeleteId === att.id}
              isDeleting={deletingId === att.id}
              onPreview={() => onPreview(att)}
              onToggleCover={() => onToggleCover(att.id)}
              onAskDelete={() => onAskDelete(att.id)}
              onCancelDelete={() => onAskDelete(null)}
              onConfirmDelete={() => onConfirmDelete(att.id)}
            />
          ))}
        </div>
      )}

      {documents.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {documents.map((att) => (
            <PdfAttachmentRow
              key={att.id}
              projectId={projectId}
              attachment={att}
              isReadOnly={isReadOnly}
              isConfirmingDelete={confirmDeleteId === att.id}
              isDeleting={deletingId === att.id}
              onPreview={() => onPreview(att)}
              onAskDelete={() => onAskDelete(att.id)}
              onCancelDelete={() => onAskDelete(null)}
              onConfirmDelete={() => onConfirmDelete(att.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function UploadDropZone({
  dragActive,
  uploading,
  fileInputRef,
  onDragActive,
  onFiles,
}: Readonly<{
  dragActive: boolean;
  uploading: boolean;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onDragActive: (active: boolean) => void;
  onFiles: (files: FileList | File[]) => void;
}>) {
  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    onDragActive(false);
    if (e.dataTransfer.files.length > 0) onFiles(e.dataTransfer.files);
  };

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        onDragActive(true);
      }}
      onDragLeave={() => onDragActive(false)}
      onDrop={handleDrop}
      className={`flex items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-2 text-xs transition-colors ${
        dragActive ? "border-accent bg-accent-soft text-accent" : "border-border bg-bg text-muted"
      }`}
    >
      <span className="truncate">
        {uploading ? "Uploading file…" : "Drag & drop PNG, JPG, GIF, WEBP, or PDF (max 10 MB)"}
      </span>
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPTED_TYPES}
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files) onFiles(e.target.files);
          e.target.value = "";
        }}
      />
    </div>
  );
}

function DeleteConfirmControls({
  isDeleting,
  onConfirm,
  onCancel,
}: Readonly<{ isDeleting: boolean; onConfirm: () => void; onCancel: () => void }>) {
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        disabled={isDeleting}
        onClick={onConfirm}
        className="rounded bg-danger-soft px-1.5 py-0.5 text-[11px] font-medium text-danger hover:opacity-90 disabled:opacity-50"
      >
        {isDeleting ? "…" : "Delete"}
      </button>
      <button
        type="button"
        disabled={isDeleting}
        onClick={onCancel}
        className="rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-hover"
      >
        Cancel
      </button>
    </div>
  );
}

interface ImageAttachmentCardProps {
  readonly projectId: string;
  readonly attachment: Attachment;
  readonly isCover: boolean;
  readonly isReadOnly: boolean;
  readonly savingCover: boolean;
  readonly isConfirmingDelete: boolean;
  readonly isDeleting: boolean;
  readonly onPreview: () => void;
  readonly onToggleCover: () => void;
  readonly onAskDelete: () => void;
  readonly onCancelDelete: () => void;
  readonly onConfirmDelete: () => void;
}

function ImageAttachmentCard({
  projectId,
  attachment,
  isCover,
  isReadOnly,
  savingCover,
  isConfirmingDelete,
  isDeleting,
  onPreview,
  onToggleCover,
  onAskDelete,
  onCancelDelete,
  onConfirmDelete,
}: ImageAttachmentCardProps) {
  const safeProjectId = encodeURIComponent(projectId);
  const safeId = encodeURIComponent(attachment.id);

  return (
    <div className="group flex flex-col overflow-hidden rounded-lg border border-border bg-bg">
      <button
        type="button"
        onClick={onPreview}
        className="relative h-24 w-full overflow-hidden bg-hover text-left"
        aria-label={`Preview ${attachment.filename}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={`/api/projects/${safeProjectId}/attachments/${safeId}`}
          alt={attachment.filename}
          className="h-full w-full object-cover"
          loading="lazy"
        />
        {isCover && (
          <span className="absolute left-1.5 top-1.5 rounded bg-accent px-1.5 py-0.5 text-[10px] font-medium text-accent-fg shadow-sm">
            Cover
          </span>
        )}
      </button>

      <div className="flex flex-col gap-1.5 p-2">
        <p className="truncate text-xs font-medium text-fg" title={attachment.filename}>
          {attachment.filename}
        </p>

        {!isReadOnly && (
          <div className="flex items-center justify-between gap-1">
            {isConfirmingDelete ? (
              <div className="ml-auto">
                <DeleteConfirmControls isDeleting={isDeleting} onConfirm={onConfirmDelete} onCancel={onCancelDelete} />
              </div>
            ) : (
              <>
                <button
                  type="button"
                  disabled={savingCover}
                  onClick={onToggleCover}
                  className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                    isCover ? "bg-accent-soft text-accent" : "text-muted hover:bg-hover hover:text-fg"
                  }`}
                >
                  <ImageIcon size={11} /> {isCover ? "Remove cover" : "Set as cover"}
                </button>
                <button
                  type="button"
                  onClick={onAskDelete}
                  aria-label={`Delete ${attachment.filename}`}
                  className="rounded p-1 text-faint transition-colors hover:bg-danger-soft hover:text-danger"
                >
                  <Trash2 size={12} />
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

interface PdfAttachmentRowProps {
  readonly projectId: string;
  readonly attachment: Attachment;
  readonly isReadOnly: boolean;
  readonly isConfirmingDelete: boolean;
  readonly isDeleting: boolean;
  readonly onPreview: () => void;
  readonly onAskDelete: () => void;
  readonly onCancelDelete: () => void;
  readonly onConfirmDelete: () => void;
}

function PdfAttachmentRow({
  projectId,
  attachment,
  isReadOnly,
  isConfirmingDelete,
  isDeleting,
  onPreview,
  onAskDelete,
  onCancelDelete,
  onConfirmDelete,
}: PdfAttachmentRowProps) {
  const safeProjectId = encodeURIComponent(projectId);
  const safeId = encodeURIComponent(attachment.id);

  return (
    <div className="flex items-center gap-2 rounded-lg border border-border bg-bg px-2.5 py-1.5">
      <button
        type="button"
        onClick={onPreview}
        className="flex min-w-0 flex-1 items-center gap-2 text-left hover:text-accent"
      >
        <FileText size={15} className="shrink-0 text-danger" />
        <span className="truncate text-xs font-medium text-fg">{attachment.filename}</span>
        <span className="shrink-0 text-[11px] text-faint">{formatFileSize(attachment.sizeBytes)}</span>
      </button>

      <a
        href={`/api/projects/${safeProjectId}/attachments/${safeId}?download=1`}
        download={attachment.filename}
        aria-label={`Download ${attachment.filename}`}
        className="rounded p-1 text-muted transition-colors hover:bg-hover hover:text-fg"
      >
        <Download size={13} />
      </a>

      {!isReadOnly &&
        (isConfirmingDelete ? (
          <DeleteConfirmControls isDeleting={isDeleting} onConfirm={onConfirmDelete} onCancel={onCancelDelete} />
        ) : (
          <button
            type="button"
            onClick={onAskDelete}
            aria-label={`Delete ${attachment.filename}`}
            className="rounded p-1 text-faint transition-colors hover:bg-danger-soft hover:text-danger"
          >
            <Trash2 size={13} />
          </button>
        ))}
    </div>
  );
}

function CardTintPicker({
  activeColor,
  isReadOnly,
  disabled,
  onSelect,
}: Readonly<{
  activeColor: string | null;
  isReadOnly: boolean;
  disabled: boolean;
  onSelect: (color: string | null) => void;
}>) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2.5">
      <span className="text-xs font-medium text-muted">Card tint</span>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          disabled={isReadOnly || disabled}
          onClick={() => onSelect(null)}
          aria-label="No card tint"
          aria-pressed={!activeColor}
          className={`h-5 rounded border px-1.5 text-[11px] transition-colors disabled:opacity-50 ${
            !activeColor
              ? "border-accent bg-accent-soft font-medium text-accent"
              : "border-border bg-bg text-muted hover:bg-hover"
          }`}
        >
          None
        </button>
        {CARD_TINT_SWATCHES.map((hex) => {
          const isActive = activeColor?.toLowerCase() === hex;
          return (
            <button
              key={hex}
              type="button"
              disabled={isReadOnly || disabled}
              onClick={() => onSelect(hex)}
              aria-label={`Set card tint to ${hex}`}
              aria-pressed={isActive}
              className={`h-5 w-5 rounded-full transition-transform hover:scale-110 disabled:opacity-50 ${
                isActive ? "ring-2 ring-offset-2 ring-offset-panel" : ""
              }`}
              style={{ background: hex, ["--tw-ring-color" as string]: hex }}
            />
          );
        })}
      </div>
    </div>
  );
}
