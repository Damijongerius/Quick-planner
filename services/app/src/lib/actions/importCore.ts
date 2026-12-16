// NOTE: deliberately NOT a "use server" file: these are internal helpers shared by the import actions and
// project creation. Marking it "use server" would expose each export as a publicly callable server action.

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { UserError, logHistoryEvent, type Db } from "./helpers";
import { blueprintProblem } from "@/lib/importer/templates";
import { guessStatus } from "@/lib/importer/normalize";
import { IMPORT_LIMITS, type Blueprint, type BlueprintField, type ImportItem, type ImportPlan, type ItemStatus } from "@/lib/importer/types";
import { POSITION_STEP } from "@/lib/order";

const STATUSES: ItemStatus[] = ["TODO", "IN_PROGRESS", "REVIEW", "DONE"];
const PALETTE = ["#2563eb", "#7c3aed", "#059669", "#d97706", "#db2777", "#0891b2", "#dc2626", "#65a30d"];
const SOURCE_LABEL: Record<string, string> = { "quick-planner": "a Quick Planner export", trello: "Trello", jira: "Jira", linear: "Linear", asana: "Asana", csv: "a CSV file" };

export interface ImportSummary {
  created: number;
  typesCreated: string[];
  sprintsCreated: number;
  milestonesCreated: number;
  links: number;
  dependencies: number;
  warnings: string[];
}

interface ImportContext {
  projectId: string;
  userId: string;
}

type NodeTypeWithFields = Awaited<ReturnType<Db["nodeType"]["findMany"]>>[number] & {
  fields: Awaited<ReturnType<Db["fieldDefinition"]["findMany"]>>;
};

