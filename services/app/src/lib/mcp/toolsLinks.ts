import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import prisma from "@/lib/db";
import { UserError } from "@/lib/errors";
import { addDependency, removeDependency, updateNodeParent } from "@/lib/actions";
import { runTool, unwrapActionResult, type McpAuthContext } from "./auth";

interface RemoveDependencyInput {
  projectId: string;
  dependencyId?: string;
  blockedItemId?: string;
  blockingItemId?: string;
}

async function resolveAndRemoveDependency(input: RemoveDependencyInput) {
  let targetId = input.dependencyId;
  if (!targetId) {
    if (!input.blockedItemId || !input.blockingItemId) {
      throw new UserError("Provide either dependencyId, or both blockedItemId and blockingItemId.");
    }
    const existing = await prisma.nodeDependency.findFirst({
      where: {
        blockedNodeId: input.blockedItemId,
        blockingNodeId: input.blockingItemId,
        blockedNode: { projectId: input.projectId },
      },
      select: { id: true },
    });
    if (!existing) throw new UserError("Dependency not found.");
    targetId = existing.id;
  }

  await removeDependency(input.projectId, targetId);
  return { removed: true, dependencyId: targetId };
}

export function registerLinkTools(server: McpServer, ctx: McpAuthContext): void {
  server.registerTool(
    "set_parent",
    {
      title: "Set Item Parent",
      description: "Set or clear the parent item of a node, respecting allowed relations and cycle checks.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        itemId: z.string().min(1).describe("Child item ID."),
        parentId: z.string().min(1).nullable().describe("New parent item ID, or null to unparent."),
      },
      annotations: { readOnlyHint: false },
    },
    ({ projectId, itemId, parentId }) =>
      runTool(ctx, { mutating: true }, async () => {
        unwrapActionResult(await updateNodeParent(projectId, itemId, parentId));
        return { projectId, itemId, parentId };
      })
  );

  server.registerTool(
    "add_dependency",
    {
      title: "Add Dependency",
      description: "Mark blockedItemId as blocked by blockingItemId (prevents dependency cycles).",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        blockedItemId: z.string().min(1).describe("ID of the item that is blocked."),
        blockingItemId: z.string().min(1).describe("ID of the item that blocks it."),
      },
      annotations: { readOnlyHint: false },
    },
    ({ projectId, blockedItemId, blockingItemId }) =>
      runTool(ctx, { mutating: true }, async () => {
        unwrapActionResult(await addDependency(projectId, blockedItemId, blockingItemId));
        const dep = await prisma.nodeDependency.findFirst({
          where: { blockedNodeId: blockedItemId, blockingNodeId: blockingItemId },
          select: { id: true },
        });
        return { id: dep?.id ?? null, projectId, blockedItemId, blockingItemId };
      })
  );

  server.registerTool(
    "remove_dependency",
    {
      title: "Remove Dependency",
      description: "Remove a blocking dependency by dependencyId or by (blockedItemId, blockingItemId) pair.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        dependencyId: z.string().min(1).optional().describe("Dependency ID."),
        blockedItemId: z.string().min(1).optional().describe("Blocked item ID (use with blockingItemId)."),
        blockingItemId: z.string().min(1).optional().describe("Blocking item ID (use with blockedItemId)."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    (args) => runTool(ctx, { mutating: true }, () => resolveAndRemoveDependency(args))
  );
}
