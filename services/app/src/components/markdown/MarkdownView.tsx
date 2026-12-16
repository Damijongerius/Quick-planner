"use client";

import React, { useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ExternalLink, FileText, Paperclip, X } from "lucide-react";
import {
  classifyAttachmentHref,
  isMentionHref,
  mentionsToMarkdown,
  sanitizeHref,
  toggleTaskCheckbox,
  transformMarkdownUrl,
} from "@/lib/markdown";
import type { Components } from "react-markdown";
import "./Markdown.css";

export interface MarkdownViewProps {
  readonly content: string;
  readonly className?: string;
  readonly onToggleCheckbox?: (nextContent: string) => void;
  readonly compact?: boolean;
  readonly emptyText?: string;
}

interface HastLikeNode {
  type?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastLikeNode[];
}

function assignCheckboxIndices(node: HastLikeNode, counter: { value: number }): void {
  if (node.type === "element" && node.tagName === "input" && node.properties?.type === "checkbox") {
    node.properties.dataCheckboxIndex = counter.value;
    counter.value += 1;
  }
  if (!Array.isArray(node.children)) return;
  for (const child of node.children) {
    assignCheckboxIndices(child, counter);
  }
}

function rehypeTaskCheckboxIndex() {
  return (tree: HastLikeNode) => {
    assignCheckboxIndices(tree, { value: 0 });
  };
}

const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS = [rehypeTaskCheckboxIndex];

function formatMentionLabel(children: React.ReactNode): React.ReactNode {
  if (typeof children === "string") {
    return children.replace(/^mention:/, "");
  }
  if (Array.isArray(children) && children.length > 0 && typeof children[0] === "string") {
    return [children[0].replace(/^mention:/, ""), ...children.slice(1)];
  }
  return children;
}

function hasAllowedLinkPrefix(url: string): boolean {
  return (
    url.startsWith("https://") ||
    url.startsWith("http://") ||
    url.startsWith("mailto:") ||
    url.startsWith("obsidian:") ||
    url.startsWith("/api/projects/") ||
    url.startsWith("#")
  );
}

interface SafeAnchorProps {
  readonly url: string;
  readonly external?: boolean;
  readonly className?: string;
  readonly children: React.ReactNode;
}

function scrollToFragment(fragment: string): void {
  if (!fragment) return;
  let id = fragment;
  try {
    id = decodeURIComponent(fragment);
  } catch {
    id = fragment;
  }
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
}

function SafeAnchor({ url, external = false, className, children }: SafeAnchorProps) {
  const safe = sanitizeHref(url);
  if (!safe || !hasAllowedLinkPrefix(safe)) {
    return <span className={className}>{children}</span>;
  }

  const target = external ? "_blank" : undefined;
  const rel = external ? "noopener noreferrer" : undefined;
  const lower = safe.toLowerCase();

  if (lower.startsWith("https://")) {
    return <a href={`https://${safe.slice(8)}`} target={target} rel={rel} className={className}>{children}</a>;
  }
  if (lower.startsWith("http://")) {
    return <a href={`http://${safe.slice(7)}`} target={target} rel={rel} className={className}>{children}</a>;
  }
  if (lower.startsWith("mailto:")) {
    return <a href={`mailto:${safe.slice(7)}`} target={target} rel={rel} className={className}>{children}</a>;
  }
  if (safe.startsWith("/api/projects/")) {
    return <a href={`/api/projects/${safe.slice(14)}`} target={target} rel={rel} className={className}>{children}</a>;
  }
  if (lower.startsWith("obsidian:")) {
    return React.createElement(
      "a",
      { href: `obsidian:${safe.slice(9)}`, target, rel, className },
      children,
    );
  }

  const fragment = safe.slice(1);
  return (
    <button
      type="button"
      className={className || "text-accent underline underline-offset-2 hover:text-accent-hover"}
      onClick={() => scrollToFragment(fragment)}
    >
      {children}
    </button>
  );
}

interface LightboxProps {
  readonly src: string;
  readonly alt: string;
  readonly onClose: () => void;
}