const key = (s: string) => s.trim().toLowerCase();
const toDate = (day: string | undefined) => (day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00.000Z`) : null);
const statusOf = (item: ImportItem): ItemStatus => (item.status && STATUSES.includes(item.status) ? item.status : guessStatus(item.rawStatus) ?? "TODO");

async function ensureBlueprintFields(tx: Db, nodeTypeId: string, existingNames: Set<string>, fields: BlueprintField[] | undefined) {
  for (const f of fields ?? []) {
    if (existingNames.has(key(f.name))) continue;
    await tx.fieldDefinition.create({
      data: { nodeTypeId, name: f.name.trim(), type: f.type, required: false, options: f.type === "SELECT" ? (f.options ?? []) : undefined },
    });
  }
}

async function ensureBlueprintRelations(tx: Db, byName: Map<string, { id: string }>, relations: Blueprint["relations"]) {
  for (const r of relations) {
    const parent = byName.get(key(r.parent));
    const child = byName.get(key(r.child));
    if (!parent || !child) continue;
    await tx.allowedRelation.upsert({
      where: { parentNodeTypeId_childNodeTypeId: { parentNodeTypeId: parent.id, childNodeTypeId: child.id } },
      update: {},
      create: { parentNodeTypeId: parent.id, childNodeTypeId: child.id },
    });
  }
}

/** Create the item types, fields and parent/child rules a blueprint describes, skipping what already exists. */
export async function applyBlueprint(tx: Db, ctx: ImportContext, blueprint: Blueprint): Promise<string[]> {
  const problem = blueprintProblem(blueprint);
  if (problem) throw new UserError(problem);
  const existing = await tx.nodeType.findMany({ where: { projectId: ctx.projectId }, include: { fields: true } });
  const byName = new Map(existing.map((t) => [key(t.name), t]));
  const created: string[] = [];

  for (const t of blueprint.nodeTypes) {
    let type = byName.get(key(t.name));
    if (!type) {
      type = await tx.nodeType.create({
        data: {
          name: t.name.trim(),
          color: t.color ?? PALETTE[byName.size % PALETTE.length],
          icon: t.icon ?? "Target",
          isSprintEligible: t.isSprintEligible ?? true,
          boardConfig: (t.boardConfig as Prisma.InputJsonValue | null) ?? undefined,
          userId: ctx.userId,
          projectId: ctx.projectId,
        },
        include: { fields: true },
      });
      byName.set(key(t.name), type);
      created.push(type.name);
    }
    const existingNames = new Set(type.fields.map((f) => key(f.name)));
    await ensureBlueprintFields(tx, type.id, existingNames, t.fields);
  }

  await ensureBlueprintRelations(tx, byName, blueprint.relations);
  return created;
}

function checkPlan(plan: ImportPlan) {
  if (!plan || !Array.isArray(plan.items)) throw new UserError("Nothing to import");
  if (plan.items.length === 0) throw new UserError("The file doesn't contain any items");
  if (plan.items.length > IMPORT_LIMITS.items) throw new UserError(`You can import up to ${IMPORT_LIMITS.items} items at once. Split the file and import it in parts.`);
  if ((plan.sprints?.length ?? 0) > IMPORT_LIMITS.sprints) throw new UserError(`You can import up to ${IMPORT_LIMITS.sprints} sprints at once`);
  if ((plan.milestones?.length ?? 0) > IMPORT_LIMITS.milestones) throw new UserError(`You can import up to ${IMPORT_LIMITS.milestones} milestones at once`);
  const refs = new Set<string>();
  for (const item of plan.items) {
    if (!item || typeof item.ref !== "string" || typeof item.title !== "string" || !item.title.trim()) throw new UserError("Every item needs a title");
    if (refs.has(item.ref)) throw new UserError(`Two items share the id “${item.ref.slice(0, 40)}”`);
    refs.add(item.ref);
  }
}

/** The value as the field definition wants it, or undefined when it can't be used. */
function coerce(def: { type: string; options: unknown }, raw: string | number | boolean): string | number | boolean | undefined {
  switch (def.type) {
    case "NUMBER": {
      const n = typeof raw === "number" ? raw : Number(String(raw).replace(",", "."));
      return Number.isFinite(n) ? n : undefined;
    }
    case "CHECKBOX":
      return typeof raw === "boolean" ? raw : /^(true|yes|y|1|x)$/i.test(String(raw));
    case "DATE": {
      const d = new Date(String(raw));
      return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
    }
    case "SELECT": {
      const options = Array.isArray(def.options) ? (def.options as string[]) : [];
      return options.find((o) => key(o) === key(String(raw)));
    }
    default:
      return String(raw).slice(0, IMPORT_LIMITS.fieldValue);
  }
}

function inferFieldType(values: (string | number | boolean)[]): BlueprintField["type"] {
  if (values.every((v) => typeof v === "number")) return "NUMBER";
  if (values.every((v) => typeof v === "boolean")) return "CHECKBOX";
  return "TEXT";
}

async function ensureImportTypes(tx: Db, ctx: ImportContext, plan: ImportPlan) {
  const existing = await tx.nodeType.findMany({ where: { projectId: ctx.projectId }, include: { fields: true } });
  const types = new Map<string, NodeTypeWithFields>(existing.map((t) => [key(t.name), t]));
  const defaultName = plan.defaultType?.trim() || existing[0]?.name || "Task";
  const typeNameOf = (item: ImportItem) => (item.type?.trim() || defaultName).slice(0, 120);
  const created: string[] = [];

  for (const item of plan.items) {
    const name = typeNameOf(item);
    if (types.has(key(name))) continue;
    const row = await tx.nodeType.create({
      data: { name, color: PALETTE[types.size % PALETTE.length], icon: "Target", userId: ctx.userId, projectId: ctx.projectId },
      include: { fields: true },
    });
    types.set(key(name), row);
    created.push(row.name);
  }

  return { types, created, typeNameOf };
}

function hasParentCycle(ref: string, parentOf: Map<string, string>): boolean {
  const seen = new Set([ref]);
  for (let at = parentOf.get(ref); at; at = parentOf.get(at)) {
    if (seen.has(at)) return true;
    seen.add(at);
  }
  return false;
}

function buildImportHierarchy(items: ImportItem[]) {
  const byRef = new Map(items.map((i) => [i.ref, i]));
  const parentOf = new Map<string, string>();
  for (const item of items) {
    if (item.parentRef && item.parentRef !== item.ref && byRef.has(item.parentRef)) {
      parentOf.set(item.ref, item.parentRef);
    }
  }
  let cut = 0;
  for (const item of items) {
    if (hasParentCycle(item.ref, parentOf)) {
      parentOf.delete(item.ref);
      cut++;
    }
  }
  const warning = cut > 0 ? `${cut} parent link${cut === 1 ? "" : "s"} would have formed a loop and ${cut === 1 ? "was" : "were"} skipped.` : null;
  return { byRef, parentOf, warning };
}

async function ensureAllowedRelations(
  tx: Db,
  parentOf: Map<string, string>,
  byRef: Map<string, ImportItem>,
  types: Map<string, NodeTypeWithFields>,
  typeNameOf: (item: ImportItem) => string,
) {
  const pairs = new Set<string>();
  for (const [childRef, parentRef] of parentOf) {
    const parentItem = byRef.get(parentRef);
    const childItem = byRef.get(childRef);
    if (!parentItem || !childItem) continue;
    pairs.add(`${key(typeNameOf(parentItem))}|${key(typeNameOf(childItem))}`);
  }
  for (const pair of pairs) {
    const [p, c] = pair.split("|");
    const parentType = types.get(p);
    const childType = types.get(c);
    if (!parentType || !childType) continue;
    await tx.allowedRelation.upsert({
      where: { parentNodeTypeId_childNodeTypeId: { parentNodeTypeId: parentType.id, childNodeTypeId: childType.id } },
      update: {},
      create: { parentNodeTypeId: parentType.id, childNodeTypeId: childType.id },
    });
  }
}

async function populateFieldForItems(
  tx: Db,
  type: NodeTypeWithFields,
  name: string,
  itemsOfType: ImportItem[],
  contentOf: Map<string, Record<string, unknown>>,
): Promise<number> {
  let def = type.fields.find((f) => key(f.name) === key(name));
  if (!def) {
    if (type.fields.length >= IMPORT_LIMITS.fieldsPerType) return 1;
    const values = itemsOfType.map((i) => i.fields?.[name]).filter((v): v is string | number | boolean => v !== undefined);
    def = await tx.fieldDefinition.create({
      data: { nodeTypeId: type.id, name: name.slice(0, 120), type: inferFieldType(values), required: false },
    });
    type.fields.push(def);
  }
  let dropped = 0;
  for (const item of itemsOfType) {
    const raw = item.fields?.[name];
    if (raw === undefined) continue;
    const value = coerce(def, raw);
    if (value === undefined) {
      dropped++;
      continue;
    }
    contentOf.set(item.ref, { ...(contentOf.get(item.ref) ?? {}), [def.name]: value });
  }
  return dropped;
}

async function buildCustomFieldContent(
  tx: Db,
  types: Map<string, NodeTypeWithFields>,
  items: ImportItem[],
  typeNameOf: (item: ImportItem) => string,
) {
  const contentOf = new Map<string, Record<string, unknown>>();
  let droppedValues = 0;
  for (const [typeKey, type] of types) {
    const itemsOfType = items.filter((i) => key(typeNameOf(i)) === typeKey && i.fields && Object.keys(i.fields).length > 0);
    if (itemsOfType.length === 0) continue;
    const names = [...new Set(itemsOfType.flatMap((i) => Object.keys(i.fields ?? {})))];
    for (const name of names) {
      droppedValues += await populateFieldForItems(tx, type, name, itemsOfType, contentOf);
    }
  }
  const warning = droppedValues > 0
    ? `${droppedValues} field value${droppedValues === 1 ? "" : "s"} didn't fit the field and ${droppedValues === 1 ? "was" : "were"} left out.`
    : null;
  return { contentOf, warning };
}

