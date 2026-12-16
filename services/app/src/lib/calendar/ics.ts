// RFC 5545 iCalendar (.ics) generator for Quick Planner projects.
// Pure functions with no framework or database imports so it can be unit tested directly.

export interface IcsProjectItem {
  id: string;
  title: string;
  status: string;
  isArchived?: boolean;
  typeName?: string | null;
  description?: string | null;
  startDate?: Date | string | null;
  endDate?: Date | string | null;
  updatedAt?: Date | string | null;
}

export interface IcsProjectSprint {
  id: string;
  name: string;
  status?: string | null;
  startDate?: Date | string | null;
  endDate?: Date | string | null;
  updatedAt?: Date | string | null;
}

export interface IcsProjectMilestone {
  id: string;
  name: string;
  date: Date | string;
  description?: string | null;
  createdAt?: Date | string | null;
}

export interface ProjectIcsInput {
  projectId: string;
  projectName: string;
  baseUrl?: string;
  generatedAt?: Date;
  items: ReadonlyArray<IcsProjectItem>;
  sprints: ReadonlyArray<IcsProjectSprint>;
  milestones: ReadonlyArray<IcsProjectMilestone>;
}

const CRLF = "\r\n";
const MAX_LINE_OCTETS = 75;
const MAX_DESCRIPTION_CHARS = 500;
const ISO_DATE_PREFIX_RE = /^(\d{4})-(\d{2})-(\d{2})/;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function pad4(n: number): string {
  return String(n).padStart(4, "0");
}

/** Parses a Date or ISO string into a UTC calendar midnight Date, or null if invalid. */
function toUtcDay(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    const match = ISO_DATE_PREFIX_RE.exec(trimmed);
    if (match) {
      const year = Number(match[1]);
      const month = Number(match[2]);
      const day = Number(match[3]);
      if (month < 1 || month > 12 || day < 1 || day > 31) return null;
      const d = new Date(Date.UTC(year, month - 1, day));
      return Number.isNaN(d.getTime()) ? null : d;
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) return null;
    return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
  }
  if (Number.isNaN(value.getTime())) return null;
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

/** Formats a UTC Date or ISO date string as RFC 5545 DATE (`YYYYMMDD`). */
export function formatIcsDate(value: Date | string): string {
  const day = toUtcDay(value);
  if (!day) {
    throw new Error(`Invalid calendar date: ${String(value)}`);
  }
  return `${pad4(day.getUTCFullYear())}${pad2(day.getUTCMonth() + 1)}${pad2(day.getUTCDate())}`;
}

/** Returns a new UTC midnight Date shifted by `days` calendar days. */
export function addUtcDays(value: Date | string, days: number): Date {
  const day = toUtcDay(value);
  if (!day) {
    throw new Error(`Invalid calendar date: ${String(value)}`);
  }
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + days));
}

/** Formats a Date as an RFC 5545 UTC DATE-TIME (`YYYYMMDDTHHMMSSZ`). */
export function formatIcsTimestamp(value: Date | string | null | undefined, fallback: Date): string {
  const parsed = typeof value === "string" ? new Date(value) : value;
  const date = parsed && !Number.isNaN(parsed.getTime()) ? parsed : fallback;
  return (
    `${pad4(date.getUTCFullYear())}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}` +
    `T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}Z`
  );
}

/** Escapes text values per RFC 5545 section 3.3.11 (`\`, `;`, `,`, and newlines). */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

/**
 * Folds a single iCalendar content line so no folded line exceeds `maxOctets` UTF-8 bytes
 * (RFC 5545 section 3.1). Continuation lines are prefixed with a single space (`CRLF + " "`)
 * and multi-byte UTF-8 characters are never split across line boundaries.
 */
export function foldIcsLine(line: string, maxOctets: number = MAX_LINE_OCTETS): string {
  if (Buffer.byteLength(line, "utf8") <= maxOctets) {
    return line;
  }

  const chunks: string[] = [];
  let current = "";
  let currentBytes = 0;
  let limit = maxOctets;

  for (const char of line) {
    const charBytes = Buffer.byteLength(char, "utf8");
    if (current.length > 0 && currentBytes + charBytes > limit) {
      chunks.push(current);
      current = char;
      currentBytes = charBytes;
      limit = Math.max(1, maxOctets - 1);
    } else {
      current += char;
      currentBytes += charBytes;
    }
  }

  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks.join(`${CRLF} `);
}

/** Produces an ASCII-safe filename slug for the `.ics` Content-Disposition header. */
export function slugifyCalendarFilename(projectName: string): string {
  const slug = projectName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || "project";
}

function sanitizeUidToken(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]/g, "_");
}

