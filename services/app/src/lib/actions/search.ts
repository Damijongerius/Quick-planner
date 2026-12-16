"use server";

import prisma from "@/lib/db";
import { accessibleBy, getProjectViewerId } from "./helpers";
import {
  rankSearchHits,
  scoreMatch,
  snippetAround,
  type ProjectHit,
  type SearchHit,
  type SearchMatchSource,
  type WorkspaceSearchResult,
} from "@/lib/search";

const MAX_QUERY_LEN = 120;
const RECENT_ITEMS_LIMIT = 8;
const RECENT_PROJECTS_LIMIT = 10;
const SEARCH_LIMIT = 20;

const NODE_SEARCH_SELECT = {
  id: true,
  title: true,
  description: true,
  status: true,
  obsidianPath: true,
  updatedAt: true,
  type: { select: { name: true, icon: true, color: true } },
} as const;

const PROJECT_SEARCH_SELECT = {
  id: true,
  name: true,
  icon: true,
  accentColor: true,
  isArchived: true,
  updatedAt: true,
} as const;

type NodeSearchRow = {
  id: string;
  title: string;
  description: string | null;
  status: string;
  obsidianPath: string | null;
  updatedAt: Date;
  type: { name: string; icon: string | null; color: string | null };
};

type CommentSearchRow = {
  body: string;
  node: NodeSearchRow;
};

type ProjectSearchRow = {
  id: string;
  name: string;
  icon: string | null;
  accentColor: string | null;
  isArchived: boolean;
  updatedAt: Date;
};

function mapNodeToHit(
  node: NodeSearchRow,
  matchedIn: SearchMatchSource,
  snippet: string
): SearchHit {
  return {
    id: node.id,
    title: node.title,
    status: node.status,
    nodeTypeName: node.type.name,
    nodeTypeIcon: node.type.icon ?? "Target",
    nodeTypeColor: node.type.color ?? "#3b82f6",
    obsidianPath: node.obsidianPath,
    matchedIn,
    snippet,
    updatedAt: node.updatedAt.toISOString(),
  };
}

function mapProjectToHit(project: ProjectSearchRow): ProjectHit {
  return {
    id: project.id,
    name: project.name,
    icon: project.icon,
    accentColor: project.accentColor,
    isArchived: project.isArchived,
    updatedAt: project.updatedAt.toISOString(),
  };
}

function mergeNodeAndCommentHits(
  nodes: readonly NodeSearchRow[],
  comments: readonly CommentSearchRow[],
  query: string
): SearchHit[] {
  const byId = new Map<string, SearchHit>();
  const lowerQuery = query.toLowerCase();

  for (const node of nodes) {
    const titleMatched = node.title.toLowerCase().includes(lowerQuery);
    const matchedIn: SearchMatchSource = titleMatched ? "title" : "description";
    const snippet = snippetAround(node.description, query, 120);
    byId.set(node.id, mapNodeToHit(node, matchedIn, snippet));
  }

  for (const comment of comments) {
    if (byId.has(comment.node.id)) continue;
    const snippet = snippetAround(comment.body, query, 120);
    byId.set(comment.node.id, mapNodeToHit(comment.node, "comment", snippet));
  }

  return rankSearchHits([...byId.values()], query);
}

function rankProjects(projects: readonly ProjectSearchRow[], query: string): ProjectHit[] {
  const hits = projects.map(mapProjectToHit);
  if (!query) return hits;

  return [...hits].sort((a, b) => {
    const diff = scoreMatch(b.name, query) - scoreMatch(a.name, query);
    if (diff !== 0) return diff;
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  });
}

async function fetchRecentWorkspace(
  projectId: string,
  userId: string
): Promise<WorkspaceSearchResult> {
  const [recentNodes, accessibleProjects] = await Promise.all([
    prisma.node.findMany({
      where: { projectId, isArchived: false },
      select: NODE_SEARCH_SELECT,
      orderBy: { updatedAt: "desc" },
      take: RECENT_ITEMS_LIMIT,
    }),
    prisma.project.findMany({
      where: accessibleBy(userId),
      select: PROJECT_SEARCH_SELECT,
      orderBy: { updatedAt: "desc" },
      take: RECENT_PROJECTS_LIMIT,
    }),
  ]);

  const items = recentNodes.map((node) =>
    mapNodeToHit(node, "recent", snippetAround(node.description, "", 110))
  );
  return { items, projects: accessibleProjects.map(mapProjectToHit) };
}

/** Searches items, descriptions, comments in the current project and accessible workspace projects. */
export async function searchWorkspace(
  projectId: string,
  rawQuery: string
): Promise<WorkspaceSearchResult> {
  const userId = await getProjectViewerId(projectId);
  if (!userId) return { items: [], projects: [] };

  const query = rawQuery.trim().slice(0, MAX_QUERY_LEN);
  if (!query) {
    return fetchRecentWorkspace(projectId, userId);
  }

  const [matchingNodes, matchingComments, matchingProjects] = await Promise.all([
    prisma.node.findMany({
      where: {
        projectId,
        isArchived: false,
        OR: [
          { title: { contains: query, mode: "insensitive" } },
          { description: { contains: query, mode: "insensitive" } },
        ],
      },
      select: NODE_SEARCH_SELECT,
      orderBy: { updatedAt: "desc" },
      take: SEARCH_LIMIT,
    }),
    prisma.comment.findMany({
      where: {
        body: { contains: query, mode: "insensitive" },
        node: { projectId, isArchived: false },
      },
      select: {
        body: true,
        node: { select: NODE_SEARCH_SELECT },
      },
      orderBy: { createdAt: "desc" },
      take: SEARCH_LIMIT,
    }),
    prisma.project.findMany({
      where: {
        AND: [
          accessibleBy(userId),
          { name: { contains: query, mode: "insensitive" } },
        ],
      },
      select: PROJECT_SEARCH_SELECT,
      orderBy: { updatedAt: "desc" },
      take: SEARCH_LIMIT,
    }),
  ]);

  return {
    items: mergeNodeAndCommentHits(matchingNodes, matchingComments, query),
    projects: rankProjects(matchingProjects, query),
  };
}
