"use client";

import React, { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BookOpen, Check, Copy, Save, Terminal } from "lucide-react";
import { updateProjectSettings } from "@/lib/actions";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";

export interface ObsidianVaultSettingsProps {
  readonly projectId: string;
  readonly initialVault: string | null;
  readonly baseUrl: string;
  readonly isOwner: boolean;
}

function buildSyncCommands(baseUrl: string, projectId: string, vaultName: string): string {
  const cleanUrl = baseUrl.replace(/\/+$/, "");
  const folderHint = vaultName.trim() ? `./${vaultName.trim()}` : "./my-obsidian-vault";
  return [
    `export QP_API_TOKEN="qp_your_personal_token"`,
    `node tools/obsidian-sync/sync.mjs init --url "${cleanUrl}" --project "${projectId}" --dir "${folderHint}"`,
    `node tools/obsidian-sync/sync.mjs sync --dir "${folderHint}"`,
    `node tools/obsidian-sync/sync.mjs sync --dir "${folderHint}" --watch`,
  ].join("\n");
}

function SyncCliCard({
  commands,
  onCopyError,
}: Readonly<{ commands: string; onCopyError: (msg: string) => void }>) {
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(commands);
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      onCopyError("Clipboard access was blocked by the browser. Copy the commands manually.");
    }
  };

  return (
    <div className="rounded-md border border-border bg-bg p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-sm font-medium text-fg">
          <Terminal size={14} className="text-muted" />
          <span>Two-way local folder sync CLI</span>
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={handleCopy}
          icon={copied ? <Check size={13} /> : <Copy size={13} />}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <p className="mt-1 text-xs text-muted">
        Create a personal API token on your Account page, then sync a local Obsidian folder with this project:
      </p>
      <pre className="mt-2.5 overflow-x-auto rounded-md bg-hover p-3 text-xs text-fg">
        <code>{commands}</code>
      </pre>
    </div>
  );
}

interface VaultFormProps {
  readonly vault: string;
  readonly hasInitialVault: boolean;
  readonly saving: boolean;
  readonly status: { kind: "ok" | "error"; text: string } | null;
  readonly onChange: (next: string) => void;
  readonly onSubmit: (e: React.FormEvent) => void;
}

function VaultForm({ vault, hasInitialVault, saving, status, onChange, onSubmit }: VaultFormProps) {
  return (
    <form onSubmit={onSubmit} className="flex max-w-lg flex-col gap-3">
      <div>
        <label htmlFor="obsidian-vault-name" className="form-field-label">
          Obsidian vault name
        </label>
        <Input
          id="obsidian-vault-name"
          className="mt-1"
          value={vault}
          onChange={(e) => onChange(e.target.value)}
          maxLength={120}
          placeholder="e.g. Work Notes"
        />
        <p className="mt-1 text-xs text-faint">
          Must match the vault name shown in Obsidian&apos;s vault switcher. Leave empty to disable deep links.
        </p>
      </div>
      {status && (
        <p
          role={status.kind === "error" ? "alert" : "status"}
          className={`text-sm ${status.kind === "error" ? "text-danger" : "text-success"}`}
        >
          {status.text}
        </p>
      )}
      <div className="flex items-center gap-2">
        <Button type="submit" loading={saving} icon={<Save size={14} />}>
          Save vault
        </Button>
        {hasInitialVault && (
          <Button type="button" variant="ghost" disabled={saving} onClick={() => onChange("")}>
            Clear
          </Button>
        )}
      </div>
    </form>
  );
}

export function ObsidianVaultSettings({
  projectId,
  initialVault,
  baseUrl,
  isOwner,
}: ObsidianVaultSettingsProps) {
  const router = useRouter();
  const baseVault = initialVault ?? "";
  const [draft, setDraft] = useState<{ base: string; value: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const vault = draft && draft.base === baseVault ? draft.value : baseVault;
  const commands = buildSyncCommands(baseUrl, projectId, vault || baseVault);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatus(null);
    const trimmed = vault.trim();
    const result = await updateProjectSettings(projectId, { obsidianVault: trimmed || null });
    setSaving(false);
    if (result.error) {
      setStatus({ kind: "error", text: result.error });
      return;
    }
    setDraft({ base: baseVault, value: trimmed });
    setStatus({
      kind: "ok",
      text: trimmed ? `Linked to Obsidian vault "${trimmed}".` : "Obsidian vault link cleared.",
    });
    router.refresh();
  };

  return (
    <section className="rounded-lg border border-border bg-panel p-5">
      <div className="flex items-center gap-2">
        <BookOpen size={18} className="text-accent" />
        <h2 className="text-base font-semibold">Obsidian</h2>
      </div>
      <p className="mt-1 text-sm text-muted">
        Open items directly in your Obsidian vault via <code>obsidian://</code> deep links, export a vault archive, or run two-way Markdown folder sync.
      </p>

      <div className="mt-4 flex flex-col gap-5">
        {isOwner ? (
          <VaultForm
            vault={vault}
            hasInitialVault={Boolean(initialVault)}
            saving={saving}
            status={status}
            onChange={(value) => setDraft({ base: baseVault, value })}
            onSubmit={handleSave}
          />
        ) : (
          <div className="rounded-md border border-border bg-bg px-3 py-2.5 text-sm">
            <span className="text-muted">Configured vault: </span>
            <span className="font-medium text-fg">{initialVault || "Not configured"}</span>
            <p className="mt-1 text-xs text-faint">Only the project owner can change the Obsidian vault name.</p>
          </div>
        )}
        <SyncCliCard commands={commands} onCopyError={(text) => setStatus({ kind: "error", text })} />
      </div>
    </section>
  );
}
