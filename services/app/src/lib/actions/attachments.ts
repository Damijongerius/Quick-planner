"use server";

import { revalidatePath } from "next/cache";
import prisma from "@/lib/db";
import { serializeData } from "@/lib/utils";
import { publishChange } from "@/lib/realtime/hub";
import { getProjectAccess, requireProjectAccess, toResult, UserError, type ActionResult } from "./helpers";
import { attachmentUrl, deleteAttachmentFile } from "@/lib/storage/attachments";
import type { Attachment } from "@/lib/types";

export async function listNodeAttachments(projectId: string, nodeId: string): Promise<Attachment[]> {
  const access = await getProjectAccess(projectId);
  if (!access) return [];

  const rows = await prisma.attachment.findMany({
    where: { projectId, nodeId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      projectId: true,
      nodeId: true,
      uploadedById: true,
      filename: true,
      mimeType: true,
      sizeBytes: true,
      kind: true,
      createdAt: true,
    },
  });

  const withUrls = rows.map((row) => ({
    ...row,
    url: attachmentUrl(projectId, row.id),
  }));

  return serializeData(withUrls) as unknown as Attachment[];
}

export async function deleteAttachmentAction(projectId: string, attachmentId: string): Promise<ActionResult> {
  const userId = await requireProjectAccess(projectId);
  let deletedNodeId: string | undefined;
  let isProjectVisual = false;

  const result = await toResult(async () => {
    const attachment = await prisma.attachment.findFirst({
      where: { id: attachmentId, projectId },
      select: { id: true, nodeId: true, storageKey: true, kind: true },
    });
    if (!attachment) {
      throw new UserError("Attachment not found");
    }

    deletedNodeId = attachment.nodeId ?? undefined;
    isProjectVisual = attachment.kind === "PROJECT_ICON" || attachment.kind === "PROJECT_COVER";

    await prisma.$transaction(async (tx) => {
      await tx.project.updateMany({
        where: { id: projectId, iconAttachmentId: attachmentId },
        data: { iconAttachmentId: null },
      });
      await tx.project.updateMany({
        where: { id: projectId, coverAttachmentId: attachmentId },
        data: { coverAttachmentId: null },
      });
      await tx.node.updateMany({
        where: { projectId, coverAttachmentId: attachmentId },
        data: { coverAttachmentId: null },
      });
      await tx.attachment.delete({ where: { id: attachmentId } });
    });

    await deleteAttachmentFile(attachment.storageKey).catch((error) => {
      console.error("Failed to remove attachment file from disk:", error);
    });
  });

  if (!result.error) {
    revalidatePath(`/project/${projectId}/board`);
    revalidatePath(`/project/${projectId}/backlog`);
    if (isProjectVisual) {
      revalidatePath("/projects");
      revalidatePath(`/project/${projectId}`, "layout");
      publishChange(projectId, "project", userId);
    }
    publishChange(projectId, "nodes", userId, deletedNodeId);
  }

  return result;
}
