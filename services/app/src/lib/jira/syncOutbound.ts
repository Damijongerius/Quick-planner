import prisma from "@/lib/db";
import {
  createJiraIssue,
  updateJiraIssue,
  transitionJiraIssue,
  deleteJiraIssue,
  type JiraConfig,
} from "./client";

// Lock set to suppress outbound sync when a node was just updated by an incoming Jira webhook.
const incomingSyncLocks = new Map<string, number>();

/** Locks a node for a short period so updates originating from Jira don't echo back. */
export function markNodeAsInboundSync(nodeId: string, durationMs = 15_000): void {
  const expiresAt = Date.now() + durationMs;
  incomingSyncLocks.set(nodeId, expiresAt);
}

/** Check and clear lock if active. */
function isLockedByInbound(nodeId: string): boolean {
  const expiresAt = incomingSyncLocks.get(nodeId);
  if (!expiresAt) return false;
  if (Date.now() > expiresAt) {
    incomingSyncLocks.delete(nodeId);
    return false;
  }
  // Clear the one-time lock
  incomingSyncLocks.delete(nodeId);
  return true;
}

async function getActiveIntegration(projectId: string): Promise<JiraConfig & { id: string } | null> {
  const integration = await prisma.jiraIntegration.findUnique({
    where: { projectId },
  });
  if (!integration || !integration.enabled) return null;
  return {
    id: integration.id,
    jiraUrl: integration.jiraUrl,
    email: integration.email,
    apiToken: integration.apiToken,
    projectKey: integration.projectKey,
    defaultType: integration.defaultType,
    statusMapping: integration.statusMapping as Record<string, string> | null,
  };
}

/**
 * Dispatches outbound creation of a Jira issue when a Node is created in QuickPlanner.
 * Runs non-blocking in the background.
 */
export function dispatchOutboundCreate(
  projectId: string,
  node: { id: string; title: string; description?: string | null; type?: { name: string } }
): void {
  if (isLockedByInbound(node.id)) return;

  void (async () => {
    try {
      const integration = await getActiveIntegration(projectId);
      if (!integration) return;

      // Check if already linked
      const existingLink = await prisma.jiraIssueLink.findUnique({
        where: { nodeId: node.id },
      });
      if (existingLink) return;

      const issue = await createJiraIssue(integration, {
        summary: node.title,
        description: node.description,
        issueType: node.type?.name || integration.defaultType || "Task",
      });

      await prisma.jiraIssueLink.create({
        data: {
          integrationId: integration.id,
          nodeId: node.id,
          jiraKey: issue.key,
          jiraId: issue.id,
          lastSyncedAt: new Date(),
        },
      });

      // Update project lastSyncAt
      await prisma.jiraIntegration.update({
        where: { id: integration.id },
        data: { lastSyncAt: new Date() },
      }).catch(() => {});
    } catch (err) {
      console.error("[jira-sync] outbound create failed:", err);
    }
  })();
}

/**
 * Dispatches outbound update of a Jira issue when a Node is updated in QuickPlanner.
 * Runs non-blocking in the background.
 */
export function dispatchOutboundUpdate(
  projectId: string,
  nodeId: string,
  updates: { title?: string; description?: string | null }
): void {
  if (isLockedByInbound(nodeId)) return;

  void (async () => {
    try {
      const integration = await getActiveIntegration(projectId);
      if (!integration) return;

      const link = await prisma.jiraIssueLink.findUnique({
        where: { nodeId },
      });
      if (!link) return;

      await updateJiraIssue(integration, link.jiraKey, {
        summary: updates.title,
        description: updates.description,
      });

      await prisma.jiraIssueLink.update({
        where: { id: link.id },
        data: { lastSyncedAt: new Date() },
      });
    } catch (err) {
      console.error(`[jira-sync] outbound update for ${nodeId} failed:`, err);
    }
  })();
}

/**
 * Dispatches outbound status transition when a Node status is changed in QuickPlanner.
 * Runs non-blocking in the background.
 */
export function dispatchOutboundStatus(
  projectId: string,
  nodeId: string,
  newStatus: string
): void {
  if (isLockedByInbound(nodeId)) return;

  void (async () => {
    try {
      const integration = await getActiveIntegration(projectId);
      if (!integration) return;

      const link = await prisma.jiraIssueLink.findUnique({
        where: { nodeId },
      });
      if (!link) return;

      await transitionJiraIssue(integration, link.jiraKey, newStatus);

      await prisma.jiraIssueLink.update({
        where: { id: link.id },
        data: { lastSyncedAt: new Date() },
      });
    } catch (err) {
      console.error(`[jira-sync] outbound status transition for ${nodeId} failed:`, err);
    }
  })();
}

/**
 * Dispatches outbound delete when a Node is deleted in QuickPlanner.
 * Runs non-blocking in the background.
 */
export function dispatchOutboundDelete(
  projectId: string,
  nodeId: string
): void {
  void (async () => {
    try {
      const integration = await getActiveIntegration(projectId);
      if (!integration) return;

      const link = await prisma.jiraIssueLink.findUnique({
        where: { nodeId },
      });
      if (!link) return;

      await deleteJiraIssue(integration, link.jiraKey).catch(() => {});
      // Link will cascade delete when node is deleted, but handle safely if still present
      await prisma.jiraIssueLink.deleteMany({ where: { nodeId } }).catch(() => {});
    } catch (err) {
      console.error(`[jira-sync] outbound delete for ${nodeId} failed:`, err);
    }
  })();
}
