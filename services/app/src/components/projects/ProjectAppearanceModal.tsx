"use client";

import React, { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Image as ImageIcon, Smile, Sparkles, Trash2, Upload } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { IconPicker, IconRenderer } from "@/components/IconPicker";
import { PlannerColorPicker } from "@/components/PlannerColorPicker";
import { updateProjectSettings } from "@/lib/actions/projects";
import type { Attachment } from "@/lib/types";

export interface ProjectAppearanceTarget {
  readonly id: string;
  readonly name: string;
  readonly icon?: string | null;
  readonly iconAttachmentId?: string | null;
  readonly coverAttachmentId?: string | null;
  readonly accentColor?: string | null;
}

export interface ProjectAppearanceModalProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly project: ProjectAppearanceTarget;
}

type IconTab = "lucide" | "emoji" | "upload";

const EMOJI_PRESETS = [
  "🚀", "🎯", "⚡", "📦", "🛠️", "🔥", "🌱", "💡",
  "🧠", "🎨", "📱", "🌐", "📊", "🔐", "📝", "🏆",
  "🧩", "🛰️", "🧪", "🧭", "📌", "🎵", "💎", "🤖",
] as const;

const LUCIDE_NAME_RE = /^[A-Z][A-Za-z0-9]*$/;
const IMAGE_ACCEPT = "image/png,image/jpeg,image/gif,image/webp";

function isLucideName(value: string | null | undefined): boolean {
  return !!value && LUCIDE_NAME_RE.test(value);
}