function collectSprintNames(plan: ImportPlan): Map<string, string> {
  const names = new Map<string, string>();
  for (const s of plan.sprints ?? []) {
    if (s?.name?.trim()) names.set(key(s.name), s.name.trim().slice(0, 120));
  }
  for (const item of plan.items) {
    if (item.sprint?.trim()) names.set(key(item.sprint), item.sprint.trim().slice(0, 120));
  }
  return names;
}

function resolveSprintStatus(specStatus: string | undefined, items: ImportItem[], sprintKey: string): string {
  if (specStatus && ["PLANNED", "ACTIVE", "COMPLETED"].includes(specStatus)) return specStatus;
  const inSprint = items.filter((i) => i.sprint && key(i.sprint) === sprintKey && !i.archived);
  return inSprint.length > 0 && inSprint.every((i) => statusOf(i) === "DONE") ? "COMPLETED" : "PLANNED";
}

async function ensureImportSprints(tx: Db, ctx: ImportContext, plan: ImportPlan) {
  const sprintRows = new Map((await tx.sprint.findMany({ where: { projectId: ctx.projectId } })).map((s) => [key(s.name), s]));
  const sprintNames = collectSprintNames(plan);
  let sprintsCreated = 0;

  for (const [k, name] of sprintNames) {
    if (sprintRows.has(k)) continue;
    const spec = (plan.sprints ?? []).find((s) => key(s.name) === k);
    const status = resolveSprintStatus(spec?.status, plan.items, k);
    const start = toDate(spec?.startDate);
    const end = toDate(spec?.endDate);
    const row = await tx.sprint.create({
      data: {
        name,
        status,
        startDate: start,
        endDate: start && end && end < start ? null : end,
        capacity: typeof spec?.capacity === "number" && spec.capacity >= 0 ? spec.capacity : null,
        userId: ctx.userId,
        projectId: ctx.projectId,
      },
    });
    sprintRows.set(k, row);
    sprintsCreated++;
  }

  return { sprintRows, sprintsCreated };
}

