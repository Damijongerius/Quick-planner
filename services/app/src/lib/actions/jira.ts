"use server";

import prisma from "@/lib/db";
import { requireProjectAccess } from "./helpers";
import { testJiraConnection, fetchJiraProjectIssues, mapJiraStatusToQP, normalizeJiraUrl, type JiraConfig } from "@/lib/jira/client";
import { markNodeAsInboundSync } from "@/lib/jira/syncOutbound";
import { publishChange } from "@/lib/realtime/hub";
import { POSITION_STEP } from "@/lib/order";

export interface JiraIntegrationView {
  id: string;
  projectId: string;
  enabled: boolean;
  jiraUrl: string;
  email: string;
  hasApiToken: boolean;
  projectKey: string;
  webhookSecret: string;
  defaultType: string;
  statusMapping: Record<string, string> | null;
  lastSyncAt: string | null;
}

/** Get Jira integration config for a project (API token masked for security). */
export async function getJiraIntegration(projectId: string): Promise<JiraIntegrationView | null> {
  await requireProjectAccess(projectId, { mode: "read" });
  const integration = await prisma.jiraIntegration.findUnique({
    where: { projectId },
  });
  if (!integration) return null;

  return {
    id: integration.id,
    projectId: integration.projectId,
    enabled: integration.enabled,
    jiraUrl: integration.jiraUrl,
    email: integration.email,
    hasApiToken: Boolean(integration.apiToken),
    projectKey: integration.projectKey,
    webhookSecret: integration.webhookSecret,
    defaultType: integration.defaultType,
    statusMapping: integration.statusMapping as Record<string, string> | null,
    lastSyncAt: integration.lastSyncAt ? integration.lastSyncAt.toISOString() : null,
  };
}

export interface SaveJiraInput {
  enabled: boolean;
  jiraUrl: string;
  email: string;
  apiToken?: string;
  projectKey: string;
  defaultType?: string;
  statusMapping?: Record<string, string>;
}

export type JiraSaveResult = { error?: string; data?: JiraIntegrationView };
export type JiraSyncResult = { error?: string; data?: { importedCount: number; updatedCount: number } };

/** Save or update Jira integration settings for a project (Owner only). */
export async function saveJiraIntegration(projectId: string, input: SaveJiraInput): Promise<JiraSaveResult> {
  await requireProjectAccess(projectId, { mode: "owner" });

  const jiraUrl = normalizeJiraUrl(input.jiraUrl);
  const email = (input.email || "").trim();
  const projectKey = (input.projectKey || "").trim().toUpperCase();
  const defaultType = (input.defaultType || "Task").trim();

  if (input.enabled && (!jiraUrl || !email || !projectKey)) {
    return { error: "Jira URL, Email, and Project Key are required to enable sync." };
  }

  const existing = await prisma.jiraIntegration.findUnique({
    where: { projectId },
  });

  const apiToken = (input.apiToken || "").trim() || (existing ? existing.apiToken : "");
  if (input.enabled && !apiToken) {
    return { error: "An API token is required to connect to Jira." };
  }

  const updated = await prisma.jiraIntegration.upsert({
    where: { projectId },
    create: {
      projectId,
      enabled: input.enabled,
      jiraUrl,
      email,
      apiToken,
      projectKey,
      defaultType,
      statusMapping: input.statusMapping || undefined,
    },
    update: {
      enabled: input.enabled,
      jiraUrl,
      email,
      ...(apiToken ? { apiToken } : {}),
      projectKey,
      defaultType,
      statusMapping: input.statusMapping || undefined,
    },
  });

  return {
    data: {
      id: updated.id,
      projectId: updated.projectId,
      enabled: updated.enabled,
      jiraUrl: updated.jiraUrl,
      email: updated.email,
      hasApiToken: Boolean(updated.apiToken),
      projectKey: updated.projectKey,
      webhookSecret: updated.webhookSecret,
      defaultType: updated.defaultType,
      statusMapping: updated.statusMapping as Record<string, string> | null,
      lastSyncAt: updated.lastSyncAt ? updated.lastSyncAt.toISOString() : null,
    },
  };
}

