"use client";

import { useEffect, useRef, useState } from "react";
import { Calendar, Check, Copy, Download } from "lucide-react";

export interface CalendarFeedUrls {
  subscriptionUrl: string;
  downloadPath: string;
}

const READ_ONLY_TOKEN_PLACEHOLDER = "qp_YOUR_READ_ONLY_TOKEN";

/** Builds the subscribable calendar URL template and direct session-backed download path. */
export function buildCalendarFeedUrls(baseUrl: string, projectId: string): CalendarFeedUrls {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const downloadPath = `/api/v1/projects/${encodeURIComponent(projectId)}/calendar.ics`;
  const subscriptionUrl = `${cleanBase}${downloadPath}?token=${READ_ONLY_TOKEN_PLACEHOLDER}`;
  return { subscriptionUrl, downloadPath };
}

function SubscriptionUrlRow({
  subscriptionUrl,
  copied,
  onCopy,
}: Readonly<{ subscriptionUrl: string; copied: boolean; onCopy: () => void }>) {
  return (
    <div>
      <span className="text-xs font-medium text-muted">Subscription URL</span>
      <div className="mt-1 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md border border-border bg-bg px-3 py-1.5 text-xs text-fg">
          {subscriptionUrl}
        </code>
        <button
          type="button"
          onClick={onCopy}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border bg-panel px-2.5 text-xs font-medium text-fg transition-colors hover:bg-hover"
        >
          {copied ? <Check size={13} className="text-success" /> : <Copy size={13} />}
          {copied ? "Copied" : "Copy URL"}
        </button>
      </div>
    </div>
  );
}

export function CalendarFeedCard({
  baseUrl,
  projectId,
}: Readonly<{ baseUrl: string; projectId: string }>) {
  const { subscriptionUrl } = buildCalendarFeedUrls(baseUrl, projectId);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState("");
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    setCopyError("");
    if (!navigator.clipboard?.writeText) {
      setCopyError("Clipboard access is unavailable in this browser. Select and copy the URL manually.");
      return;
    }
    try {
      await navigator.clipboard.writeText(subscriptionUrl);
      setCopied(true);
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
      resetTimerRef.current = setTimeout(() => {
        setCopied(false);
        resetTimerRef.current = null;
      }, 1800);
    } catch {
      setCopyError("Could not copy automatically. Select and copy the URL manually.");
    }
  };

  return (
    <section className="rounded-lg border border-border bg-panel p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Calendar size={16} className="text-accent" aria-hidden="true" />
          <h2 className="text-base font-semibold text-fg">iCalendar Feed (.ics)</h2>
        </div>
        <a
          href={`/api/v1/projects/${encodeURIComponent(projectId)}/calendar.ics`}
          download
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-bg px-3 text-xs font-medium text-fg transition-colors hover:bg-hover"
        >
          <Download size={13} aria-hidden="true" />
          Download .ics
        </a>
      </div>

      <p className="mt-1 text-sm text-muted">
        Subscribe to scheduled items, sprints, and milestones in Google Calendar, Apple Calendar, Outlook, or Obsidian.
        Replace <code>{READ_ONLY_TOKEN_PLACEHOLDER}</code> with a read-only personal API token from your Account page.
      </p>

      <div className="mt-4 flex flex-col gap-3">
        <SubscriptionUrlRow subscriptionUrl={subscriptionUrl} copied={copied} onCopy={handleCopy} />

        {copyError && (
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-xs text-danger">
            {copyError}
          </p>
        )}

        <p className="text-xs text-faint">
          Also supports <code>Authorization: Bearer qp_…</code> header · Cached privately for 5 minutes
        </p>
      </div>
    </section>
  );
}
