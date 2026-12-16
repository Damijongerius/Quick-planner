"use client";

import { useState } from 'react';
import { Trash2, Type, LucideIcon } from 'lucide-react';
import { removeFieldDefinition } from '@/lib/actions';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useToast } from '../ui/Toast';

interface FieldDefinition {
    id: string;
    name: string;
    type: string;
    options?: unknown[] | null;
}

interface FieldDefinitionItemProps {
    field: FieldDefinition;
    projectId: string;
    isReadOnly?: boolean;
    fieldTypes: { type: string; icon: LucideIcon }[];
}

const TYPE_LABEL: Record<string, string> = { TEXT: "Text", NUMBER: "Number", DATE: "Date", CHECKBOX: "Checkbox", SELECT: "Select" };

export function FieldDefinitionItem({ field, projectId, isReadOnly, fieldTypes }: Readonly<FieldDefinitionItemProps>) {
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [removing, setRemoving] = useState(false);
    const { toast } = useToast();
    const Icon = fieldTypes.find((t) => t.type === field.type)?.icon || Type;

    const handleRemove = async () => {
        setRemoving(true);
        try {
            await removeFieldDefinition(projectId, field.id);
            setConfirmOpen(false);
        } catch (error) {
            console.error("Failed to remove field definition", error);
            toast({ kind: "error", message: "Could not remove this field." });
        } finally {
            setRemoving(false);
        }
    };

    return (
        <div className="group flex items-start gap-3 border-b border-border px-3 py-2.5 last:border-b-0">
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-hover text-muted"><Icon size={14} /></span>
            <div className="min-w-0 flex-1">
                <p className="flex items-baseline gap-2 text-sm font-medium">{field.name} <span className="text-xs font-normal text-faint">{TYPE_LABEL[field.type] ?? field.type}</span></p>
                {field.type === 'SELECT' && field.options && field.options.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                        {field.options.map((opt, i) => {
                            const val = typeof opt === 'string' ? opt : (opt as { value: string }).value;
                            const color = typeof opt === 'string' ? undefined : (opt as { color?: string }).color;
                            return (
                                <span key={i} className="rounded-full px-2 py-0.5 text-xs" style={color ? { color, background: `color-mix(in srgb, ${color} 14%, transparent)` } : { color: 'var(--muted)', background: 'var(--hover)' }}>
                                    {val}
                                </span>
                            );
                        })}
                    </div>
                )}
            </div>
            {!isReadOnly && (
                <>
                    <button
                        type="button"
                        onClick={() => setConfirmOpen(true)}
                        className="flex h-7 w-7 items-center justify-center rounded-md text-faint opacity-0 transition-opacity hover:bg-danger-soft hover:text-danger group-hover:opacity-100 focus-visible:opacity-100"
                        aria-label={`Remove field ${field.name}`}
                    >
                        <Trash2 size={14} />
                    </button>
                    <ConfirmDialog
                        isOpen={confirmOpen}
                        title={`Remove “${field.name}”?`}
                        message={`Remove the “${field.name}” field? Values already entered on items are kept but hidden.`}
                        confirmLabel="Remove"
                        variant="danger"
                        loading={removing}
                        onConfirm={handleRemove}
                        onCancel={() => setConfirmOpen(false)}
                    />
                </>
            )}
        </div>
    );
}
