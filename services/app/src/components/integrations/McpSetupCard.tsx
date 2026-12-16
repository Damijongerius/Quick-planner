"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy, Cpu } from "lucide-react";

export type McpClientTab = "claudeDesktop" | "cursor" | "generic";

export interface McpClientConfigs {
  endpoint: string;
  schemaResourceUri: string;
  claudeDesktop: string;
  cursor: string;
  generic: string;
}

const TOKEN_PLACEHOLDER = "Bearer qp_YOUR_TOKEN";

/** Builds ready-to-paste MCP client JSON configurations for the given Quick Planner base URL. */
export function buildMcpConfigs(baseUrl: string, projectId: string): McpClientConfigs {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const endpoint = `${cleanBase}/api/mcp`;
  const schemaResourceUri = `quickplanner://projects/${encodeURIComponent(projectId)}/schema`;

  const claudeDesktop = JSON.stringify(
    {
      mcpServers: {
        "quick-planner": {
          type: "streamable-http",
          url: endpoint,
          headers: {
            Authorization: TOKEN_PLACEHOLDER,
          },
        },
      },
    },
    null,
    2
  );

  const cursor = JSON.stringify(
    {
      mcpServers: {
        "quick-planner": {
          url: endpoint,
          headers: {
            Authorization: TOKEN_PLACEHOLDER,
          },
        },
      },
    },
    null,
    2
  );

  const generic = JSON.stringify(
    {
      transport: "streamable-http",
      url: endpoint,
      headers: {
        Authorization: TOKEN_PLACEHOLDER,
        Accept: "application/json, text/event-stream",
      },
      resources: {
        projects: "quickplanner://projects",
        projectSchema: schemaResourceUri,
      },
    },
    null,
    2
  );

  return { endpoint, schemaResourceUri, claudeDesktop, cursor, generic };
}

const TABS: ReadonlyArray<{ id: McpClientTab; label: string }> = [
  { id: "claudeDesktop", label: "Claude Desktop" },
  { id: "cursor", label: "Cursor" },
  { id: "generic", label: "Streamable HTTP" },
];

function EndpointRow({
  endpoint,
  copied,
  onCopy,
}: Readonly<{ endpoint: string; copied: boolean; onCopy: () => void }>) {
  return (
    <div>
      <span className="text-xs font-medium text-muted">MCP Endpoint</span>
      <div className="mt-1 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md border border-border bg-bg px-3 py-1.5 text-xs text-fg">
          {endpoint}
        </code>
        <button
          type="button"
          onClick={onCopy}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-panel px-2.5 text-xs font-medium text-fg transition-colors hover:bg-hover"
        >
          {copied ? <Check size={13} className="text-success" /> : <Copy size={13} />}
          {copied ? "Copied" : "Copy URL"}
        </button>
      </div>
    </div>
  );
}

function ConfigSnippetTabs({
  activeTab,
  snippet,
  copied,
  onSelectTab,
  onCopy,
}: Readonly<{
  activeTab: McpClientTab;
  snippet: string;
  copied: boolean;
  onSelectTab: (tab: McpClientTab) => void;
  onCopy: () => void;
}>) {
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="MCP client configuration"
          className="inline-flex rounded-md border border-border bg-bg p-0.5"
        >
          {TABS.map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => onSelectTab(tab.id)}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                  selected ? "bg-accent-soft text-accent" : "text-muted hover:bg-hover hover:text-fg"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={onCopy}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-panel px-2.5 text-xs font-medium text-fg transition-colors hover:bg-hover"
        >
          {copied ? <Check size={13} className="text-success" /> : <Copy size={13} />}
          {copied ? "Copied" : "Copy config"}
        </button>
      </div>

      <pre className="mt-2 overflow-x-auto rounded-md border border-border bg-hover p-3 text-xs text-fg">
        <code>{snippet}</code>
      </pre>
    </div>
  );
}

export function McpSetupCard({
  baseUrl,
  projectId,
}: Readonly<{ baseUrl: string; projectId: string }>) {
  const configs = buildMcpConfigs(baseUrl, projectId);
  const [activeTab, setActiveTab] = useState<McpClientTab>("claudeDesktop");
  const [copiedTarget, setCopiedTarget] = useState<"endpoint" | "config" | null>(null);
  const [copyError, setCopyError] = useState("");
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    };
  }, []);

  const copyText = async (target: "endpoint" | "config", text: string) => {
    setCopyError("");
    if (!navigator.clipboard?.writeText) {
      setCopyError("Clipboard access is unavailable in this browser. Select and copy the text manually.");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTarget(target);
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
      resetTimerRef.current = setTimeout(() => {
        setCopiedTarget(null);
        resetTimerRef.current = null;
      }, 1800);
    } catch {
      setCopyError("Could not copy automatically. Select and copy the snippet manually.");
    }
  };

  const activeSnippet = configs[activeTab];

  return (
    <section className="rounded-lg border border-border bg-panel p-5">
      <div className="flex items-center gap-2">
        <Cpu size={16} className="text-accent" aria-hidden="true" />
        <h2 className="text-base font-semibold text-fg">Model Context Protocol (MCP)</h2>
      </div>
      <p className="mt-1 text-sm text-muted">
        Connect Claude Desktop, Cursor, or any Streamable HTTP AI agent directly to Quick Planner.
        Replace <code>qp_YOUR_TOKEN</code> with a personal API token from your Account page (read-only tokens automatically block mutations).
      </p>

      <div className="mt-4 flex flex-col gap-4">
        <EndpointRow
          endpoint={configs.endpoint}
          copied={copiedTarget === "endpoint"}
          onCopy={() => copyText("endpoint", configs.endpoint)}
        />
        <ConfigSnippetTabs
          activeTab={activeTab}
          snippet={activeSnippet}
          copied={copiedTarget === "config"}
          onSelectTab={setActiveTab}
          onCopy={() => copyText("config", activeSnippet)}
        />
        {copyError && (
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-xs text-danger">
            {copyError}
          </p>
        )}
        <p className="text-xs text-faint">
          Project schema resource: <code className="text-muted">{configs.schemaResourceUri}</code> · 120 requests per minute per token
        </p>
      </div>
    </section>
  );
}
