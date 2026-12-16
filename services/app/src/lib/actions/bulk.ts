"use server";

import prisma from "@/lib/db";
import { revalidatePath } from "next/cache";
import { publishChange } from "@/lib/realtime/hub";
import { assignPositions } from "@/lib/order";
import { completedAtFor } from "@/lib/status";
import { isNodeStatus } from "@/lib/constants";
import { statusMeta } from "@/lib/statusMeta";
import { emitWebhook } from "@/lib/webhooks/deliver";
import { addWatchers, createNotifications, displayName, pushNotifications, watcherIds } from "./notify";
import {
  UserError,
  collectDescendantIds,
  logHistoryEvent,
  propagateStatusUpwards,
  requireProjectAccess,
  toResult,
  type ActionResult,
  type Db,
} from "./helpers";

const MAX_BULK = 200;
const MAX_REORDER = 500;

function revalidateViews(projectId: string) {
  for (const page of ["backlog", "board", "timeline", "planning"]) revalidatePath(`/project/${projectId}/${page}`);
}

/**
 * Persist a manual order. `orderedIds` is the list exactly as the user now sees it; the items keep sharing
 * the slots they already occupied overall, so unrelated items elsewhere don't move.
 */
export async function reorderNodes(projectId: string, orderedIds: string[]): Promise<ActionResult> {
  const userId = await requireProjectAccess(projectId);
  const result = await toResult(async () => {
    const ids = [...new Set(orderedIds)];
    if (ids.length === 0 || ids.length > MAX_REORDER) throw new UserError("Nothing to reorder");
    await prisma.$transaction(async (tx) => {
      const nodes = await tx.node.findMany({ where: { id: { in: ids }, projectId }, select: { id: true, position: true } });
      if (nodes.length !== ids.length) throw new UserError("Some of these items no longer exist");
      const base = Math.min(...nodes.map((n) => n.position));
      for (const [id, position] of assignPositions(ids, base)) {
        await tx.node.update({ where: { id }, data: { position } });
      }
    });
  });
  if (!result.error) {
    revalidateViews(projectId);
    publishChange(projectId, "nodes", userId);
  }
  return result;
}

export type BulkPatch = { status?: string; assigneeId?: string | null; sprintId?: string | null; isArchived?: boolean };
export type BulkPrevious = { id: string; status: string; assigneeId: string | null; sprintId: string | null; isArchived: boolean };
export type BulkResult = ActionResult & { count?: number; previous?: BulkPrevious[] };

type BulkTouched = { id: string; title: string; status: string; fields: string[]; from?: string };

type BulkNode = {
  id: string;
  title: string;
  status: string;
  assigneeId: string | null;
  sprintId: string | null;
  isArchived: boolean;
  assignee: { name: string | null; email: string | null } | null;
};

type BulkApplyContext = {
  projectId: string;
  userId: string;
  sprintName: string;
  assigneeName: string | null;
};

async function validateBulkTargets(tx: Db, projectId: string, ids: string[], patch: BulkPatch) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) throw new UserError("Select at least one item");
  if (unique.length > MAX_BULK) throw new UserError(`You can change up to ${MAX_BULK} items at once`);
  if (patch.status !== undefined && !isNodeStatus(patch.status)) throw new UserError(`Invalid status: ${patch.status}`);

  if (patch.assigneeId) {
    const member = await tx.project.findFirst({
      where: { id: projectId, OR: [{ userId: patch.assigneeId }, { members: { some: { userId: patch.assigneeId } } }] },
      select: { id: true },
    });
    if (!member) throw new UserError("That person isn't a member of this project");
  }

  let sprintName = "Backlog";
  if (patch.sprintId) {
    const sprint = await tx.sprint.findFirst({ where: { id: patch.sprintId, projectId }, select: { name: true } });
    if (!sprint) throw new UserError("Sprint not found");
    sprintName = sprint.name;
  }

  const nodes = await tx.node.findMany({
    where: { id: { in: unique }, projectId },
    include: { assignee: { select: { name: true, email: true } } },
  });
  if (nodes.length !== unique.length) throw new UserError("Some of these items no longer exist");

  const assigneeName = await resolveAssigneeName(tx, patch.assigneeId);
  return { nodes, sprintName, assigneeName };
}

async function resolveAssigneeName(tx: Db, assigneeId: string | null | undefined): Promise<string | null> {
  if (!assigneeId) return null;
  const person = await tx.user.findUnique({ where: { id: assigneeId }, select: { name: true, email: true } });
  return person?.name || person?.email || "Someone";
}

