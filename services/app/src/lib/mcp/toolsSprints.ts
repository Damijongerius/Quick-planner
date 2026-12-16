import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import prisma from "@/lib/db";
import { UserError } from "@/lib/errors";
import { SPRINT_STATUSES } from "@/lib/constants";
import {
  createMilestone,
  createSprint,
  deleteSprint,
  getMilestones,
  getSprints,
  updateSprint,
  updateSprintStatus,
} from "@/lib/actions";
import { getProjectAccess } from "@/lib/actions/helpers";
import { runTool, unwrapActionResult, type McpAuthContext } from "./auth";

const SPRINT_STATUS_ENUM = z.enum(SPRINT_STATUSES);

interface UpdateSprintInput {
  projectId: string;
  sprintId: string;
  name?: string;
  startDate?: string | null;
  endDate?: string | null;
  capacity?: number | null;
  status?: (typeof SPRINT_STATUSES)[number];
}

async function applySprintUpdate(input: UpdateSprintInput) {
  const details: Parameters<typeof updateSprint>[2] = {};
  if (input.name !== undefined) details.name = input.name;
  if (input.startDate !== undefined) details.startDate = input.startDate;
  if (input.endDate !== undefined) details.endDate = input.endDate;
  if (input.capacity !== undefined) details.capacity = input.capacity;

  if (Object.keys(details).length > 0) {
    unwrapActionResult(await updateSprint(input.projectId, input.sprintId, details));
  }
  if (input.status !== undefined) {
    await updateSprintStatus(input.projectId, input.sprintId, input.status);
  }

  const sprint = await prisma.sprint.findFirst({
    where: { id: input.sprintId, projectId: input.projectId },
    select: { id: true, name: true, status: true, startDate: true, endDate: true, capacity: true },
  });
  if (!sprint) throw new UserError("Sprint not found.");
  return {
    ...sprint,
    startDate: sprint.startDate?.toISOString().slice(0, 10) ?? null,
    endDate: sprint.endDate?.toISOString().slice(0, 10) ?? null,
  };
}

function registerSprintCrudTools(server: McpServer, ctx: McpAuthContext): void {
  server.registerTool(
    "list_sprints",
    {
      title: "List Sprints",
      description: "List all sprints in a project with item progress counts.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
      },
      annotations: { readOnlyHint: true },
    },
    ({ projectId }) =>
      runTool(ctx, {}, async () => {
        if (!(await getProjectAccess(projectId))) throw new UserError("Project not found.");
        return { sprints: await getSprints(projectId) };
      })
  );

  server.registerTool(
    "create_sprint",
    {
      title: "Create Sprint",
      description: "Create a new sprint in a project.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        name: z.string().min(1).describe("Sprint name."),
        startDate: z.string().optional().describe("Optional start date (YYYY-MM-DD)."),
        endDate: z.string().optional().describe("Optional end date (YYYY-MM-DD)."),
      },
      annotations: { readOnlyHint: false },
    },
    ({ projectId, name, startDate, endDate }) =>
      runTool(ctx, { mutating: true }, () => createSprint(projectId, name, startDate, endDate))
  );

  server.registerTool(
    "update_sprint",
    {
      title: "Update Sprint",
      description: "Update a sprint's name, dates, capacity, or status (PLANNED, ACTIVE, COMPLETED).",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        sprintId: z.string().min(1).describe("Sprint ID."),
        name: z.string().min(1).optional(),
        startDate: z.string().nullable().optional(),
        endDate: z.string().nullable().optional(),
        capacity: z.number().nullable().optional(),
        status: SPRINT_STATUS_ENUM.optional(),
      },
      annotations: { readOnlyHint: false },
    },
    (args) => runTool(ctx, { mutating: true }, () => applySprintUpdate(args))
  );

  server.registerTool(
    "delete_sprint",
    {
      title: "Delete Sprint",
      description: "Delete a sprint from a project (items in the sprint return to the backlog).",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        sprintId: z.string().min(1).describe("Sprint ID."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    ({ projectId, sprintId }) =>
      runTool(ctx, { mutating: true }, async () => {
        await deleteSprint(projectId, sprintId);
        return { deleted: true, id: sprintId };
      })
  );
}

function registerMilestoneTools(server: McpServer, ctx: McpAuthContext): void {
  server.registerTool(
    "list_milestones",
    {
      title: "List Milestones",
      description: "List timeline milestones for a project.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
      },
      annotations: { readOnlyHint: true },
    },
    ({ projectId }) =>
      runTool(ctx, {}, async () => {
        if (!(await getProjectAccess(projectId))) throw new UserError("Project not found.");
        return { milestones: await getMilestones(projectId) };
      })
  );

  server.registerTool(
    "create_milestone",
    {
      title: "Create Milestone",
      description: "Create a timeline milestone in a project.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        name: z.string().min(1).describe("Milestone name."),
        date: z.string().min(1).describe("Target date (YYYY-MM-DD or ISO date)."),
        color: z.string().optional().describe("Optional hex color (#rrggbb)."),
        description: z.string().optional().describe("Optional short description (max 500 chars)."),
      },
      annotations: { readOnlyHint: false },
    },
    ({ projectId, name, date, color, description }) =>
      runTool(ctx, { mutating: true }, async () => {
        const res = await createMilestone(projectId, { name, date, color, description });
        unwrapActionResult(res);
        return {
          id: res.id ?? null,
          projectId,
          name,
          date,
          color: color ?? "#f59e0b",
          description: description ?? null,
        };
      })
  );
}

export function registerSprintTools(server: McpServer, ctx: McpAuthContext): void {
  registerSprintCrudTools(server, ctx);
  registerMilestoneTools(server, ctx);
}
