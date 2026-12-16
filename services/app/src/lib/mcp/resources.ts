import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import prisma from "@/lib/db";
import { UserError } from "@/lib/errors";
import { NODE_STATUSES, SPRINT_STATUSES } from "@/lib/constants";
import { getProjects } from "@/lib/actions";
import { getProjectAccess } from "@/lib/actions/helpers";

export const PROJECTS_RESOURCE_URI = "quickplanner://projects";
export const PROJECT_SCHEMA_URI_TEMPLATE = "quickplanner://projects/{projectId}/schema";

export function projectSchemaUri(projectId: string): string {
  return `quickplanner://projects/${encodeURIComponent(projectId)}/schema`;
}

function extractProjectId(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = value?.trim() ?? "";
  if (!trimmed) throw new UserError("Missing projectId in resource URI.");
  return trimmed;
}

async function readProjectSchema(projectId: string) {
  const access = await getProjectAccess(projectId);
  if (!access) throw new UserError("Project not found.");

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: {
      id: true,
      name: true,
      isArchived: true,
      obsidianVault: true,
      nodeTypes: {
        orderBy: { createdAt: "asc" },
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
              childNodeTypeType: { select: { id: true, name: true } },
            },
          },
        },
      },
      sprints: {
        where: { status: { in: ["ACTIVE", "PLANNED"] } },
        orderBy: [{ startDate: "asc" }, { createdAt: "asc" }],
        select: { id: true, name: true, status: true, startDate: true, endDate: true, capacity: true },
      },
    },
  });
  if (!project) throw new UserError("Project not found.");

  const allowedRelations = project.nodeTypes.flatMap((parentType) =>
    parentType.allowedChildren.map((rel) => ({
      parentTypeId: parentType.id,
      parentTypeName: parentType.name,
      childTypeId: rel.childNodeTypeType.id,
      childTypeName: rel.childNodeTypeType.name,
    }))
  );

  return {
    project: {
      id: project.id,
      name: project.name,
      archived: project.isArchived,
      role: access.role,
      obsidianVault: project.obsidianVault,
    },
    statuses: NODE_STATUSES,
    sprintStatuses: SPRINT_STATUSES,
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
  };
}

export function registerResources(server: McpServer): void {
  server.registerResource(
    "projects",
    PROJECTS_RESOURCE_URI,
    {
      title: "Accessible Projects",
      description: "List of Quick Planner projects accessible to the authenticated API token.",
      mimeType: "application/json",
    },
    async (uri) => {
      const projects = await getProjects();
      const payload = {
        projects: projects.map((p) => ({
          id: p.id,
          name: p.name,
          role: p.role,
          archived: p.isArchived,
          schemaUri: projectSchemaUri(p.id),
        })),
      };
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    }
  );

  const schemaTemplate = new ResourceTemplate(PROJECT_SCHEMA_URI_TEMPLATE, {
    list: async () => {
      const projects = await getProjects();
      return {
        resources: projects.map((p) => ({
          uri: projectSchemaUri(p.id),
          name: `${p.name} Schema`,
          description: `Item types, custom fields, allowed relations, and active sprints for ${p.name}.`,
          mimeType: "application/json",
        })),
      };
    },
  });

  server.registerResource(
    "project-schema",
    schemaTemplate,
    {
      title: "Project Schema",
      description: "NodeTypes, FieldDefinitions, AllowedRelations, and active/planned Sprints for a project.",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const projectId = extractProjectId(variables.projectId);
      const schema = await readProjectSchema(projectId);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(schema, null, 2),
          },
        ],
      };
    }
  );
}
