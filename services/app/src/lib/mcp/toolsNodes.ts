import { z } from "zod";
import { Prisma } from "@prisma/client";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import prisma from "@/lib/db";
import { UserError } from "@/lib/errors";
import { NODE_STATUSES } from "@/lib/constants";
import { ITEM_INCLUDE, toApiItem } from "@/lib/api/items";
import {
  archiveNode,
  assignNodeToSprint,
  createNode,
  deleteNode,
  updateNode,
  updateNodeParent,
} from "@/lib/actions";
import { getProjectAccess } from "@/lib/actions/helpers";
import { runTool, unwrapActionResult, type McpAuthContext } from "./auth";

const STATUS_ENUM = z.enum(NODE_STATUSES);

interface ListItemsInput {
  projectId: string;
  status?: (typeof NODE_STATUSES)[number];
  sprintId?: string;
  nodeTypeId?: string;
  assigneeId?: string;
  query?: string;
  archived?: boolean;
  limit?: number;
}

async function listItems(input: ListItemsInput, userId: string) {
  if (!(await getProjectAccess(input.projectId))) throw new UserError("Project not found.");

  const where: Prisma.NodeWhereInput = {
    projectId: input.projectId,
    isArchived: input.archived ?? false,
  };
  if (input.status) where.status = input.status;
  if (input.nodeTypeId) where.nodeTypeId = input.nodeTypeId;
  if (input.sprintId !== undefined) {
    where.sprintId = input.sprintId === "none" ? null : input.sprintId;
  }
  if (input.assigneeId !== undefined) {
    if (input.assigneeId === "me") where.assigneeId = userId;
    else if (input.assigneeId === "none") where.assigneeId = null;
    else where.assigneeId = input.assigneeId;
  }
  if (input.query?.trim()) {
    const q = input.query.trim().slice(0, 200);
    where.OR = [
      { title: { contains: q, mode: "insensitive" } },
      { description: { contains: q, mode: "insensitive" } },
    ];
  }

  const take = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const rows = await prisma.node.findMany({
    where,
    include: ITEM_INCLUDE,
    take,
    orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  return { count: rows.length, items: rows.map(toApiItem) };
}

async function getItemDetails(projectId: string, itemId: string) {
  if (!(await getProjectAccess(projectId))) throw new UserError("Project not found.");

  const node = await prisma.node.findFirst({
    where: { id: itemId, projectId },
    include: {
      ...ITEM_INCLUDE,
      sprint: { select: { id: true, name: true, status: true } },
      parentLinks: {
        include: { parentNode: { select: { id: true, title: true, status: true, type: { select: { id: true, name: true } } } } },
      },
      childLinks: {
        include: { childNode: { select: { id: true, title: true, status: true, type: { select: { id: true, name: true } } } } },
      },
      blockedBy: {
        include: { blockingNode: { select: { id: true, title: true, status: true } } },
      },
      blocking: {
        include: { blockedNode: { select: { id: true, title: true, status: true } } },
      },
      comments: {
        orderBy: { createdAt: "asc" },
        take: 100,
        include: { user: { select: { id: true, name: true, email: true } } },
      },
      attachments: {
        orderBy: { createdAt: "desc" },
        select: { id: true, filename: true, mimeType: true, sizeBytes: true, kind: true, createdAt: true },
      },
    },
  });
  if (!node) throw new UserError("Item not found.");

  return {
    ...toApiItem(node),
    sprint: node.sprint,
    parents: node.parentLinks.map((l) => l.parentNode),
    children: node.childLinks.map((l) => l.childNode),
    blockedByDependencies: node.blockedBy.map((d) => ({ dependencyId: d.id, item: d.blockingNode })),
    blockingDependencies: node.blocking.map((d) => ({ dependencyId: d.id, item: d.blockedNode })),
    comments: node.comments.map((c) => ({
      id: c.id,
      body: c.body,
      createdAt: c.createdAt.toISOString(),
      author: c.user,
    })),
    attachments: node.attachments.map((a) => ({
      ...a,
      createdAt: a.createdAt.toISOString(),
    })),
  };
}

async function resolveNodeTypeId(projectId: string, typeId?: string, typeName?: string): Promise<string> {
  if (!typeId && !typeName) {
    throw new UserError("Provide either typeId or typeName when creating an item.");
  }
  const where: Prisma.NodeTypeWhereInput = typeId
    ? { id: typeId, projectId }
    : { projectId, name: { equals: typeName ?? "", mode: "insensitive" } };
  const found = await prisma.nodeType.findFirst({ where, select: { id: true } });
  if (!found) {
    throw new UserError(`Item type "${typeId ?? typeName}" was not found in this project.`);
  }
  return found.id;
}

interface CreateItemInput {
  projectId: string;
  title: string;
  typeId?: string;
  typeName?: string;
  fields?: Record<string, unknown>;
  description?: string;
  status?: (typeof NODE_STATUSES)[number];
  sprintId?: string | null;
  parentId?: string | null;
  assigneeId?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  obsidianPath?: string | null;
}

async function createItem(input: CreateItemInput) {
  const nodeTypeId = await resolveNodeTypeId(input.projectId, input.typeId, input.typeName);
  const created = await createNode(
    input.projectId,
    input.parentId ?? null,
    nodeTypeId,
    input.title,
    input.fields ?? {},
    input.sprintId ?? null,
    input.status
  );

  const extra: Parameters<typeof updateNode>[2] = {};
  if (input.description !== undefined) extra.description = input.description;
  if (input.assigneeId !== undefined) extra.assigneeId = input.assigneeId;
  if (input.startDate !== undefined) extra.startDate = input.startDate;
  if (input.endDate !== undefined) extra.endDate = input.endDate;
  if (input.obsidianPath !== undefined) extra.obsidianPath = input.obsidianPath;

  if (Object.keys(extra).length > 0) {
    unwrapActionResult(await updateNode(input.projectId, created.id, extra));
  }

  const fresh = await prisma.node.findUniqueOrThrow({ where: { id: created.id }, include: ITEM_INCLUDE });
  return toApiItem(fresh);
}

interface UpdateItemInput {
  projectId: string;
  itemId: string;
  title?: string;
  description?: string;
  fields?: Record<string, unknown>;
  status?: (typeof NODE_STATUSES)[number];
  archived?: boolean;
  startDate?: string | null;
  endDate?: string | null;
  assigneeId?: string | null;
  sprintId?: string | null;
  parentId?: string | null;
  obsidianPath?: string | null;
}

function buildNodeUpdates(input: UpdateItemInput): Parameters<typeof updateNode>[2] {
  const updates: Parameters<typeof updateNode>[2] = {};
  if (input.title !== undefined) updates.title = input.title;
  if (input.description !== undefined) updates.description = input.description;
  if (input.fields !== undefined) updates.content = input.fields;
  if (input.status !== undefined) updates.status = input.status;
  if (input.archived !== undefined) updates.isArchived = input.archived;
  if (input.startDate !== undefined) updates.startDate = input.startDate;
  if (input.endDate !== undefined) updates.endDate = input.endDate;
  if (input.assigneeId !== undefined) updates.assigneeId = input.assigneeId;
  if (input.obsidianPath !== undefined) updates.obsidianPath = input.obsidianPath;
  return updates;
}

async function updateItem(input: UpdateItemInput) {
  const updates = buildNodeUpdates(input);
  if (Object.keys(updates).length > 0) {
    unwrapActionResult(await updateNode(input.projectId, input.itemId, updates));
  }
  if (input.sprintId !== undefined) {
    await assignNodeToSprint(input.projectId, input.itemId, input.sprintId);
  }
  if (input.parentId !== undefined) {
    unwrapActionResult(await updateNodeParent(input.projectId, input.itemId, input.parentId));
  }
  const fresh = await prisma.node.findFirst({ where: { id: input.itemId, projectId: input.projectId }, include: ITEM_INCLUDE });
  if (!fresh) throw new UserError("Item not found.");
  return toApiItem(fresh);
}

function registerReadNodeTools(server: McpServer, ctx: McpAuthContext): void {
  server.registerTool(
    "list_items",
    {
      title: "List Items",
      description: "List items (nodes) in a project with optional filters.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        status: STATUS_ENUM.optional().describe("Filter by status (TODO, IN_PROGRESS, REVIEW, DONE)."),
        sprintId: z.string().optional().describe('Filter by sprint ID, or "none" for backlog items.'),
        nodeTypeId: z.string().optional().describe("Filter by item type ID."),
        assigneeId: z.string().optional().describe('Filter by user ID, "me", or "none".'),
        query: z.string().optional().describe("Case-insensitive substring match against title or description."),
        archived: z.boolean().optional().describe("Return archived items instead of active ones (default: false)."),
        limit: z.number().int().min(1).max(200).optional().describe("Max items to return (default: 50, max: 200)."),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => runTool(ctx, {}, () => listItems(args, ctx.userId))
  );

  server.registerTool(
    "get_item",
    {
      title: "Get Item",
      description: "Get full item details including custom fields, comments, parents, children, dependencies, and attachments.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        itemId: z.string().min(1).describe("Item ID."),
      },
      annotations: { readOnlyHint: true },
    },
    ({ projectId, itemId }) => runTool(ctx, {}, () => getItemDetails(projectId, itemId))
  );
}

function registerCreateUpdateNodeTools(server: McpServer, ctx: McpAuthContext): void {
  server.registerTool(
    "create_item",
    {
      title: "Create Item",
      description: "Create a new item (node) in a project using typeId or typeName.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        title: z.string().min(1).describe("Item title."),
        typeId: z.string().min(1).optional().describe("Item type ID (provide typeId or typeName)."),
        typeName: z.string().min(1).optional().describe("Item type name, case-insensitive (provide typeId or typeName)."),
        fields: z.record(z.string(), z.unknown()).optional().describe("Custom field values keyed by field name."),
        description: z.string().optional().describe("Markdown description."),
        status: STATUS_ENUM.optional().describe("Initial status (TODO, IN_PROGRESS, REVIEW, DONE)."),
        sprintId: z.string().nullable().optional().describe("Sprint ID or null."),
        parentId: z.string().nullable().optional().describe("Parent item ID or null."),
        assigneeId: z.string().nullable().optional().describe("Assignee user ID or null."),
        startDate: z.string().nullable().optional().describe("Start date (YYYY-MM-DD or ISO)."),
        endDate: z.string().nullable().optional().describe("End date (YYYY-MM-DD or ISO)."),
        obsidianPath: z.string().nullable().optional().describe("Optional Obsidian note path."),
      },
      annotations: { readOnlyHint: false },
    },
    (args) => runTool(ctx, { mutating: true }, () => createItem(args))
  );

  server.registerTool(
    "update_item",
    {
      title: "Update Item",
      description: "Update an existing item's title, description, status, fields, dates, assignee, sprint, parent, or Obsidian path.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        itemId: z.string().min(1).describe("Item ID."),
        title: z.string().min(1).optional(),
        description: z.string().optional(),
        fields: z.record(z.string(), z.unknown()).optional().describe("Partial custom field updates."),
        status: STATUS_ENUM.optional(),
        archived: z.boolean().optional(),
        startDate: z.string().nullable().optional(),
        endDate: z.string().nullable().optional(),
        assigneeId: z.string().nullable().optional(),
        sprintId: z.string().nullable().optional(),
        parentId: z.string().nullable().optional(),
        obsidianPath: z.string().nullable().optional(),
      },
      annotations: { readOnlyHint: false },
    },
    (args) => runTool(ctx, { mutating: true }, () => updateItem(args))
  );
}

