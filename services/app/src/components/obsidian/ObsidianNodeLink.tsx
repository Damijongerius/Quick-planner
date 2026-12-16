"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { BookOpen, ExternalLink, FilePlus2, Save, Sparkles } from "lucide-react";
import { updateNode } from "@/lib/actions";
import type { ImportItem, ItemStatus } from "@/lib/importer/types";
import { serializeObsidianNote } from "@/lib/obsidian/frontmatter";
import { buildObsidianNewUri, buildObsidianOpenUri, defaultNotePath } from "@/lib/obsidian/uri";
import type { Node } from "@/lib/types";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";

export interface ObsidianNodeLinkProps {
  readonly projectId: string;
  readonly projectName: string;
  readonly node: Node;
  readonly vaultName?: string | null;
  readonly isReadOnly?: boolean;
  readonly onPathSaved?: (path: string | null) => void;
}

const VALID_STATUSES = new Set<ItemStatus>(["TODO", "IN_PROGRESS", "REVIEW", "DONE"]);

function toDateOnly(value: string | Date | null | undefined): string | undefined {
  if (!value) return undefined;
  const iso = value instanceof Date ? value.toISOString() : String(value);
  return iso.slice(0, 10);
}

function extractScalarFields(content: Record<string, unknown> | null): Record<string, string | number | boolean> {
  const fields: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(content ?? {})) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      fields[k] = v;
    }
  }
  return fields;
}

function nodeToImportItem(node: Node): ImportItem {
  const fields = extractScalarFields(node.content);
  const status = VALID_STATUSES.has(node.status as ItemStatus) ? (node.status as ItemStatus) : undefined;
  const assignee = node.assignee?.email || node.assignee?.name || undefined;
  const startDate = toDateOnly(node.startDate);
  const endDate = toDateOnly(node.endDate);

  const item: ImportItem = { ref: node.id, title: node.title };
  if (node.description) item.description = node.description;
  if (node.type?.name) item.type = node.type.name;
  if (status) item.status = status;
  else item.rawStatus = node.status;
  if (assignee) item.assignee = assignee;
  if (startDate) item.startDate = startDate;
  if (endDate) item.endDate = endDate;
  if (Object.keys(fields).length > 0) item.fields = fields;
  if (node.isArchived) item.archived = true;
  return item;
}

function buildPrefilledMarkdown(node: Node, projectId: string, projectName: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const itemUrl = origin ? `${origin}/project/${projectId}/backlog?nodeId=${node.id}` : undefined;
  const parentNoteName = node.parentLinks?.[0]?.parentNode?.title;
  const blockerNoteNames = (node.blockedBy ?? [])
    .map((dep) => dep.blockingNode?.title)
    .filter((title): title is string => Boolean(title));

  return serializeObsidianNote(nodeToImportItem(node), {
    projectName,
    itemUrl,
    parentNoteName,
    blockerNoteNames,
  });
}

function launchObsidianUri(uri: string): void {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol !== "obsidian:") return;
    window.location.assign(parsed.toString());
  } catch {
    // Ignore malformed URI strings.
  }
}

interface ActionLinksProps {
  readonly openUri: string | null;
  readonly createUri: string | null;
}

function ObsidianActionLinks({ openUri, createUri }: ActionLinksProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {openUri && (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          icon={<ExternalLink size={12} />}
          data-obsidian-uri={openUri}
          title={openUri}
          onClick={() => launchObsidianUri(openUri)}
        >
          Open in Obsidian
        </Button>
      )}
      {createUri && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          icon={<FilePlus2 size={12} />}
          data-obsidian-uri={createUri}
          title="Create a pre-filled note in Obsidian"
          onClick={() => launchObsidianUri(createUri)}
        >
          Create in Obsidian
        </Button>
      )}
    </div>
  );
}

interface PathControlsProps {
  readonly pathValue: string;
  readonly suggestedPath: string;
  readonly isReadOnly: boolean;
  readonly isDirty: boolean;
  readonly saving: boolean;
  readonly onChange: (next: string) => void;
  readonly onSave: () => void;
}