function ImageLightbox({ src, alt, onClose }: LightboxProps) {
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={alt || "Image preview"}
      className="qp-md-lightbox"
    >
      <button
        type="button"
        aria-label="Close image preview"
        onClick={onClose}
        className="absolute inset-0 cursor-default"
      />
      <div className="qp-md-lightbox-panel z-10">
        <img src={src} alt={alt} className="qp-md-lightbox-img" />
        <div className="qp-md-lightbox-bar">
          <span className="max-w-[50vw] truncate text-muted">{alt || "Image"}</span>
          <SafeAnchor url={src} external className="inline-flex items-center gap-1 text-accent hover:underline">
            <ExternalLink size={13} aria-hidden="true" />
            <span>Open</span>
          </SafeAnchor>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="inline-flex items-center justify-center rounded p-1 text-muted hover:bg-hover hover:text-fg"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

function MarkdownLink({ href, children }: Readonly<{ href?: string; children?: React.ReactNode }>) {
  if (isMentionHref(href)) {
    return <span className="qp-md-mention">{formatMentionLabel(children)}</span>;
  }

  const safeHref = sanitizeHref(href);
  if (!safeHref) return <span>{children}</span>;

  const attachmentKind = classifyAttachmentHref(safeHref);
  if (attachmentKind) {
    return (
      <SafeAnchor url={safeHref} external className="qp-md-attachment-link">
        {attachmentKind === "pdf" ? (
          <FileText size={13} aria-hidden="true" />
        ) : (
          <Paperclip size={13} aria-hidden="true" />
        )}
        <span>{children}</span>
      </SafeAnchor>
    );
  }

  const isExternal = /^(https?:|mailto:|obsidian:)/i.test(safeHref);
  return (
    <SafeAnchor url={safeHref} external={isExternal}>
      {children}
    </SafeAnchor>
  );
}

interface MarkdownCheckboxProps {
  readonly inputProps: React.InputHTMLAttributes<HTMLInputElement> & Record<string, unknown>;
  readonly content: string;
  readonly onToggleCheckbox?: (nextContent: string) => void;
}

function MarkdownCheckbox({ inputProps, content, onToggleCheckbox }: MarkdownCheckboxProps) {
  if (inputProps.type !== "checkbox") {
    return <input type={inputProps.type} readOnly disabled />;
  }
  const rawIdx = inputProps["data-checkbox-index"];
  const idx = typeof rawIdx === "number" ? rawIdx : Number(rawIdx);
  const interactive = Boolean(onToggleCheckbox) && Number.isInteger(idx);
  return (
    <input
      type="checkbox"
      checked={Boolean(inputProps.checked)}
      disabled={!interactive}
      readOnly={!interactive}
      onChange={
        interactive && onToggleCheckbox
          ? () => onToggleCheckbox(toggleTaskCheckbox(content, idx))
          : undefined
      }
      className={`qp-md-checkbox${interactive ? " qp-md-checkbox--interactive" : ""}`}
    />
  );
}

function buildMarkdownComponents(
  content: string,
  onToggleCheckbox: ((nextContent: string) => void) | undefined,
  onZoomImage: (img: { src: string; alt: string }) => void,
): Components {
  return {
    a: ({ href, children }) => <MarkdownLink href={href}>{children}</MarkdownLink>,
    img: ({ src, alt }) => {
      const safeSrc = typeof src === "string" ? sanitizeHref(src) : "";
      if (!safeSrc) return <span>{alt || ""}</span>;
      const label = alt || "Image";
      return (
        <button
          type="button"
          className="qp-md-img-btn"
          onClick={() => onZoomImage({ src: safeSrc, alt: label })}
          aria-label={`Zoom image: ${label}`}
        >
          <img src={safeSrc} alt={alt || ""} loading="lazy" className="qp-md-img" />
        </button>
      );
    },
    input: (props) => (
      <MarkdownCheckbox
        inputProps={props as React.InputHTMLAttributes<HTMLInputElement> & Record<string, unknown>}
        content={content}
        onToggleCheckbox={onToggleCheckbox}
      />
    ),
  };
}

export function MarkdownView({
  content,
  className = "",
  onToggleCheckbox,
  compact = false,
  emptyText,
}: MarkdownViewProps) {
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);
  const prepared = useMemo(() => mentionsToMarkdown(content), [content]);
  const components = useMemo(
    () => buildMarkdownComponents(content, onToggleCheckbox, setLightbox),
    [content, onToggleCheckbox],
  );

  if (!content.trim()) {
    return emptyText ? <p className="text-sm italic text-faint">{emptyText}</p> : null;
  }

  return (
    <>
      <div className={`qp-markdown${compact ? " qp-markdown--compact" : ""} ${className}`.trim()}>
        <ReactMarkdown
          remarkPlugins={REMARK_PLUGINS}
          rehypePlugins={REHYPE_PLUGINS}
          urlTransform={transformMarkdownUrl}
          components={components}
        >
          {prepared}
        </ReactMarkdown>
      </div>
      {lightbox && (
        <ImageLightbox
          src={lightbox.src}
          alt={lightbox.alt}
          onClose={() => setLightbox(null)}
        />
      )}
    </>
  );
}
