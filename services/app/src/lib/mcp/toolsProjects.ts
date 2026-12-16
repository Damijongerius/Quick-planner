import { z } from "zod";
import { Prisma } from "@prisma/client";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import prisma from "@/lib/db";
import { UserError } from "@/lib/errors";
import {
  archiveProject,
  createProject,
  getProject,
  getProjects,
  renameProject,
  unarchiveProject,
  updateProjectSettings,
  type ProjectSettingsUpdate,
} from "@/lib/actions";
import { getProjectAccess } from "@/lib/actions/helpers";
import { runTool, unwrapActionResult, type McpAuthContext } from "./auth";

const PROJECT_DETAIL_SELECT = {
  id: true,
  name: true,
  isArchived: true,
  icon: true,
  accentColor: true,
  obsidianVault: true,
  createdAt: true,
  updatedAt: true,
  nodeTypes: {
    orderBy: { createdAt: "asc" as const },
    select: {
      id: true,
      name: true,
      color: true,
      icon: true,
      isSprintEligible: true,
      fields: {
        select: { id: true, name: true, type: true, required: true, options: true },
      },
      allowedChildren: {
        select: {
          id: true,
          childNodeTypeId: true,
          childNodeTypeType: { select: { id: true, name: true } },
        },
      },
    },
  },
  sprints: {
    orderBy: [{ startDate: "asc" as const }, { createdAt: "asc" as const }],
    select: { id: true, name: true, status: true, startDate: true, endDate: true, capacity: true },
  },
  milestones: {
    orderBy: { date: "asc" as const },
    select: { id: true, name: true, date: true, color: true, description: true },
  },
  _count: { select: { nodes: true, members: true } },
} satisfies Prisma.ProjectSelect;

async function loadProjectDetails(projectId: string) {
  const access = await getProjectAccess(projectId);
  if (!access) throw new UserError("Project not found.");

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: PROJECT_DETAIL_SELECT,
  });
  if (!project) throw new UserError("Project not found.");

  const allowedRelations = project.nodeTypes.flatMap((parentType) =>
    parentType.allowedChildren.map((rel) => ({
      id: rel.id,
      parentTypeId: parentType.id,
      parentTypeName: parentType.name,
      childTypeId: rel.childNodeTypeType.id,
      childTypeName: rel.childNodeTypeType.name,
    }))
  );

  return {
    id: project.id,
    name: project.name,
    archived: project.isArchived,
    role: access.role,
    icon: project.icon,
    accentColor: project.accentColor,
    obsidianVault: project.obsidianVault,
    itemCount: project._count.nodes,
    memberCount: project._count.members + 1,
    nodeTypes: project.nodeTypes.map((t) => ({
      id: t.id,
      name: t.name,
      color: t.color,
      icon: t.icon,
      isSprintEligible: t.isSprintEligible,
      fields: t.fields,
    })),
    allowedRelations,
    sprints: project.sprints.map((s) => ({
      ...s,
      startDate: s.startDate?.toISOString().slice(0, 10) ?? null,
      endDate: s.endDate?.toISOString().slice(0, 10) ?? null,
    })),
    milestones: project.milestones.map((m) => ({
      ...m,
      date: m.date.toISOString().slice(0, 10),
    })),
  };
}

interface UpdateProjectInput {
  projectId: string;
  name?: string;
  archived?: boolean;
  obsidianVault?: string | null;
  icon?: string | null;
  accentColor?: string | null;
}

async function applyProjectUpdate(input: UpdateProjectInput) {
  if (input.name !== undefined) {
    unwrapActionResult(await renameProject(input.projectId, input.name));
  }
  if (input.archived === true) {
    await archiveProject(input.projectId);
  } else if (input.archived === false) {
    await unarchiveProject(input.projectId);
  }

  const settings: ProjectSettingsUpdate = {};
  if (input.obsidianVault !== undefined) settings.obsidianVault = input.obsidianVault;
  if (input.icon !== undefined) settings.icon = input.icon;
  if (input.accentColor !== undefined) settings.accentColor = input.accentColor;

  if (Object.keys(settings).length > 0) {
    unwrapActionResult(await updateProjectSettings(input.projectId, settings));
  }

  const updated = await getProject(input.projectId);
  if (!updated) throw new UserError("Project not found.");
  return {
    id: updated.id,
    name: updated.name,
    archived: updated.isArchived,
    icon: updated.icon ?? null,
    accentColor: updated.accentColor ?? null,
    obsidianVault: updated.obsidianVault ?? null,
  };
}

function registerReadProjectTools(server: McpServer, ctx: McpAuthContext): void {
  server.registerTool(
    "list_projects",
    {
      title: "List Projects",
      description: "List Quick Planner projects accessible to the authenticated token.",
      inputSchema: {
        includeArchived: z.boolean().optional().describe("Include archived projects (default: false)."),
      },
      annotations: { readOnlyHint: true },
    },
    ({ includeArchived }) =>
      runTool(ctx, {}, async () => {
        const projects = await getProjects();
        const filtered = includeArchived ? projects : projects.filter((p) => !p.isArchived);
        return {
          projects: filtered.map((p) => ({
            id: p.id,
            name: p.name,
            role: p.role,
            archived: p.isArchived,
            obsidianVault: p.obsidianVault ?? null,
            icon: p.icon ?? null,
            accentColor: p.accentColor ?? null,
          })),
        };
      })
  );

  server.registerTool(
    "get_project",
    {
      title: "Get Project",
      description: "Get full project metadata including item types, custom field definitions, allowed relations, sprints, and milestones.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
      },
      annotations: { readOnlyHint: true },
    },
    ({ projectId }) => runTool(ctx, {}, () => loadProjectDetails(projectId))
  );
}

function registerWriteProjectTools(server: McpServer, ctx: McpAuthContext): void {
  server.registerTool(
    "create_project",
    {
      title: "Create Project",
      description: "Create a new Quick Planner project, optionally seeded with starter types or a template ID.",
      inputSchema: {
        name: z.string().min(1).describe("Project name."),
        template: z
          .union([z.boolean(), z.string()])
          .optional()
          .describe("Set true for Epic/Story/Task starter types, or pass a template ID."),
      },
      annotations: { readOnlyHint: false },
    },
    ({ name, template }) =>
      runTool(ctx, { mutating: true }, async () => {
        const created = await createProject(name, template ?? false);
        return { id: created.id, name: created.name, archived: created.isArchived };
      })
  );

  server.registerTool(
    "update_project",
    {
      title: "Update Project",
      description: "Rename a project, archive/unarchive it, or update its Obsidian vault, icon, or accent color.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        name: z.string().min(1).optional().describe("New project name."),
        archived: z.boolean().optional().describe("Set true to archive or false to unarchive."),
        obsidianVault: z.string().nullable().optional().describe("Obsidian vault name, or null to clear."),
        icon: z.string().nullable().optional().describe("Icon name or emoji, or null to clear."),
        accentColor: z.string().nullable().optional().describe("Hex accent color (#rrggbb), or null to clear."),
      },
      annotations: { readOnlyHint: false },
    },
    (args) => runTool(ctx, { mutating: true }, () => applyProjectUpdate(args))
  );
}

export function registerProjectTools(server: McpServer, ctx: McpAuthContext): void {
  registerReadProjectTools(server, ctx);
  registerWriteProjectTools(server, ctx);
}
