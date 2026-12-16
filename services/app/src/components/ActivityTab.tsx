"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, MessageSquare, Paperclip, Send, Trash2 } from "lucide-react";
import { addComment, deleteComment, getComments, getHistoryForNode } from "@/lib/actions";
import { mergeActivity } from "@/lib/activity";
import { convertMentions } from "@/lib/mentions";
import {
  ACCEPTED_INLINE_ACCEPT,
  isSupportedInlineFile,
  markdownForUpload,
  uploadInlineAttachment,
} from "@/lib/markdown";
import { useRealtime } from "./realtime/RealtimeProvider";
import { useProject } from "./ProjectContext";
import { MentionTextarea } from "./MentionTextarea";
import { MarkdownView } from "./markdown/MarkdownView";
import { Avatar } from "./ui/Avatar";
import { Button } from "./ui/Button";
import type { ActivityEntry } from "@/lib/activity";
import type { MemberInfo } from "@/lib/actions/members";

const POLL_MS = 15_000;
type Filter = "all" | "comments" | "changes";
type ComposerMode = "write" | "preview";

function timeAgo(iso: string): string {
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function CommentBody({ body }: Readonly<{ body: string }>) {
  return (
    <div className="mt-0.5">
      <MarkdownView compact content={body} />
    </div>
  );
}

interface FilterBarProps {
  readonly filter: Filter;
  readonly onChange: (next: Filter) => void;
}

function ActivityFilterBar({ filter, onChange }: FilterBarProps) {
  return (
    <div className="flex gap-1" role="group" aria-label="Filter activity">
      {(
        [
          ["all", "All"],
          ["comments", "Comments"],
          ["changes", "Changes"],
        ] as const
      ).map(([value, label]) => (
        <button
          key={value}
          type="button"
          onClick={() => onChange(value)}
          aria-pressed={filter === value}
          className={`rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors ${
            filter === value ? "bg-accent-soft text-accent" : "text-muted hover:bg-hover hover:text-fg"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

interface CommentItemProps {
  readonly entry: Extract<ActivityEntry, { kind: "comment" }>;
  readonly confirmingDelete: boolean;
  readonly onRequestDelete: (id: string) => void;
  readonly onCancelDelete: () => void;
  readonly onConfirmDelete: (id: string) => void;
}

function CommentItem({
  entry,
  confirmingDelete,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}: CommentItemProps) {
  return (
    <li className="group flex gap-2.5">
      <Avatar src={entry.user.image} name={entry.user.name} size="sm" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-sm">
          <span className="font-medium">{entry.user.name}</span>
          <time
            className="text-xs text-faint"
            suppressHydrationWarning
            title={new Date(entry.at).toLocaleString()}
          >
            {timeAgo(entry.at)}
          </time>
          {entry.canDelete && (
            <div className="ml-auto flex items-center gap-1">
              {confirmingDelete ? (
                <>
                  <button
                    type="button"
                    onClick={() => onConfirmDelete(entry.id)}
                    className="rounded bg-danger-soft px-1.5 py-0.5 text-xs font-medium text-danger hover:opacity-90"
                  >
                    Delete
                  </button>
                  <button
                    type="button"
                    onClick={onCancelDelete}
                    className="rounded px-1.5 py-0.5 text-xs text-muted hover:bg-hover hover:text-fg"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => onRequestDelete(entry.id)}
                  className="text-faint opacity-0 transition-opacity hover:text-danger focus-visible:opacity-100 group-hover:opacity-100"
                  aria-label="Delete comment"
                >
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </div>
        <CommentBody body={entry.body} />
      </div>
    </li>
  );
}

interface EntryListProps {
  readonly entries: ActivityEntry[];
  readonly loaded: boolean;
  readonly filter: Filter;
  readonly confirmDeleteId: string | null;
  readonly onRequestDelete: (id: string) => void;
  readonly onCancelDelete: () => void;
  readonly onConfirmDelete: (id: string) => void;
}

function ActivityEntryList({
  entries,
  loaded,
  filter,
  confirmDeleteId,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}: EntryListProps) {
  if (loaded && entries.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-8 text-center">
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-hover text-faint">
          <MessageSquare size={18} />
        </div>
        <p className="text-sm text-muted">
          {filter === "changes"
            ? "No changes recorded yet."
            : "No comments yet. Start the conversation."}
        </p>
      </div>
    );
  }

  return (
    <ul className="flex flex-col gap-3">
      {entries.map((e) =>
        e.kind === "comment" ? (
          <CommentItem
            key={e.id}
            entry={e}
            confirmingDelete={confirmDeleteId === e.id}
            onRequestDelete={onRequestDelete}
            onCancelDelete={onCancelDelete}
            onConfirmDelete={onConfirmDelete}
          />
        ) : (
          <li key={e.id} className="flex items-center gap-2 pl-1 text-xs text-muted">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-border-strong" aria-hidden />
            <span className="min-w-0">
              <span className="font-medium text-fg">{e.user.name ?? "Someone"}</span> {e.text}{" "}
              <time
                className="text-faint"
                suppressHydrationWarning
                title={new Date(e.at).toLocaleString()}
              >
                · {timeAgo(e.at)}
              </time>
            </span>
          </li>
        ),
      )}
    </ul>
  );
}

interface ComposerHeaderProps {
  readonly mode: ComposerMode;
  readonly onModeChange: (mode: ComposerMode) => void;
  readonly uploading: boolean;
  readonly onAttachClick: () => void;
}

function CommentComposerHeader({
  mode,
  onModeChange,
  uploading,
  onAttachClick,
}: ComposerHeaderProps) {
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="flex items-center gap-0.5" role="group" aria-label="Comment mode">
        {(["write", "preview"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            aria-pressed={mode === tab}
            onClick={() => onModeChange(tab)}
            className={`rounded-md px-2 py-0.5 text-xs font-medium transition-colors ${
              mode === tab ? "bg-accent-soft text-accent" : "text-muted hover:bg-hover hover:text-fg"
            }`}
          >
            {tab === "write" ? "Write" : "Preview"}
          </button>
        ))}
      </div>

      <button
        type="button"
        onClick={onAttachClick}
        disabled={uploading}
        className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-muted transition-colors hover:bg-hover hover:text-fg disabled:opacity-50"
        aria-label="Attach image or PDF"
      >
        {uploading ? (
          <Loader2 size={12} className="animate-spin" aria-hidden="true" />
        ) : (
          <Paperclip size={12} aria-hidden="true" />
        )}
        <span>{uploading ? "Uploading…" : "Attach"}</span>
      </button>
    </div>
  );
}

interface CommentComposerProps {
  readonly projectId: string;
  readonly nodeId: string;
  readonly draft: string;
  readonly setDraft: (next: string) => void;
  readonly members: MemberInfo[];
  readonly sending: boolean;
  readonly error: string;
  readonly setError: (msg: string) => void;
  readonly onSend: () => void;
}

interface CommentUploadConfig {
  projectId: string;
  nodeId: string;
  draft: string;
  setDraft: (next: string) => void;
  setError: (msg: string) => void;
  onSuccess: () => void;
}

function useCommentUploader(config: CommentUploadConfig) {
  const [uploading, setUploading] = useState(false);

  const upload = async (rawFiles: File[]) => {
    const files = rawFiles.filter(isSupportedInlineFile);
    if (files.length === 0) {
      config.setError("Only PNG, JPEG, GIF, WebP images and PDF files are supported.");
      return;
    }

    setUploading(true);
    config.setError("");
    try {
      const snippets: string[] = [];
      for (const file of files) {
        const uploaded = await uploadInlineAttachment(config.projectId, file, config.nodeId);
        snippets.push(markdownForUpload(uploaded));
      }
      const prefix = config.draft && !config.draft.endsWith("\n") ? "\n" : "";
      config.setDraft(`${config.draft}${prefix}${snippets.join("\n")}\n`);
      config.onSuccess();
    } catch (err) {
      config.setError(err instanceof Error ? err.message : "Failed to upload attachment.");
    } finally {
      setUploading(false);
    }
  };

  return { uploading, upload };
}

interface CommentComposerFieldProps {
  readonly mode: ComposerMode;
  readonly draft: string;
  readonly previewBody: string;
  readonly members: MemberInfo[];
  readonly setDraft: (next: string) => void;
  readonly onSend: () => void;
}

function CommentComposerField({
  mode,
  draft,
  previewBody,
  members,
  setDraft,
  onSend,
}: CommentComposerFieldProps) {
  if (mode === "preview") {
    return (
      <div className="min-h-[72px] rounded-lg border border-border bg-bg/50 px-3 py-2">
        <MarkdownView compact content={previewBody} emptyText="Nothing to preview yet." />
      </div>
    );
  }
  return (
    <>
      <label htmlFor="new-comment" className="sr-only">Write a comment</label>
      <MentionTextarea
        id="new-comment"
        value={draft}
        onChange={setDraft}
        members={members}
        onSubmit={onSend}
        maxLength={4000}
        placeholder="Write a comment… Markdown supported, use @ to mention, Ctrl+Enter to send"
      />
    </>
  );
}

function CommentComposer({
  projectId,
  nodeId,
  draft,
  setDraft,
  members,
  sending,
  error,
  setError,
  onSend,
}: CommentComposerProps) {
  const [mode, setMode] = useState<ComposerMode>("write");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const memberCandidates = useMemo(
    () => members.map((m) => ({ id: m.id, name: m.name || m.email || "" })),
    [members],
  );
  const previewBody = useMemo(
    () => (mode === "preview" ? convertMentions(draft, memberCandidates) : ""),
    [draft, memberCandidates, mode],
  );
  const { uploading, upload } = useCommentUploader({
    projectId,
    nodeId,
    draft,
    setDraft,
    setError,
    onSuccess: () => setMode("write"),
  });

  return (
    <div
      className="flex flex-col gap-2"
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
      onDrop={(e) => {
        const files = Array.from(e.dataTransfer.files || []);
        if (files.length === 0) return;
        e.preventDefault();
        void upload(files);
      }}
    >
      <CommentComposerHeader
        mode={mode}
        onModeChange={setMode}
        uploading={uploading}
        onAttachClick={() => fileInputRef.current?.click()}
      />
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPTED_INLINE_ACCEPT}
        multiple
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = "";
          if (files.length > 0) void upload(files);
        }}
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />
      <CommentComposerField
        mode={mode}
        draft={draft}
        previewBody={previewBody}
        members={members}
        setDraft={setDraft}
        onSend={onSend}
      />
      {error && <p className="text-xs text-danger" role="alert">{error}</p>}
      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={onSend} loading={sending} disabled={!draft.trim() || uploading} icon={<Send size={13} />}>
          Comment
        </Button>
      </div>
    </div>
  );
}

interface ActivityTabProps {
  readonly projectId: string;
  readonly nodeId: string;
  readonly canComment: boolean;
  readonly onCountChange?: (count: number) => void;
}

function useActivityFeed(projectId: string, nodeId: string, onCountChange?: (count: number) => void) {
  const { subscribe } = useRealtime();
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    const [comments, history] = await Promise.all([
      getComments(projectId, nodeId),
      getHistoryForNode(projectId, nodeId),
    ]);
    setEntries(mergeActivity(comments, history as unknown as Parameters<typeof mergeActivity>[1]));
    setLoaded(true);
    onCountChange?.(comments.length);
  }, [projectId, nodeId, onCountChange]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(
    () => subscribe((event) => { if (event.nodeId === nodeId || event.resync) void load(); }),
    [subscribe, nodeId, load],
  );

  return { entries, loaded, reload: load };
}

/** Everything that happened to an item, comments and changes together, with a box to add a comment. */
export function ActivityTab({ projectId, nodeId, canComment, onCountChange }: ActivityTabProps) {
  const { members } = useProject();
  const { entries, loaded, reload } = useActivityFeed(projectId, nodeId, onCountChange);
  const [filter, setFilter] = useState<Filter>("all");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const lastCount = useRef(0);

  const shown = useMemo(
    () => entries.filter((e) => filter === "all" || (filter === "comments" ? e.kind === "comment" : e.kind === "event")),
    [entries, filter],
  );

  useEffect(() => {
    if (shown.length > lastCount.current) endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    lastCount.current = shown.length;
  }, [shown.length]);

  const send = async () => {
    if (!draft.trim() || sending) return;
    setSending(true);
    setError("");
    const body = convertMentions(draft, members.map((m) => ({ id: m.id, name: m.name || m.email || "" })));
    const result = await addComment(projectId, nodeId, body);
    setSending(false);
    if (result.error) { setError(result.error); return; }
    setDraft("");
    await reload();
  };

  const remove = async (entryId: string) => {
    setConfirmDeleteId(null);
    const result = await deleteComment(projectId, entryId.replace(/^c-/, ""));
    if (result.error) setError(result.error);
    await reload();
  };

  return (
    <div className="flex flex-col gap-4">
      <ActivityFilterBar filter={filter} onChange={setFilter} />
      <ActivityEntryList
        entries={shown}
        loaded={loaded}
        filter={filter}
        confirmDeleteId={confirmDeleteId}
        onRequestDelete={setConfirmDeleteId}
        onCancelDelete={() => setConfirmDeleteId(null)}
        onConfirmDelete={(id) => void remove(id)}
      />
      <div ref={endRef} />
      {canComment ? (
        <CommentComposer
          projectId={projectId}
          nodeId={nodeId}
          draft={draft}
          setDraft={setDraft}
          members={members}
          sending={sending}
          error={error}
          setError={setError}
          onSend={() => void send()}
        />
      ) : (
        <p className="text-center text-xs text-faint">Comments are closed on archived projects.</p>
      )}
    </div>
  );
}