/** Tests the Jira connection using stored or provided credentials. */
export async function testJiraIntegration(
  projectId: string,
  credentialsOverride?: { jiraUrl?: string; email?: string; apiToken?: string; projectKey?: string }
): Promise<{
  ok: boolean;
  user?: string;
  projectName?: string;
  issueTypes?: string[];
  statuses?: string[];
  error?: string;
}> {
  await requireProjectAccess(projectId, { mode: "read" });

  const existing = await prisma.jiraIntegration.findUnique({
    where: { projectId },
  });

  const jiraUrl = credentialsOverride?.jiraUrl || existing?.jiraUrl || "";
  const email = credentialsOverride?.email || existing?.email || "";
  const apiToken = credentialsOverride?.apiToken || existing?.apiToken || "";
  const projectKey = credentialsOverride?.projectKey || existing?.projectKey || "";

  if (!jiraUrl || !email || !apiToken || !projectKey) {
    return { ok: false, error: "Missing Jira credentials or project key." };
  }

  const config: JiraConfig = {
    jiraUrl,
    email,
    apiToken,
    projectKey,
  };

  return testJiraConnection(config);
}

/** Imports recent issues from Jira into QuickPlanner and creates links. */
export async function syncAllFromJira(projectId: string): Promise<JiraSyncResult> {
  const userId = await requireProjectAccess(projectId, { mode: "edit" });

  try {
    const integration = await prisma.jiraIntegration.findUnique({
      where: { projectId },
    });

    if (!integration || !integration.enabled) {
      return { error: "Jira integration is not enabled for this project." };
    }

    const config: JiraConfig = {
      jiraUrl: integration.jiraUrl,
      email: integration.email,
      apiToken: integration.apiToken,
      projectKey: integration.projectKey,
      defaultType: integration.defaultType,
      statusMapping: integration.statusMapping as Record<string, string> | null,
    };

    const jiraIssues = await fetchJiraProjectIssues(config, 100);
    const nodeType = await prisma.nodeType.findFirst({
      where: { projectId },
      orderBy: { createdAt: "asc" },
    });

    if (!nodeType) {
      return { error: "No item types found in this project." };
    }

    let importedCount = 0;
    let updatedCount = 0;

    const last = await prisma.node.aggregate({ where: { projectId }, _max: { position: true } });
    let currentPosition = (last._max.position ?? 0) + POSITION_STEP;

    for (const issue of jiraIssues) {
      const mappedStatus = mapJiraStatusToQP(issue.status, config.statusMapping);

      const existingLink = await prisma.jiraIssueLink.findFirst({
        where: { integrationId: integration.id, OR: [{ jiraKey: issue.key }, { jiraId: issue.id }] },
        include: { node: true },
      });

      if (existingLink) {
        markNodeAsInboundSync(existingLink.nodeId);
        await prisma.node.update({
          where: { id: existingLink.nodeId },
          data: {
            title: issue.summary,
            description: issue.description || null,
            status: mappedStatus,
            completedAt: mappedStatus === "DONE" ? (existingLink.node.completedAt || new Date()) : null,
          },
        });
        await prisma.jiraIssueLink.update({
          where: { id: existingLink.id },
          data: { lastSyncedAt: new Date() },
        });
        updatedCount++;
      } else {
        const newNode = await prisma.node.create({
          data: {
            projectId,
            userId,
            nodeTypeId: nodeType.id,
            title: issue.summary,
            description: issue.description || null,
            status: mappedStatus,
            completedAt: mappedStatus === "DONE" ? new Date() : null,
            position: currentPosition,
          },
        });
        currentPosition += POSITION_STEP;

        markNodeAsInboundSync(newNode.id);
        await prisma.jiraIssueLink.create({
          data: {
            integrationId: integration.id,
            nodeId: newNode.id,
            jiraKey: issue.key,
            jiraId: issue.id,
            lastSyncedAt: new Date(),
          },
        });
        importedCount++;
      }
    }

    await prisma.jiraIntegration.update({
      where: { id: integration.id },
      data: { lastSyncAt: new Date() },
    });

    publishChange(projectId, "nodes", userId);
    return { data: { importedCount, updatedCount } };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { error: msg };
  }
}
