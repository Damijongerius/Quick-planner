"use client";

import React from "react";
import { AlertTriangle, ChevronDown, FileUp } from "lucide-react";
import { CSV_FIELD_LABELS, type ColumnMapping, type CsvField } from "@/lib/importer/formats";
import { matchPerson, type StatusChoice, type describePlan } from "@/lib/importer/plan";
import type { ImportPlan, ItemStatus, ParsedImport } from "@/lib/importer/types";
import { STATUS_OPTIONS } from "@/lib/statusMeta";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import type { ImportPerson } from "./useImportWizard";

const SOURCE_NAME: Record<string, string> = {
  jira: "Jira (CSV)",
  linear: "Linear (CSV)",
  asana: "Asana (CSV)",
  trello: "Trello (JSON)",
  "quick-planner": "Quick Planner export",
  csv: "CSV file",
};

const FIELD_ORDER: CsvField[] = [
  "title", "ref", "description", "type", "status", "parent",
  "assignee", "sprint", "startDate", "endDate", "completedAt", "blockedBy",
];

type PlanSummary = ReturnType<typeof describePlan>;

function formatCounts(summary: PlanSummary): string {
  const parts = [`${summary.items} item${summary.items === 1 ? "" : "s"}`];
  if (summary.sprints > 0) parts.push(`${summary.sprints} sprint${summary.sprints === 1 ? "" : "s"}`);
  if (summary.links > 0) parts.push(`${summary.links} nested`);
  if (summary.dependencies > 0) {
    parts.push(`${summary.dependencies} ${summary.dependencies === 1 ? "dependency" : "dependencies"}`);
  }
  return parts.join(" · ");
}

function FileSummaryBanner({
  fileName,
  source,
  summary,
  onReset,
}: Readonly<{
  fileName: string;
  source: string;
  summary: PlanSummary | null;
  onReset: () => void;
}>) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-panel px-4 py-3 text-sm">
      <FileUp size={16} className="text-muted" />
      <span className="font-medium">{fileName}</span>
      <span className="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent" data-testid="import-source">
        {SOURCE_NAME[source]}
      </span>
      {summary && (
        <span className="text-muted" data-testid="import-counts">
          {formatCounts(summary)}
        </span>
      )}
      <button type="button" onClick={onReset} className="ml-auto text-xs text-muted underline hover:text-fg">
        Choose another file
      </button>
    </div>
  );
}