async function resolveImportAssignees(tx: Db, projectId: string): Promise<(label: string) => string | null> {
  const project = await tx.project.findUnique({
    where: { id: projectId },
    select: {
      user: { select: { id: true, email: true, name: true } },
      members: { select: { user: { select: { id: true, email: true, name: true } } } },
    },
  });
  const people = [project?.user, ...(project?.members.map((m) => m.user) ?? [])].filter(
    (u): u is { id: string; email: string | null; name: string | null } => !!u,
  );
  return (label: string) => {
    const target = key(label);
    return people.find((u) => (u.email && key(u.email) === target) || (u.name && key(u.name) === target))?.id ?? null;
  };
}

function buildNodeInput(
  item: ImportItem,
  ctx: ImportContext,
  opts: {
    id: string;
    nodeTypeId: string;
    position: number;
    now: Date;
    sprintId: string | null;
    assigneeId: string | null;
    content: Record<string, unknown> | undefined;
  },
): Prisma.NodeCreateManyInput {
  const status = statusOf(item);
  const start = toDate(item.startDate);
  const end = toDate(item.endDate);
  return {
    id: opts.id,
    nodeTypeId: opts.nodeTypeId,
    userId: ctx.userId,
    projectId: ctx.projectId,
    title: item.title.trim().slice(0, IMPORT_LIMITS.title),
    description: item.description?.slice(0, IMPORT_LIMITS.description) || null,
    content: opts.content ? (opts.content as Prisma.InputJsonValue) : undefined,
    status,
    isArchived: !!item.archived,
    sprintId: opts.sprintId,
    assigneeId: opts.assigneeId,
    position: opts.position,
    startDate: start && end && end < start ? null : start,
    endDate: end,
    completedAt: status === "DONE" ? toDate(item.completedAt) ?? opts.now : null,
  };
}

