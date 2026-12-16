"use client";

import React, { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Download,
  FileJson,
  FileSpreadsheet,
  FileUp,
  LayoutTemplate,
  Trash2,
  Upload,
} from "lucide-react";
import { deleteTemplate, importItems, saveProjectAsTemplate, type ImportResult } from "@/lib/actions";
import { buildPlan, describePlan } from "@/lib/importer/plan";
import type { TemplateInfo } from "@/lib/importer/templates";
import { IMPORT_LIMITS, type ImportPlan, type ParsedImport } from "@/lib/importer/types";
import { parseObsidianUpload } from "@/lib/obsidian/vaultImport";
import { STATUS_OPTIONS } from "@/lib/statusMeta";
import { useProject } from "../ProjectContext";
import { PageHeader } from "../PageHeader";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { Input } from "../ui/Input";
import { ImportWizard } from "./ImportWizard";

interface Props {
  readonly projectId: string;
  readonly people: { email: string | null; name: string | null }[];
  readonly existingTypes: string[];
  readonly myTemplates: TemplateInfo[];
}

function Card({ title, hint, children }: Readonly<{ title: string; hint?: string; children: React.ReactNode }>) {
  return (
    <section className="rounded-lg border border-border bg-panel p-5">
      <h2 className="text-base font-semibold">{title}</h2>
      {hint && <p className="mt-1 text-sm text-muted">{hint}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function ObsidianImportDone({
  projectId,
  summary,
  onReset,
}: Readonly<{ projectId: string; summary: NonNullable<ImportResult["summary"]>; onReset: () => void }>) {
  return (
    <div className="rounded-lg border border-border bg-bg p-4" role="status">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <CheckCircle2 size={16} className="text-success" />
        Imported {summary.created} Obsidian note{summary.created === 1 ? "" : "s"}
      </p>
      <ul className="mt-2 list-inside list-disc text-xs text-muted">
        {summary.typesCreated.length > 0 && <li>New item types: {summary.typesCreated.join(", ")}</li>}
        {summary.sprintsCreated > 0 && <li>{summary.sprintsCreated} new sprint{summary.sprintsCreated === 1 ? "" : "s"}</li>}
        {summary.links > 0 && <li>{summary.links} parent link{summary.links === 1 ? "" : "s"}</li>}
        {summary.dependencies > 0 && <li>{summary.dependencies} dependenc{summary.dependencies === 1 ? "y" : "ies"}</li>}
      </ul>
      {summary.warnings.map((w) => (
        <p key={w} className="mt-2 flex gap-1.5 text-xs text-warning">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          {w}
        </p>
      ))}
      <div className="mt-4 flex gap-2">
        <Link href={`/project/${projectId}/backlog`} className="button-base button-primary button-sm no-underline">
          Open the backlog
        </Link>
        <Button type="button" size="sm" variant="ghost" onClick={onReset}>
          Import more notes
        </Button>
      </div>
    </div>
  );
}

interface ObsidianPreviewProps {
  readonly label: string;
  readonly plan: ImportPlan;
  readonly warnings: string[];
  readonly defaultType: string;
  readonly busy: boolean;
  readonly onDefaultTypeChange: (val: string) => void;
  readonly onImport: () => void;
  readonly onReset: () => void;
}

function ObsidianPreviewBox({
  label,
  plan,
  warnings,
  defaultType,
  busy,
  onDefaultTypeChange,
  onImport,
  onReset,
}: ObsidianPreviewProps) {
  const summary = describePlan(plan);
  const metaParts = [
    `${summary.items} item${summary.items === 1 ? "" : "s"}`,
    summary.sprints > 0 ? `${summary.sprints} sprint${summary.sprints === 1 ? "" : "s"}` : "",
    summary.links > 0 ? `${summary.links} parent link${summary.links === 1 ? "" : "s"}` : "",
    summary.dependencies > 0 ? `${summary.dependencies} blocked` : "",
  ].filter(Boolean);

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border bg-bg p-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <BookOpen size={15} className="text-accent" />
        <span className="font-medium">{label}</span>
        <span className="text-muted">{metaParts.join(" · ")}</span>
        <button type="button" onClick={onReset} className="ml-auto text-xs text-muted underline hover:text-fg">
          Clear
        </button>
      </div>

      <div className="max-w-xs">
        <label htmlFor="obsidian-default-type" className="form-field-label">Default type for untyped notes</label>
        <Input id="obsidian-default-type" className="mt-1" value={defaultType} onChange={(e) => onDefaultTypeChange(e.target.value)} maxLength={120} />
      </div>

      <div className="overflow-x-auto rounded border border-border bg-panel">
        <table className="w-full text-left text-xs">
          <thead className="text-muted">
            <tr>
              <th className="px-3 py-1.5 font-medium">Title</th>
              <th className="px-2 py-1.5 font-medium">Type</th>
              <th className="px-2 py-1.5 font-medium">Status</th>
              <th className="px-2 py-1.5 font-medium">Sprint</th>
            </tr>
          </thead>
          <tbody>
            {plan.items.slice(0, 8).map((item) => (
              <tr key={item.ref} className="border-t border-border">
                <td className="max-w-[240px] truncate px-3 py-1.5">{item.title}</td>
                <td className="px-2 py-1.5 text-muted">{item.type ?? defaultType}</td>
                <td className="px-2 py-1.5 text-muted">{STATUS_OPTIONS.find((o) => o.value === item.status)?.label ?? item.status}</td>
                <td className="px-2 py-1.5 text-muted">{item.sprint ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {plan.items.length > 8 && (
          <p className="border-t border-border px-3 py-1.5 text-xs text-faint">…and {plan.items.length - 8} more</p>
        )}
      </div>

      {warnings.map((w) => (
        <p key={w} className="flex gap-1.5 text-xs text-warning">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          {w}
        </p>
      ))}

      <div className="flex items-center gap-2">
        <Button type="button" loading={busy} onClick={onImport}>
          Import {summary.items} note{summary.items === 1 ? "" : "s"}
        </Button>
        <Button type="button" variant="ghost" onClick={onReset}>Cancel</Button>
      </div>
    </div>
  );
}

function ObsidianDropZone({
  inputRef,
  onFiles,
}: Readonly<{ inputRef: React.RefObject<HTMLInputElement | null>; onFiles: (files: FileList | null) => void }>) {
  const [dragging, setDragging] = useState(false);
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => { e.preventDefault(); setDragging(false); onFiles(e.dataTransfer.files); }}
      className={`flex flex-col items-center gap-2.5 rounded-lg border border-dashed px-5 py-7 text-center transition-colors ${dragging ? "border-accent bg-accent-soft" : "border-border-strong"}`}
    >
      <span className="flex h-9 w-9 items-center justify-center rounded-full bg-hover"><Upload size={16} /></span>
      <p className="text-sm">Drop Obsidian Markdown notes (.md) or a vault archive (.zip) here, or</p>
      <input ref={inputRef} id="obsidian-import-files" type="file" multiple accept=".md,.zip,text/markdown,application/zip" className="sr-only" onChange={(e) => onFiles(e.target.files)} />
      <label htmlFor="obsidian-import-files" className="button-base button-secondary button-sm cursor-pointer">
        <FileUp size={13} /> Choose .md or .zip files
      </label>
      <p className="text-xs text-faint">YAML frontmatter, # headings, [[Parent]] and [[Blocked by]] wikilinks are mapped automatically.</p>
    </div>
  );
}

function ObsidianImportSection({
  projectId,
  existingTypes,
  isReadOnly,
}: Readonly<{ projectId: string; existingTypes: string[]; isReadOnly: boolean }>) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [label, setLabel] = useState("");
  const [parsed, setParsed] = useState<ParsedImport | null>(null);
  const [defaultType, setDefaultType] = useState(existingTypes[0] || "Task");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);

  const plan = useMemo(
    () => (parsed ? buildPlan(parsed, { statusMap: {}, typeMap: {}, defaultType: defaultType.trim() || "Task" }) : null),
    [parsed, defaultType]
  );

  const reset = () => {
    setParsed(null); setLabel(""); setError(""); setResult(null);
    if (inputRef.current) inputRef.current.value = "";
  };

  const loadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setError(""); setResult(null);
    const files = Array.from(fileList);
    if (files.reduce((sum, f) => sum + f.size, 0) > IMPORT_LIMITS.fileBytes) {
      setError(`Selected files exceed the ${IMPORT_LIMITS.fileBytes / 1024 / 1024} MB limit.`);
      return;
    }
    const entries = await Promise.all(files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
    const next = parseObsidianUpload(entries);
    setLabel(files.length === 1 ? files[0].name : `${files.length} files`);
    setParsed(next);
    if (next.items.length === 0) setError(next.warnings[0] ?? "No Markdown notes were found in the selection.");
  };

  const handleImport = async () => {
    if (!plan || plan.items.length === 0) return;
    setBusy(true); setError("");
    const out = await importItems(projectId, plan);
    setBusy(false);
    if (out.error) { setError(out.error); return; }
    setResult(out);
    router.refresh();
  };

  if (isReadOnly) return <p className="text-sm text-muted">You have view-only access, so you can&apos;t import Obsidian notes into this project.</p>;
  if (result?.summary) return <ObsidianImportDone projectId={projectId} summary={result.summary} onReset={reset} />;

  return (
    <div className="flex flex-col gap-4">
      <ObsidianDropZone inputRef={inputRef} onFiles={(files) => void loadFiles(files)} />
      {parsed && parsed.items.length > 0 && plan && (
        <ObsidianPreviewBox
          label={label}
          plan={plan}
          warnings={parsed.warnings}
          defaultType={defaultType}
          busy={busy}
          onDefaultTypeChange={setDefaultType}
          onImport={handleImport}
          onReset={reset}
        />
      )}
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
    </div>
  );
}

function TemplateList({ templates, onDeleted }: Readonly<{ templates: TemplateInfo[]; onDeleted: () => void }>) {
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const handleConfirmDelete = async (id: string) => {
    setDeletingId(id);
    await deleteTemplate(id);
    setDeletingId(null);
    setConfirmId(null);
    onDeleted();
  };

  if (templates.length === 0) return null;

  return (
    <div className="mt-6">
      <h3 className="mb-2 text-sm font-medium">Your templates</h3>
      <ul className="divide-y divide-border rounded-md border border-border">
        {templates.map((t) => (
          <li key={t.id} className="flex items-center gap-3 px-3 py-2 text-sm">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{t.name}</span>
              <span className="block truncate text-xs text-muted">{t.summary}</span>
            </span>
            {confirmId === t.id ? (
              <div className="flex items-center gap-1.5">
                <Button type="button" size="sm" variant="danger" loading={deletingId === t.id} onClick={() => handleConfirmDelete(t.id)}>Delete</Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmId(null)}>Cancel</Button>
              </div>
            ) : (
              <button type="button" className="icon-button hover:!text-danger" aria-label={`Delete template ${t.name}`} onClick={() => setConfirmId(t.id)}>
                <Trash2 size={14} />
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function SaveTemplateSection({
  projectId,
  projectName,
  myTemplates,
}: Readonly<{ projectId: string; projectName: string; myTemplates: TemplateInfo[] }>) {
  const router = useRouter();
  const [name, setName] = useState(`${projectName} template`.slice(0, 120));
  const [description, setDescription] = useState("");
  const [withItems, setWithItems] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    const result = await saveProjectAsTemplate(projectId, name, description, withItems);
    setBusy(false);
    if (result.error) { setMessage({ kind: "error", text: result.error }); return; }
    setMessage({ kind: "ok", text: `Saved “${name}”. Pick it when you create a new project.` });
    router.refresh();
  };

  return (
    <Card title="Save as template" hint="Keep this project's item types, fields and rules so a new project can start from them. Templates are private to you.">
      <form onSubmit={save} className="flex max-w-lg flex-col gap-3">
        <div>
          <label htmlFor="template-name" className="form-field-label">Template name</label>
          <Input id="template-name" className="mt-1" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
        </div>
        <div>
          <label htmlFor="template-desc" className="form-field-label">Description</label>
          <Input id="template-desc" className="mt-1" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} placeholder="Optional" />
        </div>
        <Checkbox checked={withItems} onChange={(e) => setWithItems(e.target.checked)} label="Also keep the items (titles and structure only, up to 300)" />
        {message && (
          <p role={message.kind === "error" ? "alert" : "status"} className={`text-sm ${message.kind === "error" ? "text-danger" : "text-success"}`}>
            {message.text}
          </p>
        )}
        <div>
          <Button type="submit" loading={busy} icon={<LayoutTemplate size={14} />}>Save template</Button>
        </div>
      </form>
      <TemplateList templates={myTemplates} onDeleted={() => router.refresh()} />
    </Card>
  );
}

export function DataPanel({ projectId, people, existingTypes, myTemplates }: Props) {
  const { isReadOnly, project } = useProject();

  return (
    <div className="flex flex-col gap-6 pb-12">
      <PageHeader title="Import & export" description="Bring work in from another tool, take it with you, or reuse this project's structure." />

      <Card title="Export" hint="Everything stays yours. JSON contains the whole project and can be imported again; CSV opens in any spreadsheet; Obsidian exports a ready-to-open Markdown vault.">
        <div className="flex flex-wrap gap-3">
          <a className="button-base button-secondary button-md no-underline" href={`/api/projects/${projectId}/export?format=json`} download>
            <FileJson size={15} /> Download JSON <span className="text-xs text-muted">(whole project)</span>
          </a>
          <a className="button-base button-secondary button-md no-underline" href={`/api/projects/${projectId}/export?format=csv`} download>
            <FileSpreadsheet size={15} /> Download CSV <span className="text-xs text-muted">(items)</span>
          </a>
          <a className="button-base button-secondary button-md no-underline" href={`/api/projects/${projectId}/export?format=obsidian`} download>
            <BookOpen size={15} /> Download Obsidian Vault (.zip) <span className="text-xs text-muted">(Markdown)</span>
          </a>
        </div>
      </Card>

      <Card title="Import from Obsidian (.md / .zip)" hint="Import one or more Obsidian Markdown notes or a zipped vault folder. YAML frontmatter and wikilinks are preserved.">
        <ObsidianImportSection projectId={projectId} existingTypes={existingTypes} isReadOnly={isReadOnly} />
      </Card>

      <Card title="Import" hint="Add items from Jira, Linear, Asana, Trello or any CSV. You see a preview and choose how statuses and types map before anything is created.">
        {isReadOnly ? (
          <p className="text-sm text-muted">You have view-only access, so you can&apos;t import into this project.</p>
        ) : (
          <ImportWizard projectId={projectId} people={people} existingTypes={existingTypes} />
        )}
      </Card>

      <SaveTemplateSection projectId={projectId} projectName={project.name} myTemplates={myTemplates} />
      <p className="flex items-center gap-1.5 text-xs text-faint">
        <Download size={12} /> Exports include every item, including archived ones.
      </p>
    </div>
  );
}
