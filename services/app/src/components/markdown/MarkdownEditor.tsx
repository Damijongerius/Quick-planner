"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Bold,
  Code,
  Heading2,
  Italic,
  Link2,
  List,
  ListChecks,
  Loader2,
  Paperclip,
  X,
} from "lucide-react";
import {
  ACCEPTED_INLINE_ACCEPT,
  applyFormat,
  insertAtRange,
  isSupportedInlineFile,
  markdownForUpload,
  uploadInlineAttachment,
} from "@/lib/markdown";
import type { FormatAction } from "@/lib/markdown";
import { MarkdownView } from "./MarkdownView";

export interface MarkdownEditorProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly projectId: string;
  readonly nodeId?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly compact?: boolean;
  readonly ariaLabel?: string;
}

type EditorMode = "write" | "preview";

interface ToolbarItem {
  action: FormatAction;
  label: string;
  shortcut?: string;
  icon: React.ReactNode;
}

const TOOLBAR_ITEMS: readonly ToolbarItem[] = [
  { action: "bold", label: "Bold", shortcut: "Ctrl+B", icon: <Bold size={14} aria-hidden="true" /> },
  { action: "italic", label: "Italic", shortcut: "Ctrl+I", icon: <Italic size={14} aria-hidden="true" /> },
  { action: "heading", label: "Heading", icon: <Heading2 size={14} aria-hidden="true" /> },
  { action: "bullet", label: "Bullet list", icon: <List size={14} aria-hidden="true" /> },
  { action: "checklist", label: "Task list", icon: <ListChecks size={14} aria-hidden="true" /> },
  { action: "code", label: "Code", icon: <Code size={14} aria-hidden="true" /> },
  { action: "link", label: "Link", icon: <Link2 size={14} aria-hidden="true" /> },
];

function collectFilesFromList(list: FileList | null | undefined): File[] {
  if (!list || list.length === 0) return [];
  const files: File[] = [];
  for (let i = 0; i < list.length; i++) {
    const file = list.item(i);
    if (file) files.push(file);
  }
  return files;
}

function collectClipboardFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const fromFiles = collectFilesFromList(data.files);
  if (fromFiles.length > 0) return fromFiles;

  const files: File[] = [];
  for (let i = 0; i < data.items.length; i++) {
    const item = data.items[i];
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  return files;
}

interface ModeTabsProps {
  readonly mode: EditorMode;
  readonly onModeChange: (mode: EditorMode) => void;
}

function EditorModeTabs({ mode, onModeChange }: ModeTabsProps) {
  return (
    <div className="flex items-center gap-0.5" role="group" aria-label="Editor mode">
      {(["write", "preview"] as const).map((tab) => {
        const active = mode === tab;
        return (
          <button
            key={tab}
            type="button"
            aria-pressed={active}
            onClick={() => onModeChange(tab)}
            className={`rounded-md px-2 py-1 text-xs font-medium transition-colors ${
              active ? "bg-accent-soft text-accent" : "text-muted hover:bg-hover hover:text-fg"
            }`}
          >
            {tab === "write" ? "Write" : "Preview"}
          </button>
        );
      })}
    </div>
  );
}

interface ToolbarProps {
  readonly onFormat: (action: FormatAction) => void;
  readonly onAttachClick: () => void;
  readonly uploading: boolean;
}

function EditorToolbar({ onFormat, onAttachClick, uploading }: ToolbarProps) {
  return (
    <div className="flex flex-wrap items-center gap-0.5" role="toolbar" aria-label="Markdown formatting">
      {TOOLBAR_ITEMS.map((item) => (
        <button
          key={item.action}
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onFormat(item.action)}
          title={item.shortcut ? `${item.label} (${item.shortcut})` : item.label}
          aria-label={item.label}
          className="flex h-6 w-6 items-center justify-center rounded text-muted transition-colors hover:bg-hover hover:text-fg"
        >
          {item.icon}
        </button>
      ))}
      <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
      <button
        type="button"
        onClick={onAttachClick}
        disabled={uploading}
        title="Attach image or PDF"
        aria-label="Attach image or PDF"
        className="flex h-6 items-center gap-1 rounded px-1.5 text-xs text-muted transition-colors hover:bg-hover hover:text-fg disabled:opacity-50"
      >
        {uploading ? (
          <Loader2 size={13} className="animate-spin" aria-hidden="true" />
        ) : (
          <Paperclip size={13} aria-hidden="true" />
        )}
        <span className="hidden sm:inline">Attach</span>
      </button>
    </div>
  );
}