function truncateDescription(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length <= MAX_DESCRIPTION_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_DESCRIPTION_CHARS - 1).trimEnd()}…`;
}

function resolveAllDayRange(
  startInput: Date | string | null | undefined,
  endInput: Date | string | null | undefined
): { dtStart: string; dtEnd: string } | null {
  const startDay = toUtcDay(startInput);
  const endDay = toUtcDay(endInput);
  if (!startDay && !endDay) return null;

  const effectiveStart = startDay ?? endDay;
  if (!effectiveStart) return null;
  const rawEnd = endDay ?? effectiveStart;
  const effectiveEnd = rawEnd.getTime() < effectiveStart.getTime() ? effectiveStart : rawEnd;

  // RFC 5545 DTEND for VALUE=DATE is non-inclusive, so add +1 day to the inclusive end date.
  const exclusiveEnd = addUtcDays(effectiveEnd, 1);
  return {
    dtStart: formatIcsDate(effectiveStart),
    dtEnd: formatIcsDate(exclusiveEnd),
  };
}

function normalizeBaseUrl(baseUrl: string | undefined): string | null {
  if (!baseUrl) return null;
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  return trimmed.length > 0 ? trimmed : null;
}

interface EventFields {
  uid: string;
  dtStamp: string;
  dtStart: string;
  dtEnd: string;
  summary: string;
  category?: string | null;
  description?: string | null;
  url?: string | null;
}

function buildVEventLines(fields: EventFields): string[] {
  const lines = [
    "BEGIN:VEVENT",
    `UID:${fields.uid}`,
    `DTSTAMP:${fields.dtStamp}`,
    `DTSTART;VALUE=DATE:${fields.dtStart}`,
    `DTEND;VALUE=DATE:${fields.dtEnd}`,
    `SUMMARY:${escapeIcsText(fields.summary)}`,
  ];

  if (fields.category) {
    lines.push(`CATEGORIES:${escapeIcsText(fields.category)}`);
  }
  if (fields.description) {
    lines.push(`DESCRIPTION:${escapeIcsText(fields.description)}`);
  }
  if (fields.url) {
    lines.push(`URL:${fields.url}`);
  }

  lines.push("END:VEVENT");
  return lines;
}

function buildItemEvents(
  items: ReadonlyArray<IcsProjectItem>,
  projectId: string,
  baseUrl: string | null,
  generatedAt: Date
): string[] {
  const lines: string[] = [];
  const encodedProject = encodeURIComponent(projectId);

  for (const item of items) {
    if (item.isArchived) continue;
    const range = resolveAllDayRange(item.startDate, item.endDate);
    if (!range) continue;

    const statusTag = item.status.trim() || "TODO";
    const url = baseUrl
      ? `${baseUrl}/project/${encodedProject}/backlog?nodeId=${encodeURIComponent(item.id)}`
      : null;

    lines.push(
      ...buildVEventLines({
        uid: `item-${sanitizeUidToken(item.id)}@quick-planner`,
        dtStamp: formatIcsTimestamp(item.updatedAt, generatedAt),
        dtStart: range.dtStart,
        dtEnd: range.dtEnd,
        summary: `[${statusTag}] ${item.title}`,
        category: item.typeName?.trim() || null,
        description: truncateDescription(item.description),
        url,
      })
    );
  }
  return lines;
}

function buildSprintEvents(
  sprints: ReadonlyArray<IcsProjectSprint>,
  projectId: string,
  baseUrl: string | null,
  generatedAt: Date
): string[] {
  const lines: string[] = [];
  const sprintUrl = baseUrl ? `${baseUrl}/project/${encodeURIComponent(projectId)}/sprints` : null;

  for (const sprint of sprints) {
    const range = resolveAllDayRange(sprint.startDate, sprint.endDate);
    if (!range) continue;

    lines.push(
      ...buildVEventLines({
        uid: `sprint-${sanitizeUidToken(sprint.id)}@quick-planner`,
        dtStamp: formatIcsTimestamp(sprint.updatedAt, generatedAt),
        dtStart: range.dtStart,
        dtEnd: range.dtEnd,
        summary: `[Sprint] ${sprint.name}`,
        category: "Sprint",
        description: sprint.status ? `Sprint status: ${sprint.status}` : null,
        url: sprintUrl,
      })
    );
  }
  return lines;
}

function buildMilestoneEvents(
  milestones: ReadonlyArray<IcsProjectMilestone>,
  projectId: string,
  baseUrl: string | null,
  generatedAt: Date
): string[] {
  const lines: string[] = [];
  const timelineUrl = baseUrl ? `${baseUrl}/project/${encodeURIComponent(projectId)}/timeline` : null;

  for (const milestone of milestones) {
    const range = resolveAllDayRange(milestone.date, milestone.date);
    if (!range) continue;

    lines.push(
      ...buildVEventLines({
        uid: `milestone-${sanitizeUidToken(milestone.id)}@quick-planner`,
        dtStamp: formatIcsTimestamp(milestone.createdAt, generatedAt),
        dtStart: range.dtStart,
        dtEnd: range.dtEnd,
        summary: `[Milestone] ${milestone.name}`,
        category: "Milestone",
        description: truncateDescription(milestone.description),
        url: timelineUrl,
      })
    );
  }
  return lines;
}

/** Builds a valid RFC 5545 VCALENDAR string containing scheduled items, sprints, and milestones. */
export function buildProjectIcs(input: ProjectIcsInput): string {
  const generatedAt = input.generatedAt ?? new Date();
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const calName = input.projectName.trim() || "Quick Planner";

  const rawLines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Quick Planner//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
    ...buildItemEvents(input.items, input.projectId, baseUrl, generatedAt),
    ...buildSprintEvents(input.sprints, input.projectId, baseUrl, generatedAt),
    ...buildMilestoneEvents(input.milestones, input.projectId, baseUrl, generatedAt),
    "END:VCALENDAR",
  ];

  return `${rawLines.map((line) => foldIcsLine(line)).join(CRLF)}${CRLF}`;
}
