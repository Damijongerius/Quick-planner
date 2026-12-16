"use client";

import React, { useState } from "react";
import { FileUp, Upload } from "lucide-react";

const HOW_TO: [string, string][] = [
  ["Jira", "Filter your issues, then Export → Export CSV (all fields). Parents, sprints, story points and “blocks” links come along."],
  ["Linear", "Settings → Import / Export → Export CSV. Cycles become sprints and estimates become story points."],
  ["Trello", "Board menu → Print and export → Export as JSON. Lists become statuses and checklist items become subtasks."],
  ["Asana", "Project menu → Export / Print → CSV. Subtasks and dependencies are matched by name."],
  ["Quick Planner", "Import & export → Export JSON brings the whole project, including item types, sprints and milestones."],
  ["Anything else", "A CSV with a header row works. You choose which column is which in the next step."],
];

interface ImportUploadStepProps {
  readonly inputRef: React.RefObject<HTMLInputElement | null>;
  readonly error: string;
  readonly onLoadFile: (file: File | undefined) => void;
}

export function ImportUploadStep({ inputRef, error, onLoadFile }: ImportUploadStepProps) {
  const [dragging, setDragging] = useState(false);

  return (
    <div className="flex flex-col gap-4">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          onLoadFile(e.dataTransfer.files[0]);
        }}
        className={`flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center transition-colors ${dragging ? "border-accent bg-accent-soft" : "border-border-strong"}`}
      >
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-hover">
          <Upload size={18} />
        </span>
        <p className="text-sm">Drop a file here, or</p>
        <input
          ref={inputRef}
          id="import-file"
          type="file"
          accept=".csv,.json,.txt,text/csv,application/json"
          className="sr-only"
          onChange={(e) => onLoadFile(e.target.files?.[0])}
        />
        <label htmlFor="import-file" className="button-base button-primary button-md cursor-pointer">
          <FileUp size={14} /> Choose a file
        </label>
        <p className="text-xs text-faint">
          Jira, Linear, Asana (CSV) · Trello (JSON) · Quick Planner export · any CSV with a header row
        </p>
      </div>
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
      <details className="rounded-lg border border-border bg-panel p-4 text-sm">
        <summary className="cursor-pointer font-medium">How do I export from my current tool?</summary>
        <dl className="mt-3 grid gap-2.5">
          {HOW_TO.map(([tool, how]) => (
            <div key={tool}>
              <dt className="font-medium">{tool}</dt>
              <dd className="text-muted">{how}</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}