async function createImportedNodes(
  tx: Db,
  ctx: ImportContext,
  params: {
    items: ImportItem[];
    types: Map<string, NodeTypeWithFields>;
    typeNameOf: (item: ImportItem) => string;
    sprintRows: Map<string, { id: string }>;
    contentOf: Map<string, Record<string, unknown>>;
    findPerson: (label: string) => string | null;
  },
) {
  const last = await tx.node.aggregate({ where: { projectId: ctx.projectId }, _max: { position: true } });
  const basePosition = (last._max.position ?? 0) + POSITION_STEP;
  const now = new Date();
  const idOf = new Map(params.items.map((i) => [i.ref, randomUUID()]));
  const unmatched = new Set<string>();

  const rows: Prisma.NodeCreateManyInput[] = params.items.map((item, index) => {
    const id = idOf.get(item.ref) ?? randomUUID();
    const nodeType = params.types.get(key(params.typeNameOf(item)));
    if (!nodeType) throw new UserError(`Missing item type “${params.typeNameOf(item)}”`);
    const assigneeId = item.assignee ? params.findPerson(item.assignee) : null;
    if (item.assignee && !assigneeId) unmatched.add(item.assignee);
    const sprintId = item.sprint?.trim() ? params.sprintRows.get(key(item.sprint))?.id ?? null : null;
    return buildNodeInput(item, ctx, {
      id,
      nodeTypeId: nodeType.id,
      position: basePosition + index * POSITION_STEP,
      now,
      sprintId,
      assigneeId,
      content: params.contentOf.get(item.ref),
    });
  });

  await tx.node.createMany({ data: rows });
  const sample = [...unmatched].slice(0, 5).join(", ");
  const warning = unmatched.size > 0
    ? `${unmatched.size} assignee${unmatched.size === 1 ? "" : "s"} (${sample}${unmatched.size > 5 ? ", …" : ""}) aren't members of this project, so those items were left unassigned. Invite them, or assign by hand.`
    : null;
  return { idOf, count: rows.length, warning };
}

function reachesDependency(blockers: Map<string, Set<string>>, from: string, to: string): boolean {
  const stack = [from];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const at = stack.pop();
    if (at === undefined) continue;
    if (at === to) return true;
    if (seen.has(at)) continue;
    seen.add(at);
    for (const next of blockers.get(at) ?? []) stack.push(next);
  }
  return false;
}

async function insertImportedParentLinks(tx: Db, parentOf: Map<string, string>, idOf: Map<string, string>): Promise<number> {
  const linkRows: { parentNodeId: string; childNodeId: string }[] = [];
  for (const [child, parent] of parentOf) {
    const parentNodeId = idOf.get(parent);
    const childNodeId = idOf.get(child);
    if (parentNodeId && childNodeId) linkRows.push({ parentNodeId, childNodeId });
  }
  if (linkRows.length > 0) await tx.nodeLink.createMany({ data: linkRows, skipDuplicates: true });
  return linkRows.length;
}

function collectDependencyRows(
  items: ImportItem[],
  byRef: Map<string, ImportItem>,
  idOf: Map<string, string>,
) {
  const blockers = new Map<string, Set<string>>();
  const depRows: { blockedNodeId: string; blockingNodeId: string }[] = [];
  let skippedDeps = 0;

  for (const item of items) {
    const blockedNodeId = idOf.get(item.ref);
    if (!blockedNodeId || !item.blockedBy?.length) continue;
    for (const ref of item.blockedBy) {
      const blockingNodeId = idOf.get(ref);
      if (!byRef.has(ref) || ref === item.ref || !blockingNodeId) continue;
      if (reachesDependency(blockers, ref, item.ref)) {
        skippedDeps++;
        continue;
      }
      blockers.set(item.ref, (blockers.get(item.ref) ?? new Set()).add(ref));
      depRows.push({ blockedNodeId, blockingNodeId });
    }
  }
  return { depRows, skippedDeps };
}

