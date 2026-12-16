import prisma from "@/lib/db";
import { ApiError, route } from "@/lib/api/handler";
import { getProjectAccess } from "@/lib/actions/helpers";
import { contentDispositionFilename, readAttachmentFile } from "@/lib/storage/attachments";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Download a project attachment's raw bytes using Bearer token authentication. */
export const GET = route<{ projectId: string; attachmentId: string }>(async ({ params, url }) => {
  const access = await getProjectAccess(params.projectId);
  if (!access) {
    throw new ApiError(404, "not_found", "Project not found.");
  }

  const row = await prisma.attachment.findFirst({
    where: { id: params.attachmentId, projectId: params.projectId },
    select: { filename: true, mimeType: true, storageKey: true },
  });
  if (!row) {
    throw new ApiError(404, "not_found", "Attachment not found.");
  }

  let bytes: Buffer;
  try {
    bytes = await readAttachmentFile(row.storageKey);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      throw new ApiError(404, "not_found", "Attachment file not found.");
    }
    throw error;
  }

  const forceDownload = url.searchParams.get("download") === "1";
  const dispositionType = forceDownload ? "attachment" : "inline";

  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": row.mimeType,
      "Content-Length": String(bytes.byteLength),
      "Content-Disposition": `${dispositionType}; ${contentDispositionFilename(row.filename)}`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "private, max-age=3600",
    },
  });
});
