import prisma from "@/lib/db";
import { getProjectAccess } from "@/lib/actions/helpers";
import { buildOwnExport } from "@/lib/actions/exportCore";
import { exportToCsv, exportToJson } from "@/lib/importer/export";
import { appBaseUrl } from "@/lib/mail/config";
import { exportToObsidianZip, type ExportAttachmentInput } from "@/lib/obsidian/vaultExport";
import { readAttachmentFile } from "@/lib/storage/attachments";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const EXPORT_ATTACHMENT_KINDS = ["ATTACHMENT", "INLINE", "NODE_COVER"];
const MAX_EXPORT_ATTACHMENT_BYTES = 50 * 1024 * 1024; // 50 MB total cap per zip

async function loadExportAttachments(projectId: string): Promise<ExportAttachmentInput[]> {
  const rows = await prisma.attachment.findMany({
    where: { projectId, kind: { in: EXPORT_ATTACHMENT_KINDS } },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      nodeId: true,
      filename: true,
      mimeType: true,
      sizeBytes: true,
      storageKey: true,
    },
  });

  const packed: ExportAttachmentInput[] = [];
  let totalBytes = 0;

  for (const row of rows) {
    if (totalBytes + row.sizeBytes > MAX_EXPORT_ATTACHMENT_BYTES) continue;
    let buffer: Buffer;
    try {
      buffer = await readAttachmentFile(row.storageKey);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== "ENOENT") {
        console.warn(`[export] skipping unreadable attachment ${row.id}:`, error);
      }
      continue;
    }
    if (totalBytes + buffer.byteLength > MAX_EXPORT_ATTACHMENT_BYTES) continue;
    totalBytes += buffer.byteLength;
    packed.push({
      id: row.id,
      nodeId: row.nodeId,
      filename: row.filename,
      mimeType: row.mimeType,
      bytes: new Uint8Array(buffer),
    });
  }

  return packed;
}

/** Download a project as JSON (everything, re-importable), CSV (spreadsheet), or Obsidian Vault (.zip). Any member may export. */
export async function GET(req: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const access = await getProjectAccess(projectId);
  if (!access) return new Response("Not found", { status: 404 });

  const data = await buildOwnExport(projectId);
  if (!data) return new Response("Not found", { status: 404 });

  const requested = new URL(req.url).searchParams.get("format");
  const base =
    (data.project?.name ?? "project").replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "project";
  const stamp = new Date().toISOString().slice(0, 10);

  if (requested === "obsidian") {
    const attachments = await loadExportAttachments(projectId);
    const zipBytes = exportToObsidianZip(data, appBaseUrl(), projectId, attachments);
    return new Response(Buffer.from(zipBytes), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${base}-${stamp}-obsidian.zip"`,
        "Cache-Control": "no-store",
      },
    });
  }

  const format = requested === "csv" ? "csv" : "json";
  const body = format === "csv" ? exportToCsv(data) : exportToJson(data);
  return new Response(body, {
    headers: {
      "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${base}-${stamp}.${format}"`,
      "Cache-Control": "no-store",
    },
  });
}