function getAttachmentHref(projectId: string, attachmentId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/attachments/${encodeURIComponent(attachmentId)}`;
}

async function uploadProjectVisual(
  projectId: string,
  file: File,
  kind: "PROJECT_ICON" | "PROJECT_COVER"
): Promise<Attachment> {
  const form = new FormData();
  form.append("file", file);
  form.append("kind", kind);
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

function initialTabFor(project: ProjectAppearanceTarget): IconTab {
  if (project.iconAttachmentId) return "upload";
  if (project.icon && !isLucideName(project.icon)) return "emoji";
  return "lucide";
}

function useProjectAppearance(project: ProjectAppearanceTarget, onClose: () => void) {
  const router = useRouter();
  const [iconTab, setIconTab] = useState<IconTab>(() => initialTabFor(project));
  const [icon, setIcon] = useState<string | null>(project.icon ?? null);
  const [iconAttachmentId, setIconAttachmentId] = useState<string | null>(project.iconAttachmentId ?? null);
  const [coverAttachmentId, setCoverAttachmentId] = useState<string | null>(project.coverAttachmentId ?? null);
  const [accentColor, setAccentColor] = useState<string | null>(project.accentColor ?? null);
  const [uploading, setUploading] = useState<"icon" | "cover" | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const handleUpload = async (file: File | undefined, target: "icon" | "cover") => {
    if (!file) return;
    setUploading(target);
    setError("");
    try {
      const uploaded = await uploadProjectVisual(project.id, file, target === "icon" ? "PROJECT_ICON" : "PROJECT_COVER");
      if (target === "icon") {
        setIconAttachmentId(uploaded.id);
        setIcon(null);
      } else {
        setCoverAttachmentId(uploaded.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(null);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setError("");
    const result = await updateProjectSettings(project.id, { icon, iconAttachmentId, coverAttachmentId, accentColor });
    setSaving(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    router.refresh();
    onClose();
  };

  return {
    iconTab,
    setIconTab,
    icon,
    setIcon,
    iconAttachmentId,
    setIconAttachmentId,
    coverAttachmentId,
    setCoverAttachmentId,
    accentColor,
    setAccentColor,
    uploading,
    saving,
    error,
    handleUpload,
    handleSave,
  };
}

export function ProjectAppearanceModal({ isOpen, onClose, project }: ProjectAppearanceModalProps) {
  if (!isOpen) return null;
  return <ProjectAppearanceModalContent key={project.id} onClose={onClose} project={project} />;
}

function ProjectAppearanceModalContent({ onClose, project }: Readonly<{ onClose: () => void; project: ProjectAppearanceTarget }>) {
  const state = useProjectAppearance(project, onClose);
  const iconInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Project appearance"
      subtitle="Customize your project icon, card cover image, and accent colour."
      maxWidth="540px"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={state.saving}>
            Cancel
          </Button>
          <Button type="button" onClick={state.handleSave} loading={state.saving} disabled={state.uploading !== null}>
            Save appearance
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4 pt-1">
        <AppearancePreview
          projectId={project.id}
          name={project.name}
          icon={state.icon}
          iconAttachmentId={state.iconAttachmentId}
          coverAttachmentId={state.coverAttachmentId}
          accentColor={state.accentColor}
        />

        {state.error && (
          <p className="rounded-md bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">
            {state.error}
          </p>
        )}

        <IconSelectorSection
          projectId={project.id}
          tab={state.iconTab}
          icon={state.icon}
          iconAttachmentId={state.iconAttachmentId}
          accentColor={state.accentColor}
          uploading={state.uploading === "icon"}
          fileInputRef={iconInputRef}
          onTabChange={state.setIconTab}
          onSelectLucide={(name) => {
            state.setIcon(name);
            state.setIconAttachmentId(null);
          }}
          onSelectEmoji={(emoji) => {
            state.setIcon(emoji || null);
            state.setIconAttachmentId(null);
          }}
          onClearIcon={() => {
            state.setIcon(null);
            state.setIconAttachmentId(null);
          }}
          onUploadFile={(file) => state.handleUpload(file, "icon")}
        />

        <BackgroundSection
          projectId={project.id}
          coverAttachmentId={state.coverAttachmentId}
          accentColor={state.accentColor}
          uploading={state.uploading === "cover"}
          fileInputRef={coverInputRef}
          onUploadCover={(file) => state.handleUpload(file, "cover")}
          onRemoveCover={() => state.setCoverAttachmentId(null)}
          onSelectColor={state.setAccentColor}
          onClearColor={() => state.setAccentColor(null)}
        />
      </div>
    </Modal>
  );
}

function AppearancePreview({
  projectId,
  name,
  icon,
  iconAttachmentId,
  coverAttachmentId,
  accentColor,
}: Readonly<{
  projectId: string;
  name: string;
  icon: string | null;
  iconAttachmentId: string | null;
  coverAttachmentId: string | null;
  accentColor: string | null;
}>) {
  const badgeBg = accentColor || "var(--accent)";
  const cardStyle: React.CSSProperties | undefined =
    !coverAttachmentId && accentColor
      ? { background: `color-mix(in srgb, ${accentColor} 8%, var(--bg-panel))` }
      : undefined;

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-panel" style={cardStyle}>
      {coverAttachmentId ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={getAttachmentHref(projectId, coverAttachmentId)} alt="" className="h-20 w-full object-cover" />
      ) : accentColor ? (
        <div className="h-1.5 w-full" style={{ background: accentColor }} />
      ) : null}

      <div className="flex items-center gap-3 p-3">
        {iconAttachmentId ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={getAttachmentHref(projectId, iconAttachmentId)}
            alt=""
            className="h-10 w-10 shrink-0 rounded-lg border border-border object-cover"
          />
        ) : (
          <span
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-lg font-semibold text-white"
            style={{ background: badgeBg }}
            aria-hidden
          >
            {isLucideName(icon) ? (
              <IconRenderer name={icon as string} size={20} color="#ffffff" />
            ) : (
              icon || name.trim().charAt(0).toUpperCase() || "P"
            )}
          </span>
        )}
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-fg">{name}</p>
          <p className="text-xs text-muted">Live card preview</p>
        </div>
      </div>
    </div>
  );
}

interface IconSelectorSectionProps {
  readonly projectId: string;
  readonly tab: IconTab;
  readonly icon: string | null;
  readonly iconAttachmentId: string | null;
  readonly accentColor: string | null;
  readonly uploading: boolean;
  readonly fileInputRef: React.RefObject<HTMLInputElement | null>;
  readonly onTabChange: (tab: IconTab) => void;
  readonly onSelectLucide: (name: string) => void;
  readonly onSelectEmoji: (emoji: string) => void;
  readonly onClearIcon: () => void;
  readonly onUploadFile: (file: File | undefined) => void;
}

function IconSelectorSection({
  projectId,
  tab,
  icon,
  iconAttachmentId,
  accentColor,
  uploading,
  fileInputRef,
  onTabChange,
  onSelectLucide,
  onSelectEmoji,
  onClearIcon,
  onUploadFile,
}: IconSelectorSectionProps) {
  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-bg p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted">Project icon</span>
        {(icon || iconAttachmentId) && (
          <button type="button" onClick={onClearIcon} className="text-xs text-muted transition-colors hover:text-danger">
            Reset to letter
          </button>
        )}
      </div>

      <div className="flex gap-1 rounded-md border border-border bg-panel p-1">
        <TabButton active={tab === "lucide"} onClick={() => onTabChange("lucide")} icon={<Sparkles size={13} />} label="Icons" />
        <TabButton active={tab === "emoji"} onClick={() => onTabChange("emoji")} icon={<Smile size={13} />} label="Emoji" />
        <TabButton active={tab === "upload"} onClick={() => onTabChange("upload")} icon={<ImageIcon size={13} />} label="Upload" />
      </div>

      {tab === "lucide" && (
        <IconPicker currentIcon={isLucideName(icon) ? (icon as string) : ""} onSelect={onSelectLucide} color={accentColor || "#3b82f6"} />
      )}
      {tab === "emoji" && <EmojiIconPicker icon={icon} iconAttachmentId={iconAttachmentId} onSelect={onSelectEmoji} />}
      {tab === "upload" && (
        <UploadedIconPicker
          projectId={projectId}
          iconAttachmentId={iconAttachmentId}
          uploading={uploading}
          fileInputRef={fileInputRef}
          onUploadFile={onUploadFile}
        />
      )}
    </div>
  );
}

function EmojiIconPicker({
  icon,
  iconAttachmentId,
  onSelect,
}: Readonly<{ icon: string | null; iconAttachmentId: string | null; onSelect: (emoji: string) => void }>) {
  const customValue = !iconAttachmentId && icon && !isLucideName(icon) ? icon : "";
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-8 gap-1">
        {EMOJI_PRESETS.map((emoji) => {
          const active = !iconAttachmentId && icon === emoji;
          return (
            <button
              key={emoji}
              type="button"
              onClick={() => onSelect(emoji)}
              aria-label={`Select emoji ${emoji}`}
              aria-pressed={active}
              className={`flex aspect-square items-center justify-center rounded-md border text-base transition-colors ${
                active ? "border-accent bg-accent-soft" : "border-transparent hover:bg-hover"
              }`}
            >
              {emoji}
            </button>
          );
        })}
      </div>
      <input
        type="text"
        className="input-planner text-sm"
        placeholder="Or type any emoji…"
        aria-label="Custom emoji"
        maxLength={8}
        value={customValue}
        onChange={(e) => onSelect(e.target.value)}
      />
    </div>
  );
}

function UploadedIconPicker({
  projectId,
  iconAttachmentId,
  uploading,
  fileInputRef,
  onUploadFile,
}: Readonly<{
  projectId: string;
  iconAttachmentId: string | null;
  uploading: boolean;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onUploadFile: (file: File | undefined) => void;
}>) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex items-center gap-2.5">
        {iconAttachmentId ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={getAttachmentHref(projectId, iconAttachmentId)}
            alt="Uploaded project icon"
            className="h-10 w-10 rounded-md border border-border object-cover"
          />
        ) : (
          <span className="flex h-10 w-10 items-center justify-center rounded-md border border-dashed border-border text-faint">
            <ImageIcon size={16} />
          </span>
        )}
        <span className="text-xs text-muted">PNG, JPG, GIF, or WEBP (max 10 MB)</span>
      </div>
      <button
        type="button"
        disabled={uploading}
        onClick={() => fileInputRef.current?.click()}
        className="inline-flex items-center gap-1.5 rounded-md border border-border bg-panel px-2.5 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-hover disabled:opacity-50"
      >
        <Upload size={12} /> {uploading ? "Uploading…" : "Upload icon"}
      </button>
      <input
        ref={fileInputRef}
        type="file"
        accept={IMAGE_ACCEPT}
        className="hidden"
        onChange={(e) => {
          onUploadFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
    </div>
  );
}

function TabButton({
  active,
  onClick,
  icon,
  label,
}: Readonly<{ active: boolean; onClick: () => void; icon: React.ReactNode; label: string }>) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`flex flex-1 items-center justify-center gap-1.5 rounded px-2 py-1 text-xs font-medium transition-colors ${
        active ? "bg-accent-soft text-accent" : "text-muted hover:bg-hover hover:text-fg"
      }`}
    >
      {icon} {label}
    </button>
  );
}

interface BackgroundSectionProps {
  readonly projectId: string;
  readonly coverAttachmentId: string | null;
  readonly accentColor: string | null;
  readonly uploading: boolean;
  readonly fileInputRef: React.RefObject<HTMLInputElement | null>;
  readonly onUploadCover: (file: File | undefined) => void;
  readonly onRemoveCover: () => void;
  readonly onSelectColor: (color: string) => void;
  readonly onClearColor: () => void;
}

function BackgroundSection({
  projectId,
  coverAttachmentId,
  accentColor,
  uploading,
  fileInputRef,
  onUploadCover,
  onRemoveCover,
  onSelectColor,
  onClearColor,
}: BackgroundSectionProps) {
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border bg-bg p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted">Card background & accent</span>
        {accentColor && (
          <button type="button" onClick={onClearColor} className="text-xs text-muted transition-colors hover:text-danger">
            Clear colour
          </button>
        )}
      </div>

      <PlannerColorPicker currentColor={accentColor || ""} onSelect={onSelectColor} />

      <CoverBannerControls
        projectId={projectId}
        coverAttachmentId={coverAttachmentId}
        uploading={uploading}
        fileInputRef={fileInputRef}
        onUploadCover={onUploadCover}
        onRemoveCover={onRemoveCover}
      />
    </div>
  );
}

function CoverBannerControls({
  projectId,
  coverAttachmentId,
  uploading,
  fileInputRef,
  onUploadCover,
  onRemoveCover,
}: Readonly<{
  projectId: string;
  coverAttachmentId: string | null;
  uploading: boolean;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onUploadCover: (file: File | undefined) => void;
  onRemoveCover: () => void;
}>) {
  return (
    <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
      <div className="flex min-w-0 items-center gap-2.5">
        {coverAttachmentId ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={getAttachmentHref(projectId, coverAttachmentId)}
            alt="Project cover preview"
            className="h-10 w-16 shrink-0 rounded border border-border object-cover"
          />
        ) : (
          <span className="flex h-10 w-16 shrink-0 items-center justify-center rounded border border-dashed border-border text-faint">
            <ImageIcon size={15} />
          </span>
        )}
        <span className="truncate text-xs text-muted">
          {coverAttachmentId ? "Cover banner set" : "Optional card cover banner"}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {coverAttachmentId && (
          <button
            type="button"
            onClick={onRemoveCover}
            aria-label="Remove cover image"
            className="inline-flex items-center gap-1 rounded-md border border-border bg-panel px-2 py-1.5 text-xs text-danger transition-colors hover:bg-danger-soft"
          >
            <Trash2 size={12} /> Remove
          </button>
        )}
        <button
          type="button"
          disabled={uploading}
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-panel px-2.5 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-hover disabled:opacity-50"
        >
          <Upload size={12} /> {uploading ? "Uploading…" : "Upload cover"}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept={IMAGE_ACCEPT}
          className="hidden"
          onChange={(e) => {
            onUploadCover(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>
    </div>
  );
}