function registerLifecycleNodeTools(server: McpServer, ctx: McpAuthContext): void {
  server.registerTool(
    "archive_item",
    {
      title: "Archive Item",
      description: "Archive or restore an item, optionally archiving its descendants as well.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        itemId: z.string().min(1).describe("Item ID."),
        archived: z.boolean().optional().describe("Set true to archive (default) or false to restore."),
        archiveChildren: z.boolean().optional().describe("Also archive non-archived descendants (default: false)."),
      },
      annotations: { readOnlyHint: false },
    },
    ({ projectId, itemId, archived, archiveChildren }) =>
      runTool(ctx, { mutating: true }, async () => {
        const target = archived ?? true;
        await archiveNode(projectId, itemId, target, archiveChildren ?? false);
        return { id: itemId, projectId, archived: target };
      })
  );

  server.registerTool(
    "delete_item",
    {
      title: "Delete Item",
      description: "Permanently delete an item from a project (creates an undo entry).",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        itemId: z.string().min(1).describe("Item ID."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    ({ projectId, itemId }) =>
      runTool(ctx, { mutating: true }, async () => {
        const res = await deleteNode(projectId, itemId);
        return { deleted: true, id: itemId, undoId: res.undoId ?? null };
      })
  );
}

export function registerNodeTools(server: McpServer, ctx: McpAuthContext): void {
  registerReadNodeTools(server, ctx);
  registerCreateUpdateNodeTools(server, ctx);
  registerLifecycleNodeTools(server, ctx);
}
