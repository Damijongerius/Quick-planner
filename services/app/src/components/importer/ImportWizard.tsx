"use client";

import React from "react";
import { ImportMappingStep } from "./ImportMappingStep";
import { ImportSummaryStep } from "./ImportSummaryStep";
import { ImportUploadStep } from "./ImportUploadStep";
import { useImportWizard, type ImportPerson } from "./useImportWizard";

interface Props {
  /** null = create a new project from the file */
  readonly projectId: string | null;
  readonly people: ImportPerson[];
  readonly existingTypes: string[];
}

export function ImportWizard({ projectId, people, existingTypes }: Props) {
  const wizard = useImportWizard(projectId, existingTypes);

  if (wizard.result?.summary) {
    return (
      <ImportSummaryStep
        summary={wizard.result.summary}
        targetProjectId={projectId ?? wizard.result.projectId}
        onReset={wizard.reset}
      />
    );
  }

  if (!wizard.read || wizard.read.kind === "error") {
    return (
      <ImportUploadStep
        inputRef={wizard.inputRef}
        error={wizard.error}
        onLoadFile={(file) => {
          void wizard.load(file);
        }}
      />
    );
  }

  return (
    <ImportMappingStep
      projectId={projectId}
      people={people}
      existingTypes={existingTypes}
      fileName={wizard.fileName}
      csvHeaders={wizard.csv?.headers ?? null}
      currentMapping={wizard.currentMapping}
      parsed={wizard.parsed}
      statuses={wizard.statuses}
      types={wizard.types}
      assignees={wizard.assignees}
      untyped={wizard.untyped}
      statusMap={wizard.statusMap}
      typeMap={wizard.typeMap}
      defaultType={wizard.defaultType}
      fallbackType={wizard.fallbackType}
      projectName={wizard.projectName}
      plan={wizard.plan}
      summary={wizard.summary}
      busy={wizard.busy}
      error={wizard.error}
      onSetField={wizard.setField}
      onToggleCustom={wizard.toggleCustom}
      onChangeStatus={wizard.updateStatusMap}
      onChangeType={wizard.updateTypeMap}
      onChangeDefaultType={wizard.setDefaultType}
      onChangeProjectName={wizard.setProjectName}
      onRun={() => {
        void wizard.run();
      }}
      onReset={wizard.reset}
    />
  );
}
