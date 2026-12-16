import { z } from "zod";
import { Prisma } from "@prisma/client";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import prisma from "@/lib/db";
import { UserError } from "@/lib/errors";
import { NODE_STATUSES } from "@/lib/constants";
import { accessibleBy, getProjectAccess } from "@/lib/actions/helpers";
import { runTool, type McpAuthContext } from "./auth";

const STATUS_ENUM = z.enum(NODE_STATUSES);
const MAX_QUERY_LENGTH = 200;
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
const SNIPPET_RADIUS = 60;

export type SearchMatchSource = "title" | "description" | "comment";

export interface SearchItemsInput {
  query: string;
  projectId?: string;
  status?: (typeof NODE_STATUSES)[number];
  archived?: boolean;
  limit?: number;
}

interface SearchMatchCandidate {
  title: string;
  description: string | null;
  comments: Array<{ body: string }>;
}

/** Builds a concise single-line snippet centered around the first case-insensitive match of query. */
export function buildMatchSnippet(text: string, query: string, radius = SNIPPET_RADIUS): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "";

  const lowerText = normalized.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const matchIndex = lowerText.indexOf(lowerQuery);
  if (matchIndex === -1) {
    const cap = radius * 2;
    return normalized.length > cap ? `${normalized.slice(0, cap).trimEnd()}…` : normalized;
  }

  const start = Math.max(0, matchIndex - radius);
  const end = Math.min(normalized.length, matchIndex + lowerQuery.length + radius);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < normalized.length ? "…" : "";
  return `${prefix}${normalized.slice(start, end).trim()}${suffix}`;
}

/** Identifies which fields matched the query and produces a concise contextual snippet. */
export function extractMatchDetails(
  row: SearchMatchCandidate,
  query: string
): { matchedIn: SearchMatchSource[]; snippet: string } {
  const needle = query.toLowerCase();
  const matchedIn: SearchMatchSource[] = [];

  const titleMatched = row.title.toLowerCase().includes(needle);
  const descText = row.description ?? "";
  const descMatched = descText.toLowerCase().includes(needle);
  const matchedComment = row.comments.find((c) => c.body.toLowerCase().includes(needle));

  if (titleMatched) matchedIn.push("title");
  if (descMatched) matchedIn.push("description");
  if (matchedComment) matchedIn.push("comment");

  let snippetSource = row.title;
  if (descMatched) snippetSource = descText;
  else if (matchedComment) snippetSource = matchedComment.body;

  return {
    matchedIn,
    snippet: buildMatchSnippet(snippetSource, query),
  };
}

function buildSearchWhere(
  input: SearchItemsInput,
  query: string,
  userId: string
): Prisma.NodeWhereInput {
  const where: Prisma.NodeWhereInput = {
    isArchived: input.archived ?? false,
    OR: [
      { title: { contains: query, mode: "insensitive" } },
      { description: { contains: query, mode: "insensitive" } },
      { comments: { some: { body: { contains: query, mode: "insensitive" } } } },
    ],
  };

  if (input.projectId) {
    where.projectId = input.projectId;
  } else {
    where.project = accessibleBy(userId);
  }
  if (input.status) where.status = input.status;
  return where;
}

async function searchItems(input: SearchItemsInput, userId: string) {
  const query = input.query.trim().slice(0, MAX_QUERY_LENGTH);
  if (!query) throw new UserError("Search query cannot be empty.");

  if (input.projectId) {
    const access = await getProjectAccess(input.projectId);
    if (!access) throw new UserError("Project not found.");
  }

  const take = Math.min(Math.max(input.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const rows = await prisma.node.findMany({
    where: buildSearchWhere(input, query, userId),
    take,
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    select: {
      id: true,
      projectId: true,
      title: true,
      description: true,
      status: true,
      obsidianPath: true,
      project: { select: { name: true } },
      type: { select: { id: true, name: true } },
      comments: {
        where: { body: { contains: query, mode: "insensitive" } },
        orderBy: { createdAt: "desc" },
        take: 3,
        select: { body: true },
      },
    },
  });

  const items = rows.map((row) => {
    const { matchedIn, snippet } = extractMatchDetails(row, query);
    return {
      id: row.id,
      projectId: row.projectId,
      projectName: row.project.name,
      title: row.title,
      status: row.status,
      type: row.type,
      obsidianPath: row.obsidianPath ?? null,
      matchedIn,
      snippet,
    };
  });

  return { query, count: items.length, items };
}

export function registerSearchTools(server: McpServer, ctx: McpAuthContext): void {
  server.registerTool(
    "search_items",
    {
      title: "Search Items",
      description:
        "Full-text case-insensitive search across item titles, descriptions, and comments in one project or across all accessible projects.",
      inputSchema: {
        query: z.string().min(1).describe("Search text to match against item titles, descriptions, and comments."),
        projectId: z.string().min(1).optional().describe("Optional project ID to scope the search; omit to search all accessible projects."),
        status: STATUS_ENUM.optional().describe("Optional status filter (TODO, IN_PROGRESS, REVIEW, DONE)."),
        archived: z.boolean().optional().describe("Search archived items instead of active ones (default: false)."),
        limit: z.number().int().min(1).max(MAX_LIMIT).optional().describe("Max matches to return (1-100, default: 25)."),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => runTool(ctx, {}, () => searchItems(args, ctx.userId))
  );
}
