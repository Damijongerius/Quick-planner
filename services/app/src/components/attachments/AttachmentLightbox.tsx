"use client";

import { Download, ExternalLink, FileText } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import type { Attachment } from "@/lib/types";

export interface AttachmentLightboxProps {
  readonly attachment: Attachment | null;
  readonly onClose: () => void;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function AttachmentLightbox({ attachment, onClose }: AttachmentLightboxProps) {
  if (!attachment) return null;

  const projectId = encodeURIComponent(attachment.projectId);
  const attachmentId = encodeURIComponent(attachment.id);
  const isPdf = attachment.mimeType === "application/pdf";
  const isImage = attachment.mimeType.startsWith("image/");

  return (
    <Modal
      isOpen={true}
      onClose={onClose}
      title={attachment.filename}
      subtitle={`${attachment.mimeType} · ${formatFileSize(attachment.sizeBytes)}`}
      maxWidth={isPdf ? "920px" : "860px"}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <a
              href={`/api/projects/${projectId}/attachments/${attachmentId}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-bg px-3 py-1.5 text-sm font-medium text-fg no-underline transition-colors hover:bg-hover"
            >
              <ExternalLink size={14} /> Open in new tab
            </a>
            <a
              href={`/api/projects/${projectId}/attachments/${attachmentId}?download=1`}
              download={attachment.filename}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-bg px-3 py-1.5 text-sm font-medium text-fg no-underline transition-colors hover:bg-hover"
            >
              <Download size={14} /> Download
            </a>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-hover px-3 py-1.5 text-sm font-medium text-fg transition-colors hover:bg-active"
          >
            Close
          </button>
        </div>
      }
    >
      <div className="flex items-center justify-center rounded-lg border border-border bg-bg p-2">
        {isImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={`/api/projects/${projectId}/attachments/${attachmentId}`}
            alt={attachment.filename}
            className="max-h-[70vh] max-w-full rounded object-contain"
          />
        ) : isPdf ? (
          <iframe
            src={`/api/projects/${projectId}/attachments/${attachmentId}`}
            title={attachment.filename}
            className="h-[70vh] w-full rounded border-0 bg-panel"
          />
        ) : (
          <div className="flex flex-col items-center gap-2 py-12 text-muted">
            <FileText size={32} />
            <p className="text-sm">Preview not available for this file type.</p>
          </div>
        )}
      </div>
    </Modal>
  );
}
