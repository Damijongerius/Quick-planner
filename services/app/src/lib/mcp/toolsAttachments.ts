import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import prisma from "@/lib/db";
import { UserError } from "@/lib/errors";
import { getProjectAccess, requireProjectAccess } from "@/lib/actions/helpers";
import { publishChange } from "@/lib/realtime/hub";
import {
  ATTACHMENT_KINDS,
  AttachmentValidationError,
  MAX_ATTACHMENT_BYTES,
  attachmentUrl,
  deleteAttachmentFile,
  isImageMime,
  saveAttachmentFile,
  validateAttachmentUpload,
  type AttachmentKind,
} from "@/lib/storage/attachments";
import { runTool, type McpAuthContext } from "./auth";

const ATTACHMENT_KIND_ENUM = z.enum(ATTACHMENT_KINDS);
const IMAGE_ONLY_KINDS = new Set<AttachmentKind>(["PROJECT_ICON", "PROJECT_COVER", "NODE_COVER"]);
const DATA_URI_BASE64_RE = /^data:[^;,]+;base64,/i;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const ATTACHMENT_SELECT = {
  id: true,
  nodeId: true,
  filename: true,
  mimeType: true,
  sizeBytes: true,
  kind: true,
  createdAt: true,
} as const;

/**
 * Decodes a base64 attachment payload (with optional data-URI prefix and whitespace)
 * and enforces the decoded byte limit before allocating the output buffer.
 */