function changedOrUndefined<T>(next: T | undefined, current: T): T | undefined {
  return next !== undefined && next !== current ? next : undefined;
}

function changedNullableId(next: string | null | undefined, current: string | null): string | null | undefined {
  if (next === undefined) return undefined;
  const normalized = next || null;
  return normalized !== current ? normalized : undefined;
}

function buildBulkPatch(node: BulkNode, patch: BulkPatch): {
  status?: string;
  assigneeId?: string | null;
  sprintId?: string | null;
  isArchived?: boolean;
  touched: BulkTouched | null;
} {
  const status = changedOrUndefined(patch.status, node.status);
  const assigneeId = changedNullableId(patch.assigneeId, node.assigneeId);
  const sprintId = changedNullableId(patch.sprintId, node.sprintId);
  const isArchived = changedOrUndefined(patch.isArchived, node.isArchived);

  const fields: string[] = [];
  if (status !== undefined) fields.push("status");
  if (assigneeId !== undefined) fields.push("assignee");
  if (sprintId !== undefined) fields.push("sprint");
  if (isArchived !== undefined) fields.push("archived");

  if (fields.length === 0) return { status, assigneeId, sprintId, isArchived, touched: null };

  const touched: BulkTouched = {
    id: node.id,
    title: node.title,
    status: status ?? node.status,
    fields,
  };
  if (status !== undefined) touched.from = node.status;

  return { status, assigneeId, sprintId, isArchived, touched };
}

async function applyBulkStatus(tx: Db, ctx: BulkApplyContext, node: BulkNode, nextStatus: string): Promise<string[]> {
  await tx.node.update({ where: { id: node.id }, data: { status: nextStatus, completedAt: completedAtFor(node.status, nextStatus) } });
  await propagateStatusUpwards(ctx.projectId, node.id, ctx.userId, tx);
  await logHistoryEvent(
    { projectId: ctx.projectId, nodeId: node.id, action: "STATUS_CHANGE", entityType: "NODE", entityName: node.title, oldValue: node.status, newValue: nextStatus, userId: ctx.userId },
    tx,
  );
  const watchers = await watcherIds(tx, node.id);
  if (!watchers.some((w) => w !== ctx.userId)) return [];
  const actor = await displayName(tx, ctx.userId);
  return createNotifications(tx, {
    projectId: ctx.projectId,
    nodeId: node.id,
    actorId: ctx.userId,
    type: "STATUS",
    recipients: watchers,
    title: `${actor} moved “${node.title}” to ${statusMeta(nextStatus).label}`,
  });
}

async function applyBulkAssignee(tx: Db, ctx: BulkApplyContext, node: BulkNode, nextAssigneeId: string | null): Promise<string[]> {
  await tx.node.update({ where: { id: node.id }, data: { assigneeId: nextAssigneeId } });
  await logHistoryEvent(
    {
      projectId: ctx.projectId,
      nodeId: node.id,
      action: "ASSIGN",
      entityType: "NODE",
      entityName: node.title,
      oldValue: node.assignee ? (node.assignee.name || node.assignee.email || "Someone") : "Unassigned",
      newValue: ctx.assigneeName ?? "Unassigned",
      userId: ctx.userId,
    },
    tx,
  );
  if (!nextAssigneeId) return [];
  await addWatchers(tx, node.id, [nextAssigneeId]);
  const actor = await displayName(tx, ctx.userId);
  return createNotifications(tx, {
    projectId: ctx.projectId,
    nodeId: node.id,
    actorId: ctx.userId,
    type: "ASSIGNED",
    recipients: [nextAssigneeId],
    title: `${actor} assigned you to “${node.title}”`,
  });
}

async function applyBulkSprint(tx: Db, ctx: BulkApplyContext, node: BulkNode, nextSprintId: string | null) {
  // Open children follow their parent, like moving a single item does.
  const descendants = await collectDescendantIds(tx, ctx.projectId, node.id, (c) => c.status !== "DONE" && !c.isArchived);
  await tx.node.updateMany({ where: { id: { in: [node.id, ...descendants] }, projectId: ctx.projectId }, data: { sprintId: nextSprintId } });
  await logHistoryEvent(
    { projectId: ctx.projectId, nodeId: node.id, action: "MOVE", entityType: "NODE", entityName: node.title, newValue: ctx.sprintName, userId: ctx.userId },
    tx,
  );
}

