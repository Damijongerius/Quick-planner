"use client";

import React from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import type { ImportResult } from "@/lib/actions";
import { Button } from "../ui/Button";

interface ImportSummaryStepProps {
  readonly summary: NonNullable<ImportResult["summary"]>;
  readonly targetProjectId: string | null | undefined;
  readonly onReset: () => void;
}

export function ImportSummaryStep({ summary, targetProjectId, onReset }: ImportSummaryStepProps) {
  return (
    <div className="rounded-lg border border-border bg-panel p-6" role="status" data-testid="import-done">
      <p className="flex items-center gap-2 text-base font-semibold">
        <CheckCircle2 size={18} className="text-success" /> Imported {summary.created} item{summary.created === 1 ? "" : "s"}
      </p>
      <ul className="mt-3 list-inside list-disc text-sm text-muted">
        {summary.typesCreated.length > 0 && <li>New item types: {summary.typesCreated.join(", ")}</li>}
        {summary.sprintsCreated > 0 && <li>{summary.sprintsCreated} new sprint{summary.sprintsCreated === 1 ? "" : "s"}</li>}
        {summary.links > 0 && <li>{summary.links} parent link{summary.links === 1 ? "" : "s"}</li>}
        {summary.dependencies > 0 && <li>{summary.dependencies} dependenc{summary.dependencies === 1 ? "y" : "ies"}</li>}
        {summary.milestonesCreated > 0 && <li>{summary.milestonesCreated} milestone{summary.milestonesCreated === 1 ? "" : "s"}</li>}
      </ul>
      {summary.warnings.map((w) => (
        <p key={w} className="mt-2 flex gap-2 text-sm text-warning">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          {w}
        </p>
      ))}
      <div className="mt-5 flex gap-2">
        {targetProjectId && (
          <Link href={`/project/${targetProjectId}/backlog`} className="button-base button-primary button-md no-underline">
            Open the backlog
          </Link>
        )}
        <Button type="button" variant="ghost" onClick={onReset}>
          Import another file
        </Button>
      </div>
    </div>
  );
}
