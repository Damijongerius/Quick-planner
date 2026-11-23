"use client";

import { useState } from "react";
import { Check, Copy, ExternalLink, RefreshCw, Send, CheckCircle2, AlertCircle } from "lucide-react";
import { saveJiraIntegration, testJiraIntegration, syncAllFromJira, type JiraIntegrationView } from "@/lib/actions";
import { useProject } from "./ProjectContext";
import { Button } from "./ui/Button";
import { Input } from "./ui/Input";
import { Switch } from "./ui/Switch";
import { useToast } from "./ui/Toast";

interface JiraIntegrationSettingsProps {
  projectId: string;
  initialIntegration: JiraIntegrationView | null;
  baseUrl: string;
}

export function JiraIntegrationSettings({ projectId, initialIntegration, baseUrl }: Readonly<JiraIntegrationSettingsProps>) {
  const { isOwner } = useProject();
  const { toast } = useToast();

  const [integration, setIntegration] = useState<JiraIntegrationView | null>(initialIntegration);
  const [enabled, setEnabled] = useState(initialIntegration?.enabled ?? false);
  const [jiraUrl, setJiraUrl] = useState(initialIntegration?.jiraUrl ?? "");
  const [email, setEmail] = useState(initialIntegration?.email ?? "");
  const [apiToken, setApiToken] = useState("");
  const [projectKey, setProjectKey] = useState(initialIntegration?.projectKey ?? "");
  const [defaultType, setDefaultType] = useState(initialIntegration?.defaultType ?? "Task");

  const [todoStatus, setTodoStatus] = useState(initialIntegration?.statusMapping?.TODO ?? "To Do");
  const [inProgressStatus, setInProgressStatus] = useState(initialIntegration?.statusMapping?.IN_PROGRESS ?? "In Progress");
  const [doneStatus, setDoneStatus] = useState(initialIntegration?.statusMapping?.DONE ?? "Done");

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string; statuses?: string[] } | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  const webhookSecret = integration?.webhookSecret || "YOUR_SECRET";
  const webhookUrl = `${baseUrl}/api/v1/integrations/jira/webhook?projectId=${encodeURIComponent(projectId)}&secret=${encodeURIComponent(webhookSecret)}`;

  const handleSave = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!isOwner) return;

    setSaving(true);
    const result = await saveJiraIntegration(projectId, {
      enabled,
      jiraUrl,
      email,
      apiToken: apiToken || undefined,
      projectKey,
      defaultType,
      statusMapping: {
        TODO: todoStatus.trim() || "To Do",
        IN_PROGRESS: inProgressStatus.trim() || "In Progress",
        DONE: doneStatus.trim() || "Done",
      },
    });
    setSaving(false);

    if (result.error) {
      toast({ message: result.error, kind: "error" });
      return;
    }

    if (result.data) {
      setIntegration(result.data);
      setApiToken("");
      toast({ message: result.data.enabled ? "Jira settings saved and 2-way sync is active." : "Jira settings saved (sync disabled).", kind: "success" });
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);

    const result = await testJiraIntegration(projectId, {
      jiraUrl: jiraUrl.trim(),
      email: email.trim(),
      apiToken: apiToken.trim() || undefined,
      projectKey: projectKey.trim(),
    });
    setTesting(false);

    if (result.ok) {
      const msg = `Connected as ${result.user || email} to project ${result.projectName || projectKey}.`;
      setTestResult({ ok: true, message: msg, statuses: result.statuses });
      toast({ message: msg, kind: "success" });
    } else {
      const msg = result.error || "Could not connect to Jira.";
      setTestResult({ ok: false, message: msg });
      toast({ message: msg, kind: "error" });
    }
  };

  const handleSyncNow = async () => {
    if (!integration?.enabled) {
      toast({ message: "Save and enable Jira sync first.", kind: "error" });
      return;
    }
    setSyncing(true);
    const result = await syncAllFromJira(projectId);
    setSyncing(false);

    if (result.error) {
      toast({ message: result.error, kind: "error" });
    } else if (result.data) {
      toast({
        message: `Sync completed: imported ${result.data.importedCount} new issues, updated ${result.data.updatedCount} items.`,
        kind: "success",
      });
    }
  };

  const copyWebhookUrl = async () => {
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopiedWebhook(true);
      setTimeout(() => setCopiedWebhook(false), 2000);
      toast({ message: "Webhook URL copied to clipboard.", kind: "success" });
    } catch {
      window.prompt("Copy this Webhook URL:", webhookUrl);
    }
  };

  return (
    <section className="rounded-lg border border-border bg-panel p-5">
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Jira 2-Way Sync</h2>
            {integration?.enabled && (
              <span className="inline-flex items-center gap-1 rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success">
                <CheckCircle2 size={12} /> Active
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-muted">
            Automatically synchronize items, status transitions, and edits bidirectionally with Atlassian Jira Cloud or Server.
          </p>
        </div>
        {isOwner && (
          <Switch
            checked={enabled}
            label="Enable Jira Sync"
            onChange={(checked) => setEnabled(checked)}
          />
        )}
      </div>

      {!isOwner ? (
        <p className="mt-4 text-sm text-muted">Only the project owner can configure Jira integration settings.</p>
      ) : (
        <form onSubmit={handleSave} className="mt-5 flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="jira-url" className="form-field-label">Jira Domain URL</label>
              <Input
                id="jira-url"
                className="mt-1"
                placeholder="https://your-company.atlassian.net"
                value={jiraUrl}
                onChange={(e) => setJiraUrl(e.target.value)}
                required={enabled}
              />
              <p className="mt-1 text-xs text-muted">The root URL of your Jira Cloud or Server instance.</p>
            </div>

            <div>
              <label htmlFor="jira-project-key" className="form-field-label">Jira Project Key</label>
              <Input
                id="jira-project-key"
                className="mt-1 uppercase"
                placeholder="PROJ"
                value={projectKey}
                onChange={(e) => setProjectKey(e.target.value.toUpperCase())}
                required={enabled}
              />
              <p className="mt-1 text-xs text-muted">The short prefix of issue keys in Jira (e.g. KAN or PROJ).</p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="jira-email" className="form-field-label">Atlassian Account Email</label>
              <Input
                id="jira-email"
                type="email"
                className="mt-1"
                placeholder="developer@yourcompany.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required={enabled}
              />
              <p className="mt-1 text-xs text-muted">The email used to log into Atlassian.</p>
            </div>

            <div>
              <label htmlFor="jira-token" className="form-field-label">
                Jira API Token {integration?.hasApiToken && !apiToken && <span className="font-normal text-muted">(Configured)</span>}
              </label>
              <Input
                id="jira-token"
                type="password"
                className="mt-1"
                placeholder={integration?.hasApiToken ? "•••••••••••••••• (leave empty to keep)" : "Your Atlassian API Token"}
                value={apiToken}
                onChange={(e) => setApiToken(e.target.value)}
                required={enabled && !integration?.hasApiToken}
              />
              <p className="mt-1 text-xs text-muted">
                Create one at{" "}
                <a
                  href="https://id.atlassian.com/manage-profile/security/api-tokens"
                  target="_blank"
                  rel="noreferrer"
                  className="underline hover:text-fg inline-flex items-center gap-0.5"
                >
                  id.atlassian.com <ExternalLink size={10} />
                </a>
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="jira-default-type" className="form-field-label">Default Jira Issue Type</label>
              <Input
                id="jira-default-type"
                className="mt-1"
                placeholder="Task"
                value={defaultType}
                onChange={(e) => setDefaultType(e.target.value)}
              />
              <p className="mt-1 text-xs text-muted">Issue type used when creating new tasks in Jira (default: Task).</p>
            </div>
          </div>

          {/* Status Mapping */}
          <div className="rounded-md border border-border bg-hover/50 p-4">
            <h3 className="text-sm font-semibold">Workflow Status Mapping</h3>
            <p className="mt-0.5 text-xs text-muted">
              Map QuickPlanner board statuses to the matching status names in your Jira workflow:
            </p>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="text-xs font-medium text-muted">QuickPlanner: To Do</label>
                <Input
                  className="mt-1 text-xs"
                  placeholder="To Do"
                  value={todoStatus}
                  onChange={(e) => setTodoStatus(e.target.value)}
                />
              </div>
              <div>
                <label className="text-xs font-medium text-muted">QuickPlanner: In Progress</label>
                <Input
                  className="mt-1 text-xs"
                  placeholder="In Progress"
                  value={inProgressStatus}
                  onChange={(e) => setInProgressStatus(e.target.value)}
                />
              </div>
              <div>
                <label className="text-xs font-medium text-muted">QuickPlanner: Done</label>
                <Input
                  className="mt-1 text-xs"
                  placeholder="Done"
                  value={doneStatus}
                  onChange={(e) => setDoneStatus(e.target.value)}
                />
              </div>
            </div>
          </div>

          {/* Action buttons */}
          <div className="flex flex-wrap items-center gap-2 pt-2">
            <Button type="submit" loading={saving}>
              Save Jira Settings
            </Button>
            <Button type="button" variant="secondary" loading={testing} onClick={handleTest} icon={<Send size={13} />}>
              Test Connection
            </Button>
            {integration?.enabled && (
              <Button type="button" variant="secondary" loading={syncing} onClick={handleSyncNow} icon={<RefreshCw size={13} />}>
                Pull Recent Issues Now
              </Button>
            )}
          </div>

          {/* Test feedback banner */}
          {testResult && (
            <div
              role="status"
              className={`rounded-md border p-3 text-sm flex items-start gap-2 ${
                testResult.ok ? "border-success/30 bg-success-soft text-success" : "border-danger/30 bg-danger-soft text-danger"
              }`}
            >
              {testResult.ok ? <CheckCircle2 size={16} className="shrink-0 mt-0.5" /> : <AlertCircle size={16} className="shrink-0 mt-0.5" />}
              <div>
                <p className="font-medium">{testResult.message}</p>
                {testResult.statuses && testResult.statuses.length > 0 && (
                  <p className="mt-1 text-xs opacity-90">
                    Discovered Jira statuses in project: {testResult.statuses.join(", ")}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Inbound Webhook Instructions */}
          {integration?.enabled && (
            <div className="mt-2 rounded-md border border-border bg-hover/30 p-4">
              <h3 className="text-sm font-semibold">Inbound Live Sync (Jira Webhook)</h3>
              <p className="mt-1 text-xs text-muted">
                To receive instant updates when issues are created or modified inside Jira, register this webhook in Jira:
              </p>
              <div className="mt-2 flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded bg-panel px-2.5 py-1.5 text-xs text-fg border border-border">
                  {webhookUrl}
                </code>
                <Button size="sm" variant="secondary" onClick={copyWebhookUrl} icon={copiedWebhook ? <Check size={13} /> : <Copy size={13} />}>
                  {copiedWebhook ? "Copied" : "Copy URL"}
                </Button>
              </div>
              <ol className="mt-3 list-decimal list-inside text-xs text-muted space-y-1">
                <li>In Jira, go to <strong>Settings</strong> (gear icon) &rarr; <strong>System</strong> &rarr; <strong>Webhooks</strong>.</li>
                <li>Click <strong>Create a WebHook</strong>.</li>
                <li>Paste the URL above into the <strong>URL</strong> field.</li>
                <li>Under <strong>Issue related events</strong>, check <code>created</code>, <code>updated</code>, and <code>deleted</code>.</li>
                <li>Save the webhook. Changes in Jira will now sync instantly to QuickPlanner!</li>
              </ol>
            </div>
          )}
        </form>
      )}
    </section>
  );
}
