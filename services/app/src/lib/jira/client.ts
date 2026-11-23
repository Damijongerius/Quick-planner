// Pure Jira REST API client for Jira Cloud (v3) with fallback handling.

export interface JiraConfig {
  jiraUrl: string;
  email: string;
  apiToken: string;
  projectKey: string;
  defaultType?: string;
  statusMapping?: Record<string, string> | null;
}

export function normalizeJiraUrl(url: string): string {
  let cleaned = (url || "").trim().replace(/\/+$/, "");
  if (!cleaned.startsWith("http://") && !cleaned.startsWith("https://")) {
    cleaned = `https://${cleaned}`;
  }
  return cleaned;
}

export function getAuthHeader(email: string, apiToken: string): string {
  const credentials = Buffer.from(`${email.trim()}:${apiToken.trim()}`).toString("base64");
  return `Basic ${credentials}`;
}

/** Converts plain text to Atlassian Document Format (ADF) required by Jira Cloud REST API v3. */
export function textToAdf(text: string): Record<string, unknown> {
  const lines = (text || "").split("\n");
  return {
    type: "doc",
    version: 1,
    content: lines.map((line) => ({
      type: "paragraph",
      content: line.length > 0 ? [{ type: "text", text: line }] : [],
    })),
  };
}

/** Extracts plain text from Atlassian Document Format (ADF) if present. */
export function adfToText(adf: unknown): string {
  if (typeof adf === "string") return adf;
  if (!adf || typeof adf !== "object") return "";
  const doc = adf as { content?: unknown[] };
  if (!Array.isArray(doc.content)) return "";

  const paragraphs: string[] = [];
  for (const block of doc.content) {
    if (block && typeof block === "object") {
      const b = block as { content?: Array<{ text?: string }> };
      if (Array.isArray(b.content)) {
        paragraphs.push(b.content.map((c) => c?.text || "").join(""));
      }
    }
  }
  return paragraphs.join("\n").trim();
}

/** Map QuickPlanner status to Jira status name. */
export function mapQPStatusToJira(qpStatus: string, mapping?: Record<string, string> | null): string {
  if (mapping && mapping[qpStatus]) {
    return mapping[qpStatus];
  }
  switch (qpStatus) {
    case "IN_PROGRESS":
      return "In Progress";
    case "DONE":
      return "Done";
    case "TODO":
    default:
      return "To Do";
  }
}

/** Map Jira status name to QuickPlanner status ("TODO" | "IN_PROGRESS" | "DONE"). */
export function mapJiraStatusToQP(jiraStatus: string, mapping?: Record<string, string> | null): "TODO" | "IN_PROGRESS" | "DONE" {
  if (mapping) {
    for (const [qpStatus, mappedJira] of Object.entries(mapping)) {
      if (mappedJira.toLowerCase() === (jiraStatus || "").trim().toLowerCase()) {
        if (qpStatus === "DONE" || qpStatus === "IN_PROGRESS" || qpStatus === "TODO") {
          return qpStatus;
        }
      }
    }
  }

  const s = (jiraStatus || "").trim().toLowerCase();
  if (["done", "resolved", "closed", "complete", "completed"].includes(s)) {
    return "DONE";
  }
  if (["in progress", "in development", "doing", "in review", "review"].includes(s)) {
    return "IN_PROGRESS";
  }
  return "TODO";
}

