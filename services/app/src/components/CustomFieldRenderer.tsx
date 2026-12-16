"use client";

import React from "react";
import { FormField } from "./ui/FormField";
import { AutoGrowingTextarea } from "./ui/AutoGrowingTextarea";
import { Select } from "./ui/Select";
import { Input } from "./ui/Input";
import { Checkbox } from "./ui/Checkbox";
import { MarkdownEditor } from "./markdown/MarkdownEditor";
import { getOptionColor } from "@/lib/utils/colorUtils";
import { FieldDefinition } from "@/lib/types";

interface CustomFieldRendererProps {
  readonly fields: FieldDefinition[];
  readonly content: Record<string, unknown>;
  readonly onChange: (fieldName: string, value: string | number | boolean) => void;
  readonly disabled?: boolean;
  readonly projectId?: string;
  readonly nodeId?: string;
}

function normalizeSelectOptions(options: unknown) {
  if (!Array.isArray(options)) return [];
  return options.map((raw) => {
    const opt = raw as string | { value: string; color?: string } | null;
    const isObj = typeof opt === "object" && opt !== null;
    const val = isObj ? opt.value : String(opt);
    const color = isObj && opt.color ? opt.color : getOptionColor(val);
    return { value: val, label: val, color };
  });
}

interface FieldControlProps {
  readonly field: FieldDefinition;
  readonly value: unknown;
  readonly onChange: (value: string | number | boolean) => void;
  readonly disabled?: boolean;
  readonly projectId?: string;
  readonly nodeId?: string;
}

function TextFieldControl({
  field,
  value,
  onChange,
  disabled,
  projectId,
  nodeId,
}: FieldControlProps) {
  const textVal = (value as string) || "";
  const placeholder = `Enter ${field.name.toLowerCase()}...`;

  if (projectId) {
    return (
      <MarkdownEditor
        value={textVal}
        onChange={(next) => onChange(next)}
        projectId={projectId}
        nodeId={nodeId}
        placeholder={placeholder}
        disabled={disabled}
        compact
        ariaLabel={field.name}
      />
    );
  }

  return (
    <AutoGrowingTextarea
      value={textVal}
      onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => onChange(e.target.value)}
      placeholder={placeholder}
      disabled={disabled}
    />
  );
}

function FieldControl(props: FieldControlProps) {
  const { field, value, onChange, disabled } = props;
  const fieldType = field.type?.toUpperCase();

  if (fieldType === "TEXT" || fieldType === "MARKDOWN") {
    return <TextFieldControl {...props} />;
  }
  if (fieldType === "NUMBER") {
    return (
      <Input
        type="number"
        value={(value as number | string | undefined) ?? ""}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
      />
    );
  }
  if (fieldType === "DATE") {
    return (
      <Input
        type="date"
        value={(value as string) || ""}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
      />
    );
  }
  if (fieldType === "CHECKBOX") {
    return (
      <Checkbox
        checked={Boolean(value)}
        onChange={() => !disabled && onChange(!value)}
        disabled={disabled}
        label={`Enable ${field.name.toLowerCase()}`}
      />
    );
  }
  if (fieldType === "SELECT") {
    return (
      <Select
        options={normalizeSelectOptions(field.options)}
        value={(value as string) || ""}
        onChange={(val) => onChange(val)}
        placeholder={`Select ${field.name.toLowerCase()}...`}
        disabled={disabled}
      />
    );
  }
  return null;
}

export function CustomFieldRenderer({
  fields,
  content,
  onChange,
  disabled,
  projectId,
  nodeId,
}: Readonly<CustomFieldRendererProps>) {
  if (!fields || fields.length === 0) return null;

  return (
    <div className="flex flex-col gap-4">
      {fields.map((field) => (
        <FormField key={field.id} label={field.name}>
          <FieldControl
            field={field}
            value={content[field.name]}
            onChange={(val) => onChange(field.name, val)}
            disabled={disabled}
            projectId={projectId}
            nodeId={nodeId}
          />
        </FormField>
      ))}
    </div>
  );
}
