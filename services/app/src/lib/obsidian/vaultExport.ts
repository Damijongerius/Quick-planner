import { strToU8, zipSync } from "fflate";
import type { OwnExport } from "@/lib/importer/formats";
import type { ImportItem } from "@/lib/importer/types";
import {
  appendAttachmentsSection,
  extractAttachmentIds,
  rewritePlannerLinksToObsidian,
  safeAttachmentFilename,
} from "./attachments";
import { safeNoteFilename, serializeFrontmatter, serializeObsidianNote, slugify } from "./frontmatter";

export interface ExportAttachmentInput {
  id: string;
  nodeId: string | null;
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
}

interface PackedAttachments {
  filenameById: Map<string, string>;
  attachmentsByNodeId: Map<string, Array<{ id: string; filename: string }>>;
}

function buildItemUrl(baseUrl: string, projectId: string | undefined, itemRef: string): string | undefined {
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  if (!cleanBase) return undefined;
  if (projectId) return `${cleanBase}/project/${encodeURIComponent(projectId)}/backlog?nodeId=${encodeURIComponent(itemRef)}`;
  return `${cleanBase}/?nodeId=${encodeURIComponent(itemRef)}`;
}

function formatIndexBullet(item: ImportItem, noteName: string): string {
  const status = item.status ?? item.rawStatus ?? "TODO";
  const type = item.type ? ` · ${item.type}` : "";
  const archived = item.archived ? " · archived" : "";
  return `- [[${noteName}]] \`${status}\`${type}${archived}`;
}

function buildGroupSection(
  heading: string,
  groups: Map<string, ImportItem[]>,
  noteNames: Map<string, string>
): string[] {
  if (groups.size === 0) return [];
  const lines: string[] = [`## ${heading}`, ""];
  for (const [groupName, groupItems] of groups) {
    lines.push(`### ${groupName}`, "");
    for (const item of groupItems) {
      const noteName = noteNames.get(item.ref) ?? safeNoteFilename(item.title, item.ref);
      lines.push(formatIndexBullet(item, noteName));
    }
    lines.push("");
  }
  return lines;
}

function groupItemsForIndex(data: OwnExport): {
  bySprint: Map<string, ImportItem[]>;
  byType: Map<string, ImportItem[]>;
} {
  const bySprint = new Map<string, ImportItem[]>();
  for (const sprint of data.sprints ?? []) {
    if (sprint.name) bySprint.set(sprint.name, []);
  }
  const byType = new Map<string, ImportItem[]>();

  for (const item of data.items ?? []) {
    const sprintKey = item.sprint?.trim() || "Backlog";
    bySprint.set(sprintKey, [...(bySprint.get(sprintKey) ?? []), item]);

    const typeKey = item.type?.trim() || "Uncategorized";
    byType.set(typeKey, [...(byType.get(typeKey) ?? []), item]);
  }
  for (const [k, list] of bySprint) {
    if (list.length === 0) bySprint.delete(k);
  }
  return { bySprint, byType };
}

function buildMilestoneLines(milestones: OwnExport["milestones"]): string[] {
  if (!milestones || milestones.length === 0) return [];
  const lines = ["## Milestones", ""];
  for (const m of milestones) {
    const desc = m.description ? ` — ${m.description}` : "";
    lines.push(`- **${m.name}** (${m.date})${desc}`);
  }
  lines.push("");
  return lines;
}

function buildProjectIndex(data: OwnExport, noteNames: Map<string, string>): string {
  const projectName = data.project?.name?.trim() || "Quick Planner Project";
  const items = data.items ?? [];
  const fm = serializeFrontmatter({
    qp_project: projectName,
    tags: ["quick-planner", "moc"],
    item_count: items.length,
    exported_at: new Date().toISOString(),
  });
  const { bySprint, byType } = groupItemsForIndex(data);

  const lines: string[] = [
    fm,
    "",
    `# ${projectName} — Project Index`,
    "",
    `> Exported ${items.length} item${items.length === 1 ? "" : "s"} from Quick Planner.`,
    "",
    ...buildMilestoneLines(data.milestones),
    ...buildGroupSection("By Sprint", bySprint, noteNames),
    ...buildGroupSection("By Type", byType, noteNames),
  ];

  return `${lines.join("\n").trimEnd()}\n`;
}

function packAttachments(
  rootSlug: string,
  attachments: ExportAttachmentInput[] | undefined,
  archive: Record<string, Uint8Array>
): PackedAttachments {
  const filenameById = new Map<string, string>();
  const attachmentsByNodeId = new Map<string, Array<{ id: string; filename: string }>>();
  const usedNames = new Set<string>();

  for (const att of attachments ?? []) {
    const safeName = safeAttachmentFilename(att.filename, att.id, usedNames);
    filenameById.set(att.id, safeName);
    archive[`${rootSlug}/Attachments/${safeName}`] = att.bytes;
    if (att.nodeId) {
      const list = attachmentsByNodeId.get(att.nodeId) ?? [];
      list.push({ id: att.id, filename: safeName });
      attachmentsByNodeId.set(att.nodeId, list);
    }
  }
  return { filenameById, attachmentsByNodeId };
}

function renderItemMarkdownWithAttachments(
  item: ImportItem,
  ctx: Parameters<typeof serializeObsidianNote>[1],
  packed: PackedAttachments
): string {
  const inlineIds = new Set(extractAttachmentIds(item.description ?? ""));
  const rewrittenDescription = item.description
    ? rewritePlannerLinksToObsidian(item.description, packed.filenameById)
    : item.description;

  const baseNote = serializeObsidianNote(
    rewrittenDescription === item.description ? item : { ...item, description: rewrittenDescription },
    ctx
  );

  const nonInlineNames = (packed.attachmentsByNodeId.get(item.ref) ?? [])
    .filter((att) => !inlineIds.has(att.id))
    .map((att) => att.filename);

  return appendAttachmentsSection(baseNote, nonInlineNames);
}

export function exportToObsidianZip(
  data: OwnExport,
  baseUrl: string,
  projectId?: string,
  attachments?: ExportAttachmentInput[]
): Uint8Array {
  const projectName = data.project?.name?.trim() || "Quick Planner Project";
  const rootSlug = slugify(projectName, "quick-planner-project");
  const items = data.items ?? [];

  const usedNames = new Set<string>();
  const noteNames = new Map<string, string>();
  for (const item of items) {
    noteNames.set(item.ref, safeNoteFilename(item.title, item.ref, usedNames));
  }

  const archive: Record<string, Uint8Array> = {};
  const packed = packAttachments(rootSlug, attachments, archive);
  archive[`${rootSlug}/_Project Index.md`] = strToU8(buildProjectIndex(data, noteNames));

  for (const item of items) {
    const noteName = noteNames.get(item.ref) ?? safeNoteFilename(item.title, item.ref);
    const parentNoteName = item.parentRef ? noteNames.get(item.parentRef) : undefined;
    const blockerNoteNames = (item.blockedBy ?? [])
      .map((ref) => noteNames.get(ref))
      .filter((name): name is string => Boolean(name));

    const markdown = renderItemMarkdownWithAttachments(
      item,
      {
        projectName,
        itemUrl: buildItemUrl(baseUrl, projectId, item.ref),
        parentNoteName,
        blockerNoteNames,
      },
      packed
    );
    archive[`${rootSlug}/Items/${noteName}.md`] = strToU8(markdown);
  }

  return zipSync(archive, { level: 6 });
}
