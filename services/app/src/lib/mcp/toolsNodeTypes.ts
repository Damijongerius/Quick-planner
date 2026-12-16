import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import prisma from "@/lib/db";
import { UserError } from "@/lib/errors";
import { FIELD_TYPES } from "@/lib/constants";
import {
  addFieldDefinition,
  createNodeType,
  createRelation,
  deleteNodeType,
  deleteRelation,
  removeFieldDefinition,
  updateNodeType,
} from "@/lib/actions";
import { requireProjectAccess } from "@/lib/actions/helpers";
import { runTool, unwrapActionResult, type McpAuthContext } from "./auth";

const FIELD_TYPE_ENUM = z.enum(FIELD_TYPES);
const DEFAULT_COLOR = "#3b82f6";
const DEFAULT_ICON = "Target";

interface CreateNodeTypeInput {
  projectId: string;
  name: string;
  color?: string;
  icon?: string;
  isSprintEligible?: boolean;
}

interface UpdateNodeTypeInput {
  projectId: string;
  nodeTypeId: string;
  name?: string;
  color?: string;
  icon?: string;
  isSprintEligible?: boolean;
}

interface AddFieldDefinitionInput {
  projectId: string;
  nodeTypeId: string;
  name: string;
  type: (typeof FIELD_TYPES)[number];
  required?: boolean;
  options?: string[];
}

async function handleCreateNodeType(input: CreateNodeTypeInput) {
  const formData = new FormData();
  formData.set("name", input.name);
  if (input.color !== undefined) formData.set("color", input.color);
  if (input.icon !== undefined) formData.set("icon", input.icon);

  await createNodeType(input.projectId, formData);

  const created = await prisma.nodeType.findFirst({
    where: { projectId: input.projectId, name: input.name.trim() },
    orderBy: { createdAt: "desc" },
    select: { id: true, name: true, color: true, icon: true, isSprintEligible: true },
  });
  if (!created) throw new UserError("Node type could not be loaded after creation.");

  if (input.isSprintEligible === false) {
    await updateNodeType(
      input.projectId,
      created.id,
      created.name,
      created.color ?? DEFAULT_COLOR,
      created.icon ?? DEFAULT_ICON,
      false
    );
    return { ...created, projectId: input.projectId, isSprintEligible: false };
  }

  return { ...created, projectId: input.projectId };
}

async function handleUpdateNodeType(input: UpdateNodeTypeInput) {
  await requireProjectAccess(input.projectId);
  const existing = await prisma.nodeType.findFirst({
    where: { id: input.nodeTypeId, projectId: input.projectId },
    select: { id: true, name: true, color: true, icon: true, isSprintEligible: true },
  });
  if (!existing) throw new UserError("Node type not found.");

  const nextName = input.name ?? existing.name;
  const nextColor = input.color ?? existing.color ?? DEFAULT_COLOR;
  const nextIcon = input.icon ?? existing.icon ?? DEFAULT_ICON;
  const nextEligible = input.isSprintEligible ?? existing.isSprintEligible;

  await updateNodeType(input.projectId, existing.id, nextName, nextColor, nextIcon, nextEligible);

  const fresh = await prisma.nodeType.findFirst({
    where: { id: existing.id, projectId: input.projectId },
    select: { id: true, name: true, color: true, icon: true, isSprintEligible: true },
  });
  if (!fresh) throw new UserError("Node type not found.");
  return { ...fresh, projectId: input.projectId };
}

async function handleAddFieldDefinition(input: AddFieldDefinitionInput) {
  unwrapActionResult(
    await addFieldDefinition(input.projectId, input.nodeTypeId, input.name, input.type, input.options)
  );

  const created = await prisma.fieldDefinition.findFirst({
    where: {
      nodeTypeId: input.nodeTypeId,
      name: { equals: input.name.trim(), mode: "insensitive" },
    },
    select: { id: true, nodeTypeId: true, name: true, type: true, required: true, options: true },
  });
  if (!created) throw new UserError("Field definition could not be loaded after creation.");

  if (input.required === true) {
    const updated = await prisma.fieldDefinition.update({
      where: { id: created.id },
      data: { required: true },
      select: { id: true, nodeTypeId: true, name: true, type: true, required: true, options: true },
    });
    return { ...updated, projectId: input.projectId };
  }

  return { ...created, projectId: input.projectId };
}

async function handleAllowRelation(
  projectId: string,
  parentNodeTypeId: string,
  childNodeTypeId: string
) {
  await createRelation(projectId, parentNodeTypeId, childNodeTypeId);
  const relation = await prisma.allowedRelation.findFirst({
    where: { parentNodeTypeId, childNodeTypeId, parentNodeType: { projectId } },
    select: { id: true },
  });
  return {
    id: relation?.id ?? null,
    projectId,
    parentNodeTypeId,
    childNodeTypeId,
  };
}

async function handleDisallowRelation(
  projectId: string,
  parentNodeTypeId: string,
  childNodeTypeId: string
) {
  await requireProjectAccess(projectId);
  const existing = await prisma.allowedRelation.findFirst({
    where: { parentNodeTypeId, childNodeTypeId, parentNodeType: { projectId } },
    select: { id: true },
  });
  if (!existing) throw new UserError("Allowed relation not found.");

  await deleteRelation(projectId, existing.id);
  return {
    removed: true,
    id: existing.id,
    projectId,
    parentNodeTypeId,
    childNodeTypeId,
  };
}