async function applyBulkArchive(tx: Db, ctx: BulkApplyContext, node: BulkNode, nextArchived: boolean) {
  await tx.node.update({ where: { id: node.id }, data: { isArchived: nextArchived } });
  await logHistoryEvent(
    { projectId: ctx.projectId, nodeId: node.id, action: nextArchived ? "ARCHIVE" : "RESTORE", entityType: "NODE", entityName: node.title, userId: ctx.userId },
    tx,
  );
  await propagateStatusUpwards(ctx.projectId, node.id, ctx.userId, tx);
}

async function applyBulkNodeUpdates(
  tx: Db,
  ctx: BulkApplyContext,
  nodes: BulkNode[],
  patch: BulkPatch,
): Promise<{ pushIds: string[]; touched: BulkTouched[] }> {
  const pushIds: string[] = [];
  const touched: BulkTouched[] = [];

  for (const node of nodes) {
    const diff = buildBulkPatch(node, patch);
    if (diff.touched) touched.push(diff.touched);
    if (diff.status !== undefined) pushIds.push(...await applyBulkStatus(tx, ctx, node, diff.status));
    if (diff.assigneeId !== undefined) pushIds.push(...await applyBulkAssignee(tx, ctx, node, diff.assigneeId));
    if (diff.sprintId !== undefined) await applyBulkSprint(tx, ctx, node, diff.sprintId);
    if (diff.isArchived !== undefined) await applyBulkArchive(tx, ctx, node, diff.isArchived);
  }
  return { pushIds, touched };
}

function recordBulkEffects(projectId: string, userId: string, pushIds: string[], touched: BulkTouched[]) {
  revalidateViews(projectId);
  publishChange(projectId, "nodes", userId);
  pushNotifications(pushIds);
  for (const t of touched.slice(0, 100)) {
    emitWebhook(projectId, "item.updated", { actorId: userId, item: { id: t.id, title: t.title, status: t.status }, changed: t.fields });
    if (t.from) {
      emitWebhook(projectId, "item.status_changed", { actorId: userId, item: { id: t.id, title: t.title, status: t.status }, from: t.from, to: t.status });
    }
  }
}

/** Change several items at once. Returns what they were before, so the caller can offer "Undo". */
export async function bulkUpdateNodes(projectId: string, ids: string[], patch: BulkPatch): Promise<BulkResult> {
  const userId = await requireProjectAccess(projectId);
  let previous: BulkPrevious[] = [];
  let pushIds: string[] = [];
  let touched: BulkTouched[] = [];

  const result = await toResult(() => prisma.$transaction(async (tx) => {
    const { nodes, sprintName, assigneeName } = await validateBulkTargets(tx, projectId, ids, patch);
    previous = nodes.map((n) => ({ id: n.id, status: n.status, assigneeId: n.assigneeId, sprintId: n.sprintId, isArchived: n.isArchived }));
    const applied = await applyBulkNodeUpdates(tx, { projectId, userId, sprintName, assigneeName }, nodes, patch);
    pushIds = applied.pushIds;
    touched = applied.touched;
  }, { timeout: 20_000 }));

  if (!result.error) {
    recordBulkEffects(projectId, userId, pushIds, touched);
  }
  return { ...result, count: ids.length, previous };
}

/** Put items back exactly as `bulkUpdateNodes` reported them (the "Undo" of a bulk edit). */
export async function restoreNodes(projectId: string, previous: BulkPrevious[]): Promise<ActionResult> {
  const userId = await requireProjectAccess(projectId);
  const result = await toResult(() => prisma.$transaction(async (tx) => {
    if (previous.length > MAX_BULK) throw new UserError("Too many items");
    for (const p of previous) {
      const node = await tx.node.findFirst({ where: { id: p.id, projectId }, select: { status: true, title: true } });
      if (!node) continue; // deleted in the meantime
      if (!isNodeStatus(p.status)) continue;
      await tx.node.update({
        where: { id: p.id },
        data: { status: p.status, assigneeId: p.assigneeId, sprintId: p.sprintId, isArchived: p.isArchived, completedAt: completedAtFor(node.status, p.status) },
      });
      await propagateStatusUpwards(projectId, p.id, userId, tx);
    }
  }, { timeout: 20_000 }));
  if (!result.error) {
    revalidateViews(projectId);
    publishChange(projectId, "nodes", userId);
  }
  return result;
}
