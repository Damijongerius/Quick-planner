import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { GetPromptResult } from "@modelcontextprotocol/sdk/types.js";
import { projectSchemaUri } from "./resources";

function userPrompt(description: string, text: string): GetPromptResult {
  return {
    description,
    messages: [
      {
        role: "user",
        content: { type: "text", text },
      },
    ],
  };
}

function buildSprintStandupPrompt(projectId: string): GetPromptResult {
  const schemaUri = projectSchemaUri(projectId);
  const text = [
    `Prepare a concise daily sprint standup report for Quick Planner project "${projectId}".`,
    "",
    "Follow these steps:",
    `1. Inspect the project schema (${schemaUri} or \`get_project\`) and active sprints (\`list_sprints\`).`,
    "2. Identify the active sprint (or the most recently updated planned sprint if none is active) and fetch its items with `list_items`.",
    "3. For any item that has `blockedBy` dependencies or is in `IN_PROGRESS` / `REVIEW`, call `get_item` or `list_comments` to check recent updates and blockers.",
    "4. Summarize clearly under four headings:",
    "   - **Completed / Ready for Review**",
    "   - **In Progress** (with assignees)",
    "   - **Blockers & Risks** (cite blocking item IDs and titles)",
    "   - **Recommended Next Actions**",
  ].join("\n");

  return userPrompt("Generate a concise standup summary for the active sprint.", text);
}

function buildPlanSprintPrompt(
  projectId: string,
  sprintName?: string,
  capacity?: string
): GetPromptResult {
  const targetName = sprintName?.trim() ? `"${sprintName.trim()}"` : "the next planned sprint";
  const capacityNote = capacity?.trim()
    ? `Target sprint capacity: ${capacity.trim()}.`
    : "Use the sprint's configured capacity if available, or ask if no capacity is set.";

  const text = [
    `Help plan ${targetName} for Quick Planner project "${projectId}".`,
    capacityNote,
    "",
    "Follow these steps:",
    "1. Call `get_project` and `list_sprints` to inspect sprint-eligible item types, custom estimate/priority fields, and existing sprints.",
    '2. Call `list_items` with `sprintId: "none"` to review backlog items, including their status, estimates, and `blockedBy` dependencies.',
    "3. Propose a balanced sprint scope that respects dependencies, priorities, and capacity—highlighting any unestimated or blocked items.",
    "4. Wait for confirmation (or proceed if already instructed), then create or update the sprint (`create_sprint` / `update_sprint`) and assign selected items in one batch with `bulk_update_items`.",
  ].join("\n");

  return userPrompt("Review backlog priorities and plan the next sprint.", text);
}

function buildTriageBacklogPrompt(projectId: string): GetPromptResult {
  const text = [
    `Audit and triage the backlog for Quick Planner project "${projectId}".`,
    "",
    "Follow these steps:",
    "1. Call `get_project` to see the item types, required custom fields, and active milestones.",
    '2. Call `list_items` with `sprintId: "none"` (and optionally `search_items` for duplicate topics) to inspect backlog items.',
    "3. Group findings into:",
    "   - **Unestimated or Missing Required Fields**",
    "   - **Unassigned High-Priority Items**",
    "   - **Overdue or Stale Items** (past `endDate` or stuck in `IN_PROGRESS` / `REVIEW`)",
    "   - **Potential Duplicates or Archive Candidates**",
    "4. Propose concrete cleanup actions and, once confirmed, apply batch changes with `bulk_update_items` or individual fixes with `update_item` / `archive_item`.",
  ].join("\n");

  return userPrompt("Find unestimated, unassigned, stale, or overdue backlog items.", text);
}

function buildScaffoldProjectPrompt(goal: string, projectName?: string): GetPromptResult {
  const nameLine = projectName?.trim()
    ? `Use project name "${projectName.trim()}".`
    : "Suggest a crisp, descriptive project name based on the goal.";

  const text = [
    `Design and scaffold a new Quick Planner project for the following goal:`,
    `> ${goal.trim()}`,
    "",
    nameLine,
    "",
    "Follow these steps:",
    "1. Create the project with `create_project` (pass `template: false` so we can define a tailored blueprint).",
    "2. Create 2–4 custom item types with `create_node_type` (set `isSprintEligible: false` on high-level containers like Epics/Initiatives and `true` on executable work items).",
    "3. Add meaningful custom fields to each type with `add_field_definition` (e.g., Priority SELECT, Effort NUMBER, Target DATE).",
    "4. Configure hierarchy rules with `allow_relation` so child items nest cleanly under parent types.",
    "5. Optionally create an initial sprint (`create_sprint`) and key milestones (`create_milestone`).",
    "6. Seed a practical starter set of items (`create_item`, `set_parent`, `add_dependency`) and present a summary of the new workspace.",
  ].join("\n");

  return userPrompt("Scaffold a new Quick Planner project with custom types, fields, and starter items.", text);
}

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "sprint_standup",
    {
      title: "Sprint Standup",
      description: "Inspect the active sprint, blockers, and recent comments to produce a concise standup summary.",
      argsSchema: {
        projectId: z.string().min(1).describe("Quick Planner project ID."),
      },
    },
    ({ projectId }) => buildSprintStandupPrompt(projectId)
  );

  server.registerPrompt(
    "plan_sprint",
    {
      title: "Plan Sprint",
      description: "Review backlog priorities, dependencies, and capacity, then propose and apply sprint assignments.",
      argsSchema: {
        projectId: z.string().min(1).describe("Quick Planner project ID."),
        sprintName: z.string().optional().describe("Optional name for the sprint being planned."),
        capacity: z.string().optional().describe("Optional target capacity (e.g. '30 points' or '12 items')."),
      },
    },
    ({ projectId, sprintName, capacity }) => buildPlanSprintPrompt(projectId, sprintName, capacity)
  );

  server.registerPrompt(
    "triage_backlog",
    {
      title: "Triage Backlog",
      description: "Identify unestimated, unassigned, stale, or overdue backlog items and propose cleanup updates.",
      argsSchema: {
        projectId: z.string().min(1).describe("Quick Planner project ID."),
      },
    },
    ({ projectId }) => buildTriageBacklogPrompt(projectId)
  );

  server.registerPrompt(
    "scaffold_project",
    {
      title: "Scaffold Project",
      description: "Create a new project with custom item types, custom fields, allowed relations, and starter items.",
      argsSchema: {
        goal: z.string().min(1).describe("What you want to plan or build in this project."),
        projectName: z.string().optional().describe("Optional name for the new project."),
      },
    },
    ({ goal, projectName }) => buildScaffoldProjectPrompt(goal, projectName)
  );
}
