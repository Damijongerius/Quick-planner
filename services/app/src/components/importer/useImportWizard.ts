"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { importAsNewProject, importItems, type ImportResult } from "@/lib/actions";
import { buildFromCsv, readImportFile, type ColumnMapping, type CsvField, type ReadResult } from "@/lib/importer/formats";
import { assigneeChoices, buildPlan, describePlan, statusChoices, typeChoices } from "@/lib/importer/plan";
import { IMPORT_LIMITS, type ItemStatus, type ParsedImport } from "@/lib/importer/types";

export interface ImportPerson {
  email: string | null;
  name: string | null;
}

function deriveProjectName(next: ReadResult, fileName: string, currentName: string): string {
  if (next.kind === "parsed" && next.parsed.projectName) return next.parsed.projectName;
  if (currentName) return currentName;
  return fileName.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").slice(0, 120);
}

function updateColumnField(current: ColumnMapping, field: CsvField, header: string): ColumnMapping {
  const fields = { ...current.fields };
  if (header) fields[field] = header;
  else delete fields[field];
  return { ...current, fields };
}

function toggleCustomColumn(current: ColumnMapping, header: string): ColumnMapping {
  const custom = current.custom.includes(header)
    ? current.custom.filter((h) => h !== header)
    : [...current.custom, header];
  return { ...current, custom };
}

interface DerivedPlanInput {
  read: ReadResult | null;
  mapping: ColumnMapping | null;
  statusMap: Record<string, ItemStatus>;
  typeMap: Record<string, string>;
  defaultType: string;
  existingTypes: string[];
}

function useDerivedImportPlan({
  read,
  mapping,
  statusMap,
  typeMap,
  defaultType,
  existingTypes,
}: DerivedPlanInput) {
  const parsed: ParsedImport | null = useMemo(() => {
    if (!read || read.kind === "error") return null;
    if (read.kind === "parsed") return read.parsed;
    return buildFromCsv(read.rows, mapping ?? read.mapping, read.flavor);
  }, [read, mapping]);

  const statuses = useMemo(() => (parsed ? statusChoices(parsed.items) : []), [parsed]);
  const types = useMemo(() => (parsed ? typeChoices(parsed.items) : []), [parsed]);
  const assignees = useMemo(() => (parsed ? assigneeChoices(parsed.items) : []), [parsed]);
  const untyped = parsed ? parsed.items.filter((i) => !i.type?.trim()).length : 0;
  const fallbackType = defaultType || existingTypes[0] || "Task";
  const plan = useMemo(
    () => (parsed ? buildPlan(parsed, { statusMap, typeMap, defaultType: fallbackType }) : null),
    [parsed, statusMap, typeMap, fallbackType],
  );
  const summary = plan ? describePlan(plan) : null;

  return { parsed, statuses, types, assignees, untyped, fallbackType, plan, summary };
}

export function useImportWizard(projectId: string | null, existingTypes: string[]) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState("");
  const [read, setRead] = useState<ReadResult | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [statusMap, setStatusMap] = useState<Record<string, ItemStatus>>({});
  const [typeMap, setTypeMap] = useState<Record<string, string>>({});
  const [defaultType, setDefaultType] = useState("");
  const [projectName, setProjectName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);

  const derived = useDerivedImportPlan({ read, mapping, statusMap, typeMap, defaultType, existingTypes });
  const csv = read?.kind === "csv" ? read : null;
  const currentMapping = mapping ?? csv?.mapping ?? null;

  const load = async (file: File | undefined) => {
    if (!file) return;
    setError("");
    setResult(null);
    if (file.size > IMPORT_LIMITS.fileBytes) {
      setError(`That file is larger than ${IMPORT_LIMITS.fileBytes / 1024 / 1024} MB. Export a smaller selection and import it in parts.`);
      return;
    }
    const next = readImportFile(await file.text());
    setFileName(file.name);
    setRead(next);
    setMapping(next.kind === "csv" ? next.mapping : null);
    setStatusMap({});
    setTypeMap({});
    setDefaultType("");
    if (next.kind === "error") setError(next.message);
    setProjectName(deriveProjectName(next, file.name, projectName));
  };

  const reset = () => {
    setRead(null); setMapping(null); setFileName(""); setResult(null); setError("");
    if (inputRef.current) inputRef.current.value = "";
  };

  const run = async () => {
    if (!derived.plan) return;
    setBusy(true);
    setError("");
    const out = projectId ? await importItems(projectId, derived.plan) : await importAsNewProject(projectName, derived.plan);
    setBusy(false);
    if (out.error) { setError(out.error); return; }
    setResult(out);
    router.refresh();
  };

  const setField = (field: CsvField, header: string) => {
    if (currentMapping) setMapping(updateColumnField(currentMapping, field, header));
  };
  const toggleCustom = (header: string) => {
    if (currentMapping) setMapping(toggleCustomColumn(currentMapping, header));
  };
  const updateStatusMap = (raw: string, status: ItemStatus) => setStatusMap((prev) => ({ ...prev, [raw]: status }));
  const updateTypeMap = (name: string, value: string) => setTypeMap((prev) => ({ ...prev, [name]: value }));

  return {
    inputRef, fileName, read, csv, currentMapping, statusMap, typeMap, defaultType, projectName, busy, error, result,
    ...derived, load, reset, run, setField, toggleCustom, updateStatusMap, updateTypeMap, setDefaultType, setProjectName,
  };
}
