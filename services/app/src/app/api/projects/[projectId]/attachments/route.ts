import { NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getProjectAccess, requireProjectAccess, UserError } from "@/lib/actions/helpers";
import { publishChange } from "@/lib/realtime/hub";
import {
  AttachmentValidationError,
  attachmentUrl,
  deleteAttachmentFile,
  isAttachmentKind,
  MAX_ATTACHMENT_BYTES,
  saveAttachmentFile,
  validateAttachmentUpload,
  type AttachmentKind,
} from "@/lib/storage/attachments";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const IMAGE_ONLY_KINDS = new Set<AttachmentKind>(["PROJECT_ICON", "PROJECT_COVER", "NODE_COVER"]);

const PUBLIC_SELECT = {
  id: true,
  projectId: true,
  nodeId: true,
  uploadedById: true,
  filename: true,
  mimeType: true,
  sizeBytes: true,
  kind: true,
  createdAt: true,
} as const;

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
  { params }: { params: Promise<{ projectId: string }> }
) {
  const { projectId } = await params;
  const access = await getProjectAccess(projectId);
  if (!access) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const search = new URL(req.url).searchParams;
  const nodeId = search.get("nodeId");
  const kind = search.get("kind");

  if (kind && !isAttachmentKind(kind)) {
    return NextResponse.json({ error: "Invalid attachment kind" }, { status: 400 });
  }

  const rows = await prisma.attachment.findMany({
    where: {
      projectId,
      ...(nodeId ? { nodeId } : {}),
      ...(kind ? { kind } : {}),
    },
    orderBy: { createdAt: "desc" },
    select: PUBLIC_SELECT,
  });

  const attachments = rows.map((row) => ({
    ...row,
    url: attachmentUrl(projectId, row.id),
  }));

  return NextResponse.json({ attachments });
}

async function parseUploadForm(req: Request): Promise<
  | { ok: true; file: File; nodeId: string | null; kind: AttachmentKind }
  | { ok: false; response: NextResponse }
> {
  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return { ok: false, response: NextResponse.json({ error: "Invalid multipart form data" }, { status: 400 }) };
  }

  const rawFile = formData.get("file");
  if (!(rawFile instanceof File)) {
    return { ok: false, response: NextResponse.json({ error: "File is required" }, { status: 400 }) };
  }
  if (rawFile.size > MAX_ATTACHMENT_BYTES) {
    return { ok: false, response: NextResponse.json({ error: "File exceeds the 10 MB limit" }, { status: 413 }) };
  }

  const rawKind = formData.get("kind");
  const kindValue = typeof rawKind === "string" && rawKind.trim() ? rawKind.trim() : "ATTACHMENT";
  if (!isAttachmentKind(kindValue)) {
    return { ok: false, response: NextResponse.json({ error: "Invalid attachment kind" }, { status: 400 }) };
  }

  const rawNodeId = formData.get("nodeId");
  const nodeId = typeof rawNodeId === "string" && rawNodeId.trim() ? rawNodeId.trim() : null;
  return { ok: true, file: rawFile, nodeId, kind: kindValue };
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ projectId: string }> }
) {
  const { projectId } = await params;

  let userId: string;
  try {
    userId = await requireProjectAccess(projectId);
  } catch (error) {
    return mapAccessError(error);
  }

  const parsed = await parseUploadForm(req);
  if (!parsed.ok) return parsed.response;

  const { file, nodeId, kind } = parsed;
  if (nodeId) {
    const node = await prisma.node.findFirst({ where: { id: nodeId, projectId }, select: { id: true } });
    if (!node) {
      return NextResponse.json({ error: "Item not found in this project" }, { status: 404 });
    }
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  let validated;
  try {
    validated = validateAttachmentUpload(bytes, {
      reportedMime: file.type,
      originalFilename: file.name,
      imagesOnly: IMAGE_ONLY_KINDS.has(kind),
    });
  } catch (error) {
    if (error instanceof AttachmentValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }

  const storageKey = await saveAttachmentFile(projectId, bytes, validated.ext);

  try {
    const created = await prisma.attachment.create({
      data: {
        projectId,
        nodeId,
        uploadedById: userId,
        filename: validated.filename,
        mimeType: validated.mimeType,
        sizeBytes: validated.sizeBytes,
        storageKey,
        kind,
      },
      select: PUBLIC_SELECT,
    });

    publishChange(projectId, "nodes", userId, nodeId ?? undefined);

    return NextResponse.json(
      { attachment: { ...created, url: attachmentUrl(projectId, created.id) } },
      { status: 201 }
    );
  } catch (error) {
    await deleteAttachmentFile(storageKey).catch((cleanupErr) => {
      console.error("Failed to clean up orphaned attachment file:", cleanupErr);
    });
    throw error;
  }
}
