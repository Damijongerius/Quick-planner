import prisma from "@/lib/db";
import { ApiError, route } from "@/lib/api/handler";
import { getProjectAccess } from "@/lib/actions/helpers";
import { attachmentUrl, isAttachmentKind } from "@/lib/storage/attachments";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** List attachments for a project. Optional filters: `nodeId`, `kind`. */
export const GET = route<{ projectId: string }>(async ({ params, url }) => {
  const access = await getProjectAccess(params.projectId);
  if (!access) {
    throw new ApiError(404, "not_found", "Project not found.");
  }

  const nodeId = url.searchParams.get("nodeId");
  const kind = url.searchParams.get("kind");
  if (kind && !isAttachmentKind(kind)) {
    throw new ApiError(400, "invalid_request", `Unknown attachment kind "${kind}".`);
  }

  const rows = await prisma.attachment.findMany({
    where: {
      projectId: params.projectId,
      ...(nodeId ? { nodeId } : {}),
      ...(kind ? { kind } : {}),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      nodeId: true,
      filename: true,
      mimeType: true,
      sizeBytes: true,
      kind: true,
      createdAt: true,
    },
  });

  const attachments = rows.map((row) => ({
    id: row.id,
    nodeId: row.nodeId,
    filename: row.filename,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    kind: row.kind,
    url: attachmentUrl(params.projectId, row.id),
    createdAt: row.createdAt.toISOString(),
  }));

  return { attachments };
});
