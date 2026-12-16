import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import prisma from "@/lib/db";
import { UserError } from "@/lib/errors";
import { addComment, getComments } from "@/lib/actions";
import { getProjectAccess } from "@/lib/actions/helpers";
import { runTool, unwrapActionResult, type McpAuthContext } from "./auth";

export function registerCommentTools(server: McpServer, ctx: McpAuthContext): void {
  server.registerTool(
    "list_comments",
    {
      title: "List Comments",
      description: "List comments on a project item.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        itemId: z.string().min(1).describe("Item ID."),
      },
      annotations: { readOnlyHint: true },
    },
    ({ projectId, itemId }) =>
      runTool(ctx, {}, async () => {
        if (!(await getProjectAccess(projectId))) throw new UserError("Project not found.");
        const exists = await prisma.node.findFirst({ where: { id: itemId, projectId }, select: { id: true } });
        if (!exists) throw new UserError("Item not found.");
        const comments = await getComments(projectId, itemId);
        return { projectId, itemId, comments };
      })
  );

  server.registerTool(
    "add_comment",
    {
      title: "Add Comment",
      description: "Add a comment to a project item (triggers mentions, notifications, and webhooks).",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        itemId: z.string().min(1).describe("Item ID."),
        body: z.string().min(1).describe("Comment text (up to 4000 characters)."),
      },
      annotations: { readOnlyHint: false },
    },
    ({ projectId, itemId, body }) =>
      runTool(ctx, { mutating: true }, async () => {
        unwrapActionResult(await addComment(projectId, itemId, body));
        const latest = await prisma.comment.findFirst({
          where: { nodeId: itemId, userId: ctx.userId, node: { projectId } },
          orderBy: { createdAt: "desc" },
          select: { id: true, body: true, createdAt: true },
        });
        return {
          added: true,
          projectId,
          itemId,
          comment: latest
            ? { id: latest.id, body: latest.body, createdAt: latest.createdAt.toISOString() }
            : null,
        };
      })
  );
}