function registerNodeTypeCrudTools(server: McpServer, ctx: McpAuthContext): void {
  server.registerTool(
    "create_node_type",
    {
      title: "Create Item Type",
      description: "Create a custom item type (NodeType) in a project blueprint.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        name: z.string().min(1).describe("Item type name (e.g. Epic, Story, Task, Bug)."),
        color: z.string().min(1).optional().describe("Optional hex color (default: #3b82f6)."),
        icon: z.string().min(1).optional().describe("Optional Lucide icon name (default: Target)."),
        isSprintEligible: z.boolean().optional().describe("Whether items of this type can be assigned to sprints (default: true)."),
      },
      annotations: { readOnlyHint: false },
    },
    (args) => runTool(ctx, { mutating: true }, () => handleCreateNodeType(args))
  );

  server.registerTool(
    "update_node_type",
    {
      title: "Update Item Type",
      description: "Update an existing item type's name, color, icon, or sprint eligibility.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        nodeTypeId: z.string().min(1).describe("Item type (NodeType) ID."),
        name: z.string().min(1).optional().describe("New item type name."),
        color: z.string().min(1).optional().describe("New hex color."),
        icon: z.string().min(1).optional().describe("New Lucide icon name."),
        isSprintEligible: z.boolean().optional().describe("Whether items of this type can be placed in sprints."),
      },
      annotations: { readOnlyHint: false },
    },
    (args) => runTool(ctx, { mutating: true }, () => handleUpdateNodeType(args))
  );

  server.registerTool(
    "delete_node_type",
    {
      title: "Delete Item Type",
      description: "Delete an unused item type from a project (fails if any items still use this type).",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        nodeTypeId: z.string().min(1).describe("Item type (NodeType) ID."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    ({ projectId, nodeTypeId }) =>
      runTool(ctx, { mutating: true }, async () => {
        unwrapActionResult(await deleteNodeType(projectId, nodeTypeId));
        return { deleted: true, projectId, nodeTypeId };
      })
  );
}

function registerFieldDefinitionTools(server: McpServer, ctx: McpAuthContext): void {
  server.registerTool(
    "add_field_definition",
    {
      title: "Add Field Definition",
      description: "Add a custom field definition to an item type (TEXT, NUMBER, DATE, CHECKBOX, or SELECT).",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        nodeTypeId: z.string().min(1).describe("Item type (NodeType) ID."),
        name: z.string().min(1).describe("Field name (unique within this item type)."),
        type: FIELD_TYPE_ENUM.describe("Field type: TEXT, NUMBER, DATE, CHECKBOX, or SELECT."),
        required: z.boolean().optional().describe("Whether this field is required on new items (default: false)."),
        options: z
          .array(z.string().min(1))
          .optional()
          .describe("Allowed option labels (required when type is SELECT)."),
      },
      annotations: { readOnlyHint: false },
    },
    (args) => runTool(ctx, { mutating: true }, () => handleAddFieldDefinition(args))
  );

  server.registerTool(
    "delete_field_definition",
    {
      title: "Delete Field Definition",
      description: "Remove a custom field definition from an item type.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        fieldId: z.string().min(1).describe("FieldDefinition ID."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    ({ projectId, fieldId }) =>
      runTool(ctx, { mutating: true }, async () => {
        await removeFieldDefinition(projectId, fieldId);
        return { deleted: true, projectId, fieldId };
      })
  );
}

function registerAllowedRelationTools(server: McpServer, ctx: McpAuthContext): void {
  server.registerTool(
    "allow_relation",
    {
      title: "Allow Parent-Child Relation",
      description: "Allow items of childNodeTypeId to be nested under items of parentNodeTypeId.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        parentNodeTypeId: z.string().min(1).describe("Parent item type ID."),
        childNodeTypeId: z.string().min(1).describe("Child item type ID."),
      },
      annotations: { readOnlyHint: false },
    },
    ({ projectId, parentNodeTypeId, childNodeTypeId }) =>
      runTool(ctx, { mutating: true }, () =>
        handleAllowRelation(projectId, parentNodeTypeId, childNodeTypeId)
      )
  );

  server.registerTool(
    "disallow_relation",
    {
      title: "Disallow Parent-Child Relation",
      description: "Remove an allowed parent-child relation between two item types.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        parentNodeTypeId: z.string().min(1).describe("Parent item type ID."),
        childNodeTypeId: z.string().min(1).describe("Child item type ID."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    ({ projectId, parentNodeTypeId, childNodeTypeId }) =>
      runTool(ctx, { mutating: true }, () =>
        handleDisallowRelation(projectId, parentNodeTypeId, childNodeTypeId)
      )
  );
}

export function registerNodeTypeTools(server: McpServer, ctx: McpAuthContext): void {
  registerNodeTypeCrudTools(server, ctx);
  registerFieldDefinitionTools(server, ctx);
  registerAllowedRelationTools(server, ctx);
}
