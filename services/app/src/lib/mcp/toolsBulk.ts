import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { UserError } from "@/lib/errors";
import { NODE_STATUSES } from "@/lib/constants";
import { bulkUpdateNodes, type BulkPatch } from "@/lib/actions";
import { runTool, unwrapActionResult, type McpAuthContext } from "./auth";

const STATUS_ENUM = z.enum(NODE_STATUSES);
const MAX_BULK_ITEMS = 100;

export interface BulkUpdateItemsInput {
  projectId: string;
  itemIds: string[];
  status?: (typeof NODE_STATUSES)[number];
  sprintId?: string | null;
  assigneeId?: string | null;
  archived?: boolean;
}

/** Builds a BulkPatch from MCP tool arguments and validates at least one update field is present. */
export function buildBulkPatch(input: BulkUpdateItemsInput, userId: string): BulkPatch {
  const patch: BulkPatch = {};
  if (input.status !== undefined) patch.status = input.status;
  if (input.sprintId !== undefined) patch.sprintId = input.sprintId;
  if (input.assigneeId !== undefined) {
    patch.assigneeId = input.assigneeId === "me" ? userId : input.assigneeId;
  }
  if (input.archived !== undefined) patch.isArchived = input.archived;

  if (Object.keys(patch).length === 0) {
    throw new UserError("Provide at least one field to update (status, sprintId, assigneeId, or archived).");
  }
  return patch;
}

async function applyBulkUpdate(input: BulkUpdateItemsInput, userId: string) {
  const uniqueIds = [...new Set(input.itemIds)];
  if (uniqueIds.length === 0) throw new UserError("Provide at least one item ID.");
  if (uniqueIds.length > MAX_BULK_ITEMS) {
    throw new UserError(`You can update at most ${MAX_BULK_ITEMS} items per call.`);
  }

  const patch = buildBulkPatch(input, userId);
  const res = await bulkUpdateNodes(input.projectId, uniqueIds, patch);
  unwrapActionResult(res);

  return {
    projectId: input.projectId,
    updatedCount: res.count ?? uniqueIds.length,
    itemIds: uniqueIds,
    applied: {
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.sprintId !== undefined ? { sprintId: patch.sprintId } : {}),
      ...(patch.assigneeId !== undefined ? { assigneeId: patch.assigneeId } : {}),
      ...(patch.isArchived !== undefined ? { archived: patch.isArchived } : {}),
    },
    previous: res.previous ?? [],
  };
}

export function registerBulkTools(server: McpServer, ctx: McpAuthContext): void {
  server.registerTool(
    "bulk_update_items",
    {
      title: "Bulk Update Items",
      description:
        "Update up to 100 items in a project at once (status, sprint assignment, assignee, or archive state).",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        itemIds: z
          .array(z.string().min(1))
          .min(1)
          .max(MAX_BULK_ITEMS)
          .describe("Item IDs to update (1 to 100 items)."),
        status: STATUS_ENUM.optional().describe("New status (TODO, IN_PROGRESS, REVIEW, DONE)."),
        sprintId: z.string().min(1).nullable().optional().describe("Target sprint ID, or null to move items to backlog."),
        assigneeId: z
          .string()
          .min(1)
          .nullable()
          .optional()
          .describe('Assignee user ID, "me" for the authenticated user, or null to unassign.'),
        archived: z.boolean().optional().describe("Set true to archive items or false to restore them."),
      },
      annotations: { readOnlyHint: false },
    },
    (args) => runTool(ctx, { mutating: true }, () => applyBulkUpdate(args, ctx.userId))
  );
}