function ColumnMappingSection({
  headers,
  mapping,
  onSetField,
  onToggleCustom,
}: Readonly<{
  headers: string[];
  mapping: ColumnMapping;
  onSetField: (field: CsvField, header: string) => void;
  onToggleCustom: (header: string) => void;
}>) {
  const uniqueHeaders = [...new Set(headers)];
  const mappedHeaders = new Set(Object.values(mapping.fields));
  const customCandidates = uniqueHeaders.filter((h) => !mappedHeaders.has(h));

  return (
    <section aria-label="Columns" className="rounded-lg border border-border bg-panel p-4">
      <h3 className="mb-1 text-sm font-semibold">Columns</h3>
      <p className="mb-3 text-xs text-muted">We matched your columns automatically. Change anything that looks wrong.</p>
      <div className="grid gap-x-4 gap-y-2.5 sm:grid-cols-2">
        {FIELD_ORDER.map((field) => (
          <div key={field} className="flex items-center gap-2">
            <label htmlFor={`map-${field}`} className="w-28 shrink-0 text-sm text-muted">
              {CSV_FIELD_LABELS[field]}
            </label>
            <select
              id={`map-${field}`}
              className="input-planner"
              value={mapping.fields[field] ?? ""}
              onChange={(e) => onSetField(field, e.target.value)}
            >
              <option value="">{field === "title" ? "Choose a column…" : "Not in the file"}</option>
              {uniqueHeaders.map((h) => (
                <option key={h} value={h}>{h}</option>
              ))}
            </select>
          </div>
        ))}
      </div>
      <details className="mt-3 text-sm">
        <summary className="flex cursor-pointer items-center gap-1 text-muted">
          <ChevronDown size={14} /> Keep other columns as custom fields
          {mapping.custom.length > 0 ? ` (${mapping.custom.length})` : ""}
        </summary>
        <ul className="mt-2 flex flex-wrap gap-2">
          {customCandidates.map((h) => (
            <li key={h}>
              <label className="flex items-center gap-1.5 rounded-full border border-border px-2.5 py-0.5 text-xs">
                <input type="checkbox" checked={mapping.custom.includes(h)} onChange={() => onToggleCustom(h)} /> {h}
              </label>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

function StatusMappingSection({
  statuses,
  statusMap,
  onChangeStatus,
}: Readonly<{
  statuses: StatusChoice[];
  statusMap: Record<string, ItemStatus>;
  onChangeStatus: (raw: string, status: ItemStatus) => void;
}>) {
  if (statuses.length === 0) return null;

  return (
    <section aria-label="Statuses" className="rounded-lg border border-border bg-panel p-4">
      <h3 className="mb-1 text-sm font-semibold">Statuses</h3>
      <p className="mb-3 text-xs text-muted">Quick Planner has four statuses. Tell us where each of yours belongs.</p>
      <ul className="grid gap-2">
        {statuses.map((s) => (
          <li key={s.raw} className="flex items-center gap-3 text-sm">
            <span className="w-48 truncate" title={s.raw}>
              {s.raw} <span className="text-xs text-faint">· {s.count}</span>
            </span>
            <select
              aria-label={`Status for ${s.raw}`}
              className="input-planner !w-44"
              value={statusMap[s.raw] ?? s.guess ?? "TODO"}
              onChange={(e) => onChangeStatus(s.raw, e.target.value as ItemStatus)}
            >
              {STATUS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
            {!s.guess && !statusMap[s.raw] && <span className="text-xs text-warning">not sure, check this</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ItemTypeMappingSection({
  types,
  untyped,
  existingTypes,
  typeMap,
  defaultType,
  fallbackType,
  onChangeType,
  onChangeDefaultType,
}: Readonly<{
  types: { name: string; count: number }[];
  untyped: number;
  existingTypes: string[];
  typeMap: Record<string, string>;
  defaultType: string;
  fallbackType: string;
  onChangeType: (name: string, value: string) => void;
  onChangeDefaultType: (value: string) => void;
}>) {
  const existingLower = new Set(existingTypes.map((x) => x.toLowerCase()));

  return (
    <section aria-label="Item types" className="rounded-lg border border-border bg-panel p-4">
      <h3 className="mb-1 text-sm font-semibold">Item types</h3>
      <p className="mb-3 text-xs text-muted">
        Types that don&apos;t exist yet are created, and the parent/child rules they need are added for you.
      </p>
      <datalist id="existing-types">
        {existingTypes.map((t) => <option key={t} value={t} />)}
      </datalist>
      <ul className="grid gap-2">
        {types.map((t) => {
          const resolved = (typeMap[t.name] ?? t.name).trim().toLowerCase();
          return (
            <li key={t.name} className="flex items-center gap-3 text-sm">
              <span className="w-48 truncate" title={t.name}>
                {t.name} <span className="text-xs text-faint">· {t.count}</span>
              </span>
              <Input
                aria-label={`Item type for ${t.name}`}
                list="existing-types"
                value={typeMap[t.name] ?? t.name}
                onChange={(e) => onChangeType(t.name, e.target.value)}
                maxLength={120}
                className="!w-56"
              />
              {!existingLower.has(resolved) && <span className="text-xs text-faint">new</span>}
            </li>
          );
        })}
        {untyped > 0 && (
          <li className="flex items-center gap-3 text-sm">
            <span className="w-48 truncate">
              No type <span className="text-xs text-faint">· {untyped}</span>
            </span>
            <Input
              aria-label="Item type for items without one"
              list="existing-types"
              value={defaultType || fallbackType}
              onChange={(e) => onChangeDefaultType(e.target.value)}
              maxLength={120}
              className="!w-56"
            />
          </li>
        )}
      </ul>
    </section>
  );
}

function PeopleMatchingSection({
  projectId,
  assignees,
  people,
}: Readonly<{
  projectId: string | null;
  assignees: { label: string; count: number }[];
  people: ImportPerson[];
}>) {
  if (assignees.length === 0) return null;

  return (
    <section aria-label="People" className="rounded-lg border border-border bg-panel p-4">
      <h3 className="mb-1 text-sm font-semibold">People</h3>
      <p className="mb-3 text-xs text-muted">
        Assignees are matched to members of {projectId ? "this" : "the new"} project by email or name.
        {!projectId && " You can invite people after importing."}
      </p>
      <ul className="grid gap-1.5 text-sm">
        {assignees.slice(0, 12).map((a) => {
          const match = projectId ? matchPerson(a.label, people) : undefined;
          return (
            <li key={a.label} className="flex items-center gap-2">
              <span className="truncate">{a.label}</span>
              <span className="text-xs text-faint">· {a.count}</span>
              {projectId && (
                match
                  ? <span className="text-xs text-success">matched{match.name ? ` to ${match.name}` : ""}</span>
                  : <span className="text-xs text-warning">not a member, left unassigned</span>
              )}
            </li>
          );
        })}
        {assignees.length > 12 && <li className="text-xs text-faint">and {assignees.length - 12} more</li>}
      </ul>
    </section>
  );
}

function PreviewTableSection({
  plan,
  fallbackType,
}: Readonly<{
  plan: ImportPlan | null;
  fallbackType: string;
}>) {
  const titleByRef = new Map((plan?.items ?? []).map((p) => [p.ref, p.title]));
  const statusLabels = new Map(STATUS_OPTIONS.map((o) => [o.value, o.label]));

  return (
    <section aria-label="Preview" className="overflow-hidden rounded-lg border border-border bg-panel">
      <h3 className="border-b border-border px-4 py-2.5 text-sm font-semibold">Preview</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-muted">
            <tr>
              <th className="px-4 py-1.5 font-medium">Title</th>
              <th className="font-medium">Type</th>
              <th className="font-medium">Status</th>
              <th className="font-medium">Parent</th>
              <th className="font-medium">Sprint</th>
            </tr>
          </thead>
          <tbody>
            {plan?.items.slice(0, 8).map((i) => (
              <tr key={i.ref} className="border-t border-border">
                <td className="max-w-[260px] truncate px-4 py-1.5">{i.title}</td>
                <td className="text-muted">{i.type ?? fallbackType}</td>
                <td className="text-muted">{statusLabels.get(i.status ?? "TODO")}</td>
                <td className="max-w-[160px] truncate text-muted">
                  {(i.parentRef && titleByRef.get(i.parentRef)) || "—"}
                </td>
                <td className="text-muted">{i.sprint ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {plan && plan.items.length > 8 && (
        <p className="border-t border-border px-4 py-2 text-xs text-faint">
          …and {plan.items.length - 8} more
        </p>
      )}
    </section>
  );
}

export interface ImportMappingStepProps {
  readonly projectId: string | null;
  readonly people: ImportPerson[];
  readonly existingTypes: string[];
  readonly fileName: string;
  readonly csvHeaders: string[] | null;
  readonly currentMapping: ColumnMapping | null;
  readonly parsed: ParsedImport | null;
  readonly statuses: StatusChoice[];
  readonly types: { name: string; count: number }[];
  readonly assignees: { label: string; count: number }[];
  readonly untyped: number;
  readonly statusMap: Record<string, ItemStatus>;
  readonly typeMap: Record<string, string>;
  readonly defaultType: string;
  readonly fallbackType: string;
  readonly projectName: string;
  readonly plan: ImportPlan | null;
  readonly summary: PlanSummary | null;
  readonly busy: boolean;
  readonly error: string;
  readonly onSetField: (field: CsvField, header: string) => void;
  readonly onToggleCustom: (header: string) => void;
  readonly onChangeStatus: (raw: string, status: ItemStatus) => void;
  readonly onChangeType: (name: string, value: string) => void;
  readonly onChangeDefaultType: (value: string) => void;
  readonly onChangeProjectName: (value: string) => void;
  readonly onRun: () => void;
  readonly onReset: () => void;
}

function ImportMappingActions({
  projectId,
  projectName,
  itemCount,
  busy,
  error,
  cannotRun,
  onChangeProjectName,
  onRun,
  onReset,
}: Readonly<{
  projectId: string | null;
  projectName: string;
  itemCount: number;
  busy: boolean;
  error: string;
  cannotRun: boolean;
  onChangeProjectName: (value: string) => void;
  onRun: () => void;
  onReset: () => void;
}>) {
  return (
    <>
      {!projectId && (
        <div className="max-w-sm">
          <label htmlFor="import-project-name" className="form-field-label">New project name</label>
          <Input
            id="import-project-name"
            className="mt-1"
            value={projectName}
            onChange={(e) => onChangeProjectName(e.target.value)}
            maxLength={120}
            required
          />
        </div>
      )}
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
      <div className="flex items-center gap-2">
        <Button type="button" onClick={onRun} loading={busy} disabled={cannotRun}>
          {projectId ? `Import ${itemCount} items` : `Create project with ${itemCount} items`}
        </Button>
        <Button type="button" variant="ghost" onClick={onReset}>
          Cancel
        </Button>
      </div>
    </>
  );
}

export function ImportMappingStep(props: ImportMappingStepProps) {
  const hasItems = !!props.parsed && props.parsed.items.length > 0;
  const itemCount = props.summary?.items ?? 0;
  const cannotRun = !props.plan || props.plan.items.length === 0 || (!props.projectId && !props.projectName.trim());

  return (
    <div className="flex flex-col gap-5">
      <FileSummaryBanner
        fileName={props.fileName}
        source={props.parsed?.source ?? "csv"}
        summary={props.summary}
        onReset={props.onReset}
      />

      {props.csvHeaders && props.currentMapping && (
        <ColumnMappingSection
          headers={props.csvHeaders}
          mapping={props.currentMapping}
          onSetField={props.onSetField}
          onToggleCustom={props.onToggleCustom}
        />
      )}

      {hasItems && (
        <>
          <StatusMappingSection statuses={props.statuses} statusMap={props.statusMap} onChangeStatus={props.onChangeStatus} />
          <ItemTypeMappingSection
            types={props.types}
            untyped={props.untyped}
            existingTypes={props.existingTypes}
            typeMap={props.typeMap}
            defaultType={props.defaultType}
            fallbackType={props.fallbackType}
            onChangeType={props.onChangeType}
            onChangeDefaultType={props.onChangeDefaultType}
          />
          <PeopleMatchingSection projectId={props.projectId} assignees={props.assignees} people={props.people} />
          <PreviewTableSection plan={props.plan} fallbackType={props.fallbackType} />
        </>
      )}

      {props.parsed?.warnings.map((w) => (
        <p key={w} className="flex gap-2 text-sm text-warning">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          {w}
        </p>
      ))}
      {props.parsed && props.parsed.items.length === 0 && !props.parsed.warnings.length && (
        <p className="text-sm text-danger">No items were found in this file.</p>
      )}

      <ImportMappingActions
        projectId={props.projectId}
        projectName={props.projectName}
        itemCount={itemCount}
        busy={props.busy}
        error={props.error}
        cannotRun={cannotRun}
        onChangeProjectName={props.onChangeProjectName}
        onRun={props.onRun}
        onReset={props.onReset}
      />
    </div>
  );
}