/** Test credentials and fetch project info. */
export async function testJiraConnection(config: JiraConfig): Promise<{
  ok: boolean;
  user?: string;
  projectName?: string;
  issueTypes?: string[];
  statuses?: string[];
  error?: string;
}> {
  const baseUrl = normalizeJiraUrl(config.jiraUrl);
  const auth = getAuthHeader(config.email, config.apiToken);

  try {
    // 1. Verify user authentication
    const userRes = await fetch(`${baseUrl}/rest/api/3/myself`, {
      headers: { Authorization: auth, Accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    });

    if (!userRes.ok) {
      if (userRes.status === 401 || userRes.status === 403) {
        return { ok: false, error: "Authentication failed. Please verify your Jira email and API token." };
      }
      return { ok: false, error: `Jira returned HTTP ${userRes.status}` };
    }

    const userData = (await userRes.json()) as { displayName?: string; emailAddress?: string };
    const user = userData.displayName || userData.emailAddress || config.email;

    // 2. Verify project exists
    const projectRes = await fetch(`${baseUrl}/rest/api/3/project/${encodeURIComponent(config.projectKey)}`, {
      headers: { Authorization: auth, Accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    });

    if (!projectRes.ok) {
      return { ok: false, error: `Project '${config.projectKey}' not found in Jira (HTTP ${projectRes.status}).` };
    }

    const projectData = (await projectRes.json()) as {
      name?: string;
      issueTypes?: Array<{ name: string }>;
    };

    const issueTypes = projectData.issueTypes?.map((t) => t.name) || [];

    // 3. Fetch project statuses
    const statusesRes = await fetch(`${baseUrl}/rest/api/3/project/${encodeURIComponent(config.projectKey)}/statuses`, {
      headers: { Authorization: auth, Accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    });

    const statusesSet = new Set<string>();
    if (statusesRes.ok) {
      const statusGroups = (await statusesRes.json()) as Array<{ statuses?: Array<{ name: string }> }>;
      for (const group of statusGroups) {
        for (const st of group.statuses || []) {
          if (st.name) statusesSet.add(st.name);
        }
      }
    }

    return {
      ok: true,
      user,
      projectName: projectData.name,
      issueTypes,
      statuses: Array.from(statusesSet),
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg.includes("Timeout") ? "Connection timed out connecting to Jira." : msg };
  }
}

/** Create an issue in Jira. */
export async function createJiraIssue(
  config: JiraConfig,
  issue: { summary: string; description?: string | null; issueType?: string }
): Promise<{ key: string; id: string }> {
  const baseUrl = normalizeJiraUrl(config.jiraUrl);
  const auth = getAuthHeader(config.email, config.apiToken);

  const payload: Record<string, unknown> = {
    fields: {
      project: { key: config.projectKey },
      summary: issue.summary.trim(),
      issuetype: { name: issue.issueType || config.defaultType || "Task" },
      ...(issue.description ? { description: textToAdf(issue.description) } : {}),
    },
  };

  const res = await fetch(`${baseUrl}/rest/api/3/issue`, {
    method: "POST",
    headers: {
      Authorization: auth,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    const errorBody = await res.text().catch(() => "");
    throw new Error(`Failed to create Jira issue (${res.status}): ${errorBody.slice(0, 300)}`);
  }

  const data = (await res.json()) as { key: string; id: string };
  return { key: data.key, id: data.id };
}

/** Update an issue in Jira. */
export async function updateJiraIssue(
  config: JiraConfig,
  jiraKey: string,
  updates: { summary?: string; description?: string | null }
): Promise<void> {
  const baseUrl = normalizeJiraUrl(config.jiraUrl);
  const auth = getAuthHeader(config.email, config.apiToken);

  const fields: Record<string, unknown> = {};
  if (updates.summary !== undefined) {
    fields.summary = updates.summary.trim();
  }
  if (updates.description !== undefined) {
    fields.description = updates.description ? textToAdf(updates.description) : null;
  }

  if (Object.keys(fields).length === 0) return;

  const res = await fetch(`${baseUrl}/rest/api/3/issue/${encodeURIComponent(jiraKey)}`, {
    method: "PUT",
    headers: {
      Authorization: auth,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ fields }),
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    const errorBody = await res.text().catch(() => "");
    throw new Error(`Failed to update Jira issue ${jiraKey} (${res.status}): ${errorBody.slice(0, 300)}`);
  }
}

/** Transitions an issue to the target status. */
export async function transitionJiraIssue(
  config: JiraConfig,
  jiraKey: string,
  targetStatus: string
): Promise<boolean> {
  const baseUrl = normalizeJiraUrl(config.jiraUrl);
  const auth = getAuthHeader(config.email, config.apiToken);
  const mappedStatusName = mapQPStatusToJira(targetStatus, config.statusMapping).toLowerCase();

  // 1. Get available transitions
  const transitionsRes = await fetch(`${baseUrl}/rest/api/3/issue/${encodeURIComponent(jiraKey)}/transitions`, {
    headers: { Authorization: auth, Accept: "application/json" },
    signal: AbortSignal.timeout(10000),
  });

  if (!transitionsRes.ok) {
    return false;
  }

  const data = (await transitionsRes.json()) as {
    transitions?: Array<{
      id: string;
      name: string;
      to?: { name: string };
    }>;
  };

  const transitions = data.transitions || [];

  // Find matching transition
  const match = transitions.find(
    (t) =>
      t.name.toLowerCase() === mappedStatusName ||
      t.to?.name.toLowerCase() === mappedStatusName
  );

  if (!match) {
    // If not directly found, try partial match (e.g., "done" matches "Mark as Done")
    const fallbackMatch = transitions.find(
      (t) =>
        t.name.toLowerCase().includes(mappedStatusName) ||
        (t.to?.name && t.to.name.toLowerCase().includes(mappedStatusName))
    );
    if (!fallbackMatch) {
      return false;
    }
    return executeTransition(baseUrl, auth, jiraKey, fallbackMatch.id);
  }

  return executeTransition(baseUrl, auth, jiraKey, match.id);
}

async function executeTransition(baseUrl: string, auth: string, jiraKey: string, transitionId: string): Promise<boolean> {
  const res = await fetch(`${baseUrl}/rest/api/3/issue/${encodeURIComponent(jiraKey)}/transitions`, {
    method: "POST",
    headers: {
      Authorization: auth,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ transition: { id: transitionId } }),
    signal: AbortSignal.timeout(10000),
  });

  return res.ok;
}

/** Delete an issue from Jira. */
export async function deleteJiraIssue(config: JiraConfig, jiraKey: string): Promise<void> {
  const baseUrl = normalizeJiraUrl(config.jiraUrl);
  const auth = getAuthHeader(config.email, config.apiToken);

  const res = await fetch(`${baseUrl}/rest/api/3/issue/${encodeURIComponent(jiraKey)}`, {
    method: "DELETE",
    headers: { Authorization: auth },
    signal: AbortSignal.timeout(10000),
  });

  if (!res.ok && res.status !== 404) {
    const errorBody = await res.text().catch(() => "");
    throw new Error(`Failed to delete Jira issue ${jiraKey} (${res.status}): ${errorBody.slice(0, 300)}`);
  }
}

/** Fetch recent issues from Jira project. */
export async function fetchJiraProjectIssues(
  config: JiraConfig,
  limit = 50
): Promise<Array<{ id: string; key: string; summary: string; description: string; status: string; issueType: string }>> {
  const baseUrl = normalizeJiraUrl(config.jiraUrl);
  const auth = getAuthHeader(config.email, config.apiToken);

  const jql = encodeURIComponent(`project = "${config.projectKey}" ORDER BY updated DESC`);
  const url = `${baseUrl}/rest/api/3/search/jql?jql=${jql}&maxResults=${limit}&fields=summary,description,status,issuetype`;

  const res = await fetch(url, {
    headers: { Authorization: auth, Accept: "application/json" },
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    // Fallback to legacy search endpoint if search/jql is unavailable
    const fallbackUrl = `${baseUrl}/rest/api/3/search?jql=${jql}&maxResults=${limit}&fields=summary,description,status,issuetype`;
    const fallbackRes = await fetch(fallbackUrl, {
      headers: { Authorization: auth, Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    if (!fallbackRes.ok) {
      throw new Error(`Jira search returned HTTP ${fallbackRes.status}`);
    }
    const data = (await fallbackRes.json()) as { issues?: unknown[] };
    return parseIssues(data.issues || []);
  }

  const data = (await res.json()) as { issues?: unknown[] };
  return parseIssues(data.issues || []);
}

function parseIssues(issues: unknown[]): Array<{ id: string; key: string; summary: string; description: string; status: string; issueType: string }> {
  return issues.map((raw) => {
    const item = raw as {
      id: string;
      key: string;
      fields?: {
        summary?: string;
        description?: unknown;
        status?: { name?: string };
        issuetype?: { name?: string };
      };
    };
    return {
      id: item.id,
      key: item.key,
      summary: item.fields?.summary || item.key,
      description: adfToText(item.fields?.description),
      status: item.fields?.status?.name || "To Do",
      issueType: item.fields?.issuetype?.name || "Task",
    };
  });
}
