import { NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getProjectAccess, requireProjectAccess, UserError } from "@/lib/actions/helpers";
import { publishChange } from "@/lib/realtime/hub";
import {
  contentDispositionFilename,
  deleteAttachmentFile,
  readAttachmentFile,
} from "@/lib/storage/attachments";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function mapAccessError(error: unknown): NextResponse {
  if (error instanceof UserError) {
    return NextResponse.json({ error: error.message }, { status: 403 });
  }
  const message = error instanceof Error ? error.message : "Forbidden";
  if (message === "Unauthorized") {
    return NextResponse.json({ error: message }, { status: 401 });
  }
  if (message === "Project not found") {
    return NextResponse.json({ error: message }, { status: 404 });
  }
  return NextResponse.json({ error: message }, { status: 403 });
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ projectId: string; attachmentId: string }> }
) {
  const { projectId, attachmentId } = await params;
  const access = await getProjectAccess(projectId);
  if (!access) {
    return new Response("Not found", { status: 404 });
  }

  const attachment = await prisma.attachment.findFirst({
    where: { id: attachmentId, projectId },
    select: { filename: true, mimeType: true, storageKey: true },
  });
  if (!attachment) {
    return new Response("Not found", { status: 404 });
  }

  let bytes: Buffer;
  try {
    bytes = await readAttachmentFile(attachment.storageKey);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return new Response("Not found", { status: 404 });
    }
    throw error;
  }

  const forceDownload = new URL(req.url).searchParams.get("download") === "1";
  const dispositionType = forceDownload ? "attachment" : "inline";

  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": attachment.mimeType,
      "Content-Length": String(bytes.byteLength),
      "Content-Disposition": `${dispositionType}; ${contentDispositionFilename(attachment.filename)}`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "private, max-age=3600",
    },
  });
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ projectId: string; attachmentId: string }> }
) {
  const { projectId, attachmentId } = await params;

  let userId: string;
  try {
    userId = await requireProjectAccess(projectId);
  } catch (error) {
    return mapAccessError(error);
  }

  const attachment = await prisma.attachment.findFirst({
    where: { id: attachmentId, projectId },
    select: { id: true, nodeId: true, storageKey: true, kind: true },
  });
  if (!attachment) {
    return NextResponse.json({ error: "Attachment not found" }, { status: 404 });
  }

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

  publishChange(projectId, "nodes", userId, attachment.nodeId ?? undefined);
  if (attachment.kind === "PROJECT_ICON" || attachment.kind === "PROJECT_COVER") {
    publishChange(projectId, "project", userId);
  }

  return new Response(null, { status: 204 });
}