async function linkImportedRelations(
  tx: Db,
  items: ImportItem[],
  byRef: Map<string, ImportItem>,
  parentOf: Map<string, string>,
  idOf: Map<string, string>,
) {
  const links = await insertImportedParentLinks(tx, parentOf, idOf);
  const { depRows, skippedDeps } = collectDependencyRows(items, byRef, idOf);
  if (depRows.length > 0) await tx.nodeDependency.createMany({ data: depRows, skipDuplicates: true });
  const warning = skippedDeps > 0
    ? `${skippedDeps} dependenc${skippedDeps === 1 ? "y" : "ies"} would have formed a loop and ${skippedDeps === 1 ? "was" : "were"} skipped.`
    : null;
  return { links, dependencies: depRows.length, warning };
}

async function createImportedMilestones(tx: Db, projectId: string, milestones: ImportPlan["milestones"]): Promise<number> {
  const valid: Prisma.MilestoneCreateManyInput[] = [];
  for (const m of milestones ?? []) {
    const trimmedName = m?.name?.trim();
    const parsedDate = toDate(m?.date);
    if (!trimmedName || !parsedDate) continue;
    const color = m.color && /^#[0-9a-fA-F]{6}$/.test(m.color) ? m.color : "#f59e0b";
    valid.push({ projectId, name: trimmedName.slice(0, 120), date: parsedDate, color, description: m.description?.slice(0, 500) || null });
  }
  if (valid.length > 0) await tx.milestone.createMany({ data: valid });
  return valid.length;
}

/** Everything an import does, inside the caller's transaction. */
export async function runImport(tx: Db, ctx: ImportContext, plan: ImportPlan): Promise<ImportSummary> {
  checkPlan(plan);
  const warnings: string[] = [];
  const typesCreated: string[] = plan.blueprint ? await applyBlueprint(tx, ctx, plan.blueprint) : [];

  const { types, created: extraTypes, typeNameOf } = await ensureImportTypes(tx, ctx, plan);
  typesCreated.push(...extraTypes);

  const { byRef, parentOf, warning: hierarchyWarning } = buildImportHierarchy(plan.items);
  if (hierarchyWarning) warnings.push(hierarchyWarning);
  await ensureAllowedRelations(tx, parentOf, byRef, types, typeNameOf);

  const { contentOf, warning: fieldWarning } = await buildCustomFieldContent(tx, types, plan.items, typeNameOf);
  if (fieldWarning) warnings.push(fieldWarning);

  const { sprintRows, sprintsCreated } = await ensureImportSprints(tx, ctx, plan);
  const findPerson = await resolveImportAssignees(tx, ctx.projectId);

  const { idOf, count, warning: assigneeWarning } = await createImportedNodes(tx, ctx, {
    items: plan.items,
    types,
    typeNameOf,
    sprintRows,
    contentOf,
    findPerson,
  });
  if (assigneeWarning) warnings.push(assigneeWarning);

  const { links, dependencies, warning: depWarning } = await linkImportedRelations(tx, plan.items, byRef, parentOf, idOf);
  if (depWarning) warnings.push(depWarning);

  const milestonesCreated = await createImportedMilestones(tx, ctx.projectId, plan.milestones);
  const entityName = `${count} item${count === 1 ? "" : "s"} from ${SOURCE_LABEL[plan.source] ?? "a file"}`;
  await logHistoryEvent({ projectId: ctx.projectId, action: "IMPORT", entityType: "PROJECT", entityName, userId: ctx.userId }, tx);

  return { created: count, typesCreated, sprintsCreated, milestonesCreated, links, dependencies, warnings };
}
