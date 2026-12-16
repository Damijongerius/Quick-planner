"use client";

import React from "react";
import Link from "next/link";
import { Archive, Users } from "lucide-react";
import { IconRenderer } from "@/components/IconPicker";
import { Project } from "@/lib/types";

interface ProjectCardProps {
  project: Project;
  isArchived?: boolean;
}

const LUCIDE_NAME_RE = /^[A-Z][A-Za-z0-9]*$/;

/** Stable, pleasant colour per project so cards are recognisable at a glance. */
function projectHue(id: string): number {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 360;
  return hash;
}

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function attachmentHref(projectId: string, attachmentId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/attachments/${encodeURIComponent(attachmentId)}`;
}

function ProjectCardBanner({ project }: Readonly<{ project: Project }>) {
  if (project.coverAttachmentId) {
    return (
      <div className="h-24 w-full overflow-hidden border-b border-border bg-hover">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={attachmentHref(project.id, project.coverAttachmentId)}
          alt=""
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          loading="lazy"
        />
      </div>
    );
  }
  if (project.accentColor) {
    return <div className="h-1.5 w-full shrink-0" style={{ background: project.accentColor }} />;
  }
  return null;
}

function ProjectBadge({ project, hue }: Readonly<{ project: Project; hue: number }>) {
  if (project.iconAttachmentId) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={attachmentHref(project.id, project.iconAttachmentId)}
        alt=""
        className="h-10 w-10 shrink-0 rounded-lg border border-border bg-panel object-cover shadow-sm"
      />
    );
  }

  const background = project.accentColor
    ? project.accentColor
    : `linear-gradient(135deg, hsl(${hue} 70% 55%), hsl(${(hue + 40) % 360} 70% 45%))`;
  const customIcon = project.icon?.trim() || "";
  const isLucide = Boolean(customIcon && LUCIDE_NAME_RE.test(customIcon));

  return (
    <span
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-lg font-semibold text-white shadow-sm"
      style={{ background }}
      aria-hidden
    >
      {isLucide ? (
        <IconRenderer name={customIcon} size={20} color="#ffffff" />
      ) : (
        customIcon || project.name.trim().charAt(0).toUpperCase() || "P"
      )}
    </span>
  );
}

function ProjectCardMeta({ project }: Readonly<{ project: Project }>) {
  const items = project._count?.nodes ?? 0;
  const sprints = project._count?.sprints ?? 0;
  const members = project._count?.members ?? 0;
  const shared = project.role === "MEMBER";

  return (
    <div className="min-w-0">
      <h3 className="truncate text-base font-semibold group-hover:text-accent">{project.name}</h3>
      <p className="mt-0.5 text-sm text-muted">
        {plural(items, "item")} · {plural(sprints, "sprint")}
      </p>
      {(shared || members > 0) && (
        <p className="mt-1 flex items-center gap-1.5 text-xs text-faint">
          <Users size={12} />
          {shared ? `Shared by ${project.ownerName ?? "a teammate"}` : `${plural(members + 1, "person")}`}
        </p>
      )}
    </div>
  );
}

export function ProjectCard({ project, isArchived }: Readonly<ProjectCardProps>) {
  const hue = projectHue(project.id);
  const cardStyle: React.CSSProperties | undefined =
    !project.coverAttachmentId && project.accentColor
      ? { background: `color-mix(in srgb, ${project.accentColor} 8%, var(--bg-panel))` }
      : undefined;

  return (
    <Link
      href={`/project/${project.id}/board`}
      style={cardStyle}
      className={`group flex flex-col overflow-hidden rounded-lg border border-border bg-panel shadow-sm transition-all hover:border-border-strong hover:shadow-md ${isArchived ? "opacity-70" : ""}`}
    >
      <ProjectCardBanner project={project} />

      <div className="flex flex-1 flex-col gap-4 p-4">
        <div className="flex items-start justify-between">
          <ProjectBadge project={project} hue={hue} />
          {isArchived && (
            <span className="inline-flex items-center gap-1 rounded-full bg-hover px-2 py-0.5 text-xs text-muted">
              <Archive size={11} /> Archived
            </span>
          )}
        </div>

        <ProjectCardMeta project={project} />

        <p className="mt-auto text-xs text-faint" suppressHydrationWarning>
          Updated {new Date(project.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
        </p>
      </div>
    </Link>
  );
}