export function decodeAttachmentBase64(
  contentBase64: string,
  maxBytes: number = MAX_ATTACHMENT_BYTES
): Uint8Array {
  const trimmed = contentBase64.trim();
  if (!trimmed) {
    throw new UserError("Attachment content is empty.");
  }

  let body = trimmed;
  if (body.toLowerCase().startsWith("data:")) {
    if (!DATA_URI_BASE64_RE.test(body)) {
      throw new UserError("Data URI attachments must be base64-encoded.");
    }
    body = body.replace(DATA_URI_BASE64_RE, "");
  }

  const cleaned = body.replace(/\s+/g, "");
  if (!cleaned) {
    throw new UserError("Attachment content is empty.");
  }
  if (cleaned.length % 4 !== 0 || !STRICT_BASE64_RE.test(cleaned)) {
    throw new UserError("contentBase64 must be valid base64 data.");
  }

  const padding = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
  const decodedLength = Math.floor((cleaned.length * 3) / 4) - padding;
  if (decodedLength <= 0) {
    throw new UserError("Attachment content is empty.");
  }
  if (decodedLength > maxBytes) {
    throw new UserError("File exceeds the 10 MB limit.");
  }

  const buffer = Buffer.from(cleaned, "base64");
  if (buffer.byteLength === 0) {
    throw new UserError("Attachment content is empty.");
  }
  if (buffer.byteLength > maxBytes) {
    throw new UserError("File exceeds the 10 MB limit.");
  }

  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

/** Builds an embeddable Markdown snippet (`![name](url)` for images, `[name](url)` for PDFs). */
export function formatAttachmentMarkdown(filename: string, url: string, mimeType: string): string {
  const safeLabel = filename.replace(/[\[\]]/g, "_");
  return isImageMime(mimeType) ? `![${safeLabel}](${url})` : `[${safeLabel}](${url})`;
}

interface UploadAttachmentInput {
  projectId: string;
  filename: string;
  contentBase64: string;
  mimeType?: string;
  nodeId?: string;
  kind?: AttachmentKind;
}

async function assertNodeInProject(projectId: string, nodeId: string | null): Promise<void> {
  if (!nodeId) return;
  const node = await prisma.node.findFirst({
    where: { id: nodeId, projectId },
    select: { id: true },
  });
  if (!node) {
    throw new UserError("Item not found in this project.");
  }
}

function decodeAndValidateAttachment(input: UploadAttachmentInput, kind: AttachmentKind) {
  const bytes = decodeAttachmentBase64(input.contentBase64);
  try {
    const validated = validateAttachmentUpload(bytes, {
      reportedMime: input.mimeType,
      originalFilename: input.filename,
      imagesOnly: IMAGE_ONLY_KINDS.has(kind),
    });
    return { bytes, validated };
  } catch (error) {
    if (error instanceof AttachmentValidationError) {
      throw new UserError(error.message);
    }
    throw error;
  }
}

async function performAttachmentUpload(input: UploadAttachmentInput) {
  const userId = await requireProjectAccess(input.projectId);
  const kind: AttachmentKind = input.kind ?? "ATTACHMENT";
  const nodeId = input.nodeId?.trim() || null;

  await assertNodeInProject(input.projectId, nodeId);
  const { bytes, validated } = decodeAndValidateAttachment(input, kind);
  const storageKey = await saveAttachmentFile(input.projectId, bytes, validated.ext);

  try {
    const created = await prisma.attachment.create({
      data: {
        projectId: input.projectId,
        nodeId,
        uploadedById: userId,
        filename: validated.filename,
        mimeType: validated.mimeType,
        sizeBytes: validated.sizeBytes,
        storageKey,
        kind,
      },
      select: ATTACHMENT_SELECT,
    });

    publishChange(input.projectId, "nodes", userId, nodeId ?? undefined);
    const url = attachmentUrl(input.projectId, created.id);

    return {
      id: created.id,
      projectId: input.projectId,
      nodeId: created.nodeId,
      filename: created.filename,
      mimeType: created.mimeType,
      sizeBytes: created.sizeBytes,
      kind: created.kind,
      url,
      markdown: formatAttachmentMarkdown(created.filename, url, created.mimeType),
      createdAt: created.createdAt.toISOString(),
    };
  } catch (error) {
    await deleteAttachmentFile(storageKey).catch((cleanupErr: unknown) => {
      console.error("[mcp] failed to clean up orphaned attachment file:", cleanupErr);
    });
    throw error;
  }
}

export function registerAttachmentTools(server: McpServer, ctx: McpAuthContext): void {
  server.registerTool(
    "list_attachments",
    {
      title: "List Attachments",
      description: "List uploaded attachments (images and PDFs) in a project, optionally filtered by item ID or kind.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        nodeId: z.string().min(1).optional().describe("Optional item ID to filter attachments."),
        kind: ATTACHMENT_KIND_ENUM.optional().describe(
          "Optional kind filter: ATTACHMENT, INLINE, NODE_COVER, PROJECT_ICON, or PROJECT_COVER."
        ),
      },
      annotations: { readOnlyHint: true },
    },
    ({ projectId, nodeId, kind }) =>
      runTool(ctx, {}, async () => {
        if (!(await getProjectAccess(projectId))) {
          throw new UserError("Project not found.");
        }

        const rows = await prisma.attachment.findMany({
          where: {
            projectId,
            ...(nodeId ? { nodeId } : {}),
            ...(kind ? { kind } : {}),
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: ATTACHMENT_SELECT,
        });

        return {
          projectId,
          attachments: rows.map((row) => ({
            id: row.id,
            nodeId: row.nodeId,
            filename: row.filename,
            mimeType: row.mimeType,
            sizeBytes: row.sizeBytes,
            kind: row.kind,
            url: attachmentUrl(projectId, row.id),
            createdAt: row.createdAt.toISOString(),
          })),
        };
      })
  );

  server.registerTool(
    "upload_attachment",
    {
      title: "Upload Attachment",
      description:
        "Upload a base64-encoded image (PNG, JPEG, GIF, WEBP) or PDF (up to 10 MB) to a project or item. Returns metadata, authenticated URL, and a Markdown snippet.",
      inputSchema: {
        projectId: z.string().min(1).describe("Project ID."),
        filename: z.string().min(1).describe("Original filename (e.g., diagram.png or spec.pdf)."),
        contentBase64: z.string().min(1).describe("Base64-encoded file bytes (max 10 MB decoded)."),
        mimeType: z.string().min(1).optional().describe("Optional MIME type hint (validated against magic bytes)."),
        nodeId: z.string().min(1).optional().describe("Optional item ID in this project to attach the file to."),
        kind: ATTACHMENT_KIND_ENUM.optional().describe(
          "Attachment kind: ATTACHMENT (default), INLINE, NODE_COVER, PROJECT_ICON, or PROJECT_COVER."
        ),
      },
      annotations: { readOnlyHint: false },
    },
    (args) => runTool(ctx, { mutating: true }, () => performAttachmentUpload(args))
  );
}