function PathControls({
  pathValue,
  suggestedPath,
  isReadOnly,
  isDirty,
  saving,
  onChange,
  onSave,
}: PathControlsProps) {
  return (
    <div className="flex items-center gap-1.5">
      <Input
        aria-label="Obsidian note path"
        variant="planner"
        value={pathValue}
        onChange={(e) => onChange(e.target.value)}
        placeholder={suggestedPath}
        disabled={isReadOnly}
        maxLength={300}
        className="min-w-0 flex-1 text-xs"
      />
      {!isReadOnly && !pathValue.trim() && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => onChange(suggestedPath)}
          icon={<Sparkles size={12} />}
          title="Use suggested path"
        >
          Suggest
        </Button>
      )}
      {!isReadOnly && isDirty && (
        <Button type="button" size="sm" variant="secondary" loading={saving} onClick={onSave} icon={<Save size={12} />}>
          Save
        </Button>
      )}
    </div>
  );
}

interface ObsidianUriArgs {
  readonly vault: string;
  readonly effectivePath: string;
  readonly suggestedPath: string;
  readonly node: Node;
  readonly projectId: string;
  readonly projectName: string;
}

function useObsidianUris({
  vault,
  effectivePath,
  suggestedPath,
  node,
  projectId,
  projectName,
}: ObsidianUriArgs): { openUri: string | null; createUri: string | null } {
  const openUri = useMemo(
    () => (vault && effectivePath ? buildObsidianOpenUri(vault, effectivePath) : null),
    [vault, effectivePath]
  );
  const createUri = useMemo(() => {
    if (!vault) return null;
    return buildObsidianNewUri({
      vault,
      fileName: effectivePath || suggestedPath,
      content: buildPrefilledMarkdown(node, projectId, projectName),
    });
  }, [vault, effectivePath, suggestedPath, node, projectId, projectName]);
  return { openUri, createUri };
}

function MissingVaultHint({ projectId }: Readonly<{ projectId: string }>) {
  return (
    <p className="mt-2 text-xs text-muted">
      Configure a vault name in{" "}
      <Link href={`/project/${projectId}/settings/integrations`} className="text-accent underline">
        Settings → Integrations
      </Link>{" "}
      to open or create linked notes in Obsidian.
    </p>
  );
}

export function ObsidianNodeLink({
  projectId,
  projectName,
  node,
  vaultName,
  isReadOnly = false,
  onPathSaved,
}: ObsidianNodeLinkProps) {
  const serverPath = node.obsidianPath ?? "";
  const [draft, setDraft] = useState<{ nodeId: string; serverPath: string; value: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ nodeId: string; kind: "ok" | "error"; text: string } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  const isActiveDraft = draft?.nodeId === node.id && draft?.serverPath === serverPath;
  const pathValue = isActiveDraft ? draft.value : serverPath;
  const suggestedPath = useMemo(() => defaultNotePath(node.title || "Untitled", projectName), [node.title, projectName]);
  const cleanVault = vaultName?.trim() ?? "";
  const effectivePath = pathValue.trim();
  const { openUri, createUri } = useObsidianUris({ vault: cleanVault, effectivePath, suggestedPath, node, projectId, projectName });

  const handleSave = async () => {
    if (isReadOnly) return;
    setSaving(true);
    setFeedback(null);
    const nextPath = effectivePath || null;
    const result = await updateNode(projectId, node.id, { obsidianPath: nextPath });
    setSaving(false);
    if (result.error) { setFeedback({ nodeId: node.id, kind: "error", text: result.error }); return; }
    onPathSaved?.(nextPath);
    setFeedback({ nodeId: node.id, kind: "ok", text: nextPath ? "Note path saved." : "Note link cleared." });
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setFeedback(null), 2000);
  };

  const activeFeedback = feedback?.nodeId === node.id ? feedback : null;

  return (
    <div className="rounded-lg border border-border bg-bg p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
          <BookOpen size={13} className="text-accent" />
          Obsidian note
        </span>
        {cleanVault && <span className="truncate text-xs text-faint" title={cleanVault}>Vault: {cleanVault}</span>}
      </div>

      {!cleanVault ? (
        <MissingVaultHint projectId={projectId} />
      ) : (
        <div className="mt-2.5 flex flex-col gap-2.5">
          <PathControls
            pathValue={pathValue}
            suggestedPath={suggestedPath}
            isReadOnly={isReadOnly}
            isDirty={effectivePath !== serverPath.trim()}
            saving={saving}
            onChange={(value) => setDraft({ nodeId: node.id, serverPath, value })}
            onSave={handleSave}
          />
          <ObsidianActionLinks openUri={openUri} createUri={createUri} />
          {activeFeedback && (
            <p role={activeFeedback.kind === "error" ? "alert" : "status"} className={`text-xs ${activeFeedback.kind === "error" ? "text-danger" : "text-success"}`}>
              {activeFeedback.text}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