interface StatusBarProps {
  readonly uploading: boolean;
  readonly uploadError: string;
  readonly onDismissError: () => void;
}

function EditorStatusBar({ uploading, uploadError, onDismissError }: StatusBarProps) {
  if (!uploading && !uploadError) return null;

  return (
    <div className="border-t border-border px-2.5 py-1.5 text-xs">
      {uploading && (
        <p className="flex items-center gap-1.5 text-muted" aria-live="polite">
          <Loader2 size={12} className="animate-spin" aria-hidden="true" />
          <span>Uploading attachment…</span>
        </p>
      )}
      {uploadError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded bg-danger-soft px-2 py-1 text-danger"
        >
          <span>{uploadError}</span>
          <button
            type="button"
            onClick={onDismissError}
            aria-label="Dismiss error"
            className="rounded p-0.5 hover:bg-hover"
          >
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}

function useSelectionRestorer(textareaRef: React.RefObject<HTMLTextAreaElement | null>) {
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  return useCallback(
    (start: number, end: number) => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(start, end);
      });
    },
    [textareaRef],
  );
}

interface InlineUploadConfig {
  projectId: string;
  nodeId?: string;
  valueRef: React.RefObject<string>;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  onChange: (value: string) => void;
  restoreSelection: (start: number, end: number) => void;
}

function useInlineUpload(config: InlineUploadConfig) {
  const { projectId, nodeId, valueRef, textareaRef, onChange, restoreSelection } = config;
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");

  const uploadFiles = useCallback(
    async (files: File[]) => {
      const supported = files.filter(isSupportedInlineFile);
      if (supported.length === 0) {
        setUploadError("Only PNG, JPEG, GIF, WebP images and PDF files are supported.");
        return;
      }

      setUploading(true);
      setUploadError("");
      const el = textareaRef.current;
      const start = el ? el.selectionStart : valueRef.current.length;
      const end = el ? el.selectionEnd : valueRef.current.length;

      try {
        const snippets: string[] = [];
        for (const file of supported) {
          const uploaded = await uploadInlineAttachment(projectId, file, nodeId);
          snippets.push(markdownForUpload(uploaded));
        }
        const current = valueRef.current;
        const prefix = start > 0 && !current.slice(0, start).endsWith("\n") ? "\n" : "";
        const next = insertAtRange(current, start, end, `${prefix}${snippets.join("\n")}\n`);
        onChange(next.value);
        restoreSelection(next.selectionStart, next.selectionEnd);
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : "Failed to upload attachment.");
      } finally {
        setUploading(false);
      }
    },
    [nodeId, onChange, projectId, restoreSelection, textareaRef, valueRef],
  );

  return { uploading, uploadError, clearUploadError: () => setUploadError(""), uploadFiles };
}

interface EditorBodyProps {
  readonly mode: EditorMode;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly compact: boolean;
  readonly placeholder?: string;
  readonly ariaLabel: string;
  readonly textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly onFormat: (action: FormatAction) => void;
  readonly onUploadFiles: (files: File[]) => void;
}

function EditorBody({
  mode,
  value,
  onChange,
  compact,
  placeholder,
  ariaLabel,
  textareaRef,
  onFormat,
  onUploadFiles,
}: EditorBodyProps) {
  const minHeightClass = compact ? "min-h-[84px]" : "min-h-[140px]";

  if (mode === "preview") {
    return (
      <div className={`px-3 py-2 ${minHeightClass}`}>
        <MarkdownView
          content={value}
          compact={compact}
          emptyText="Nothing to preview yet."
          onToggleCheckbox={onChange}
        />
      </div>
    );
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const key = e.key.toLowerCase();
    if (key === "b") {
      e.preventDefault();
      onFormat("bold");
    } else if (key === "i") {
      e.preventDefault();
      onFormat("italic");
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const supported = collectClipboardFiles(e.clipboardData).filter(isSupportedInlineFile);
    if (supported.length === 0) return;
    e.preventDefault();
    onUploadFiles(supported);
  };

  return (
    <textarea
      ref={textareaRef}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={handleKeyDown}
      onPaste={handlePaste}
      placeholder={placeholder}
      aria-label={ariaLabel}
      className={`block w-full resize-y rounded-b-lg bg-transparent px-3 py-2 text-sm text-fg placeholder:text-faint focus:outline-none ${minHeightClass}`}
    />
  );
}

interface EditorHeaderProps {
  readonly mode: EditorMode;
  readonly onModeChange: (mode: EditorMode) => void;
  readonly onFormat: (action: FormatAction) => void;
  readonly onAttachClick: () => void;
  readonly uploading: boolean;
}

function EditorHeader({ mode, onModeChange, onFormat, onAttachClick, uploading }: EditorHeaderProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-t-lg border-b border-border bg-bg/50 px-2 py-1">
      <EditorModeTabs mode={mode} onModeChange={onModeChange} />
      {mode === "write" && (
        <EditorToolbar onFormat={onFormat} onAttachClick={onAttachClick} uploading={uploading} />
      )}
    </div>
  );
}

interface DropShellProps {
  readonly dragActive: boolean;
  readonly onDragActiveChange: (active: boolean) => void;
  readonly onDropFiles: (files: File[]) => void;
  readonly children: React.ReactNode;
}

function EditorDropShell({ dragActive, onDragActiveChange, onDropFiles, children }: DropShellProps) {
  return (
    <div
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        onDragActiveChange(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onDragActiveChange(false);
      }}
      onDrop={(e) => {
        onDragActiveChange(false);
        const files = collectFilesFromList(e.dataTransfer.files);
        if (files.length === 0) return;
        e.preventDefault();
        onDropFiles(files);
      }}
      className={`rounded-lg border bg-panel transition-colors focus-within:border-accent ${
        dragActive ? "border-accent bg-accent-soft/20" : "border-border-strong"
      }`}
    >
      {children}
    </div>
  );
}

function useMarkdownFormatter(
  textareaRef: React.RefObject<HTMLTextAreaElement | null>,
  valueRef: React.RefObject<string>,
  onChange: (value: string) => void,
  restoreSelection: (start: number, end: number) => void,
) {
  return useCallback(
    (action: FormatAction) => {
      const el = textareaRef.current;
      const selStart = el ? el.selectionStart : valueRef.current.length;
      const selEnd = el ? el.selectionEnd : valueRef.current.length;
      const next = applyFormat(valueRef.current, selStart, selEnd, action);
      onChange(next.value);
      restoreSelection(next.selectionStart, next.selectionEnd);
    },
    [onChange, restoreSelection, textareaRef, valueRef],
  );
}

export function MarkdownEditor({
  value,
  onChange,
  projectId,
  nodeId,
  placeholder,
  disabled = false,
  compact = false,
  ariaLabel = "Markdown editor",
}: MarkdownEditorProps) {
  const [mode, setMode] = useState<EditorMode>("write");
  const [dragActive, setDragActive] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const valueRef = useRef(value);

  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  const restoreSelection = useSelectionRestorer(textareaRef);
  const handleFormat = useMarkdownFormatter(textareaRef, valueRef, onChange, restoreSelection);
  const { uploading, uploadError, clearUploadError, uploadFiles } = useInlineUpload({
    projectId, nodeId, valueRef, textareaRef, onChange, restoreSelection,
  });

  if (disabled) {
    return (
      <div className="rounded-lg border border-border bg-bg/50 px-3 py-2">
        <MarkdownView content={value} compact={compact} emptyText={placeholder || "Nothing added yet."} />
      </div>
    );
  }

  return (
    <EditorDropShell
      dragActive={dragActive}
      onDragActiveChange={setDragActive}
      onDropFiles={(files) => { setMode("write"); void uploadFiles(files); }}
    >
      <EditorHeader
        mode={mode}
        onModeChange={setMode}
        onFormat={handleFormat}
        onAttachClick={() => fileInputRef.current?.click()}
        uploading={uploading}
      />
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPTED_INLINE_ACCEPT}
        multiple
        onChange={(e) => {
          const files = collectFilesFromList(e.target.files);
          e.target.value = "";
          if (files.length > 0) void uploadFiles(files);
        }}
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />
      <EditorBody
        mode={mode}
        value={value}
        onChange={onChange}
        compact={compact}
        placeholder={placeholder}
        ariaLabel={ariaLabel}
        textareaRef={textareaRef}
        onFormat={handleFormat}
        onUploadFiles={(files) => void uploadFiles(files)}
      />
      <EditorStatusBar uploading={uploading} uploadError={uploadError} onDismissError={clearUploadError} />
    </EditorDropShell>
  );
}
