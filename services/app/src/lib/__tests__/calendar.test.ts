import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addUtcDays,
  buildProjectIcs,
  escapeIcsText,
  foldIcsLine,
  formatIcsDate,
  slugifyCalendarFilename,
} from "../calendar/ics";
import { buildCalendarFeedUrls } from "../../components/integrations/CalendarFeedCard";
import { GET as calendarGet } from "../../app/api/v1/projects/[projectId]/calendar.ics/route";

function unfoldIcs(ics: string): string {
  return ics.replace(/\r\n[ \t]/g, "");
}

test("escapeIcsText escapes backslash, semicolon, comma, and all newline variants per RFC 5545", () => {
  assert.equal(
    escapeIcsText("Path C:\\docs; phase 1, phase 2\r\nLine 2\rLine 3\nLine 4"),
    "Path C:\\\\docs\\; phase 1\\, phase 2\\nLine 2\\nLine 3\\nLine 4"
  );
  assert.equal(escapeIcsText("Plain summary"), "Plain summary");
});

test("foldIcsLine folds long ASCII and multi-byte UTF-8 lines at 75 octets without splitting characters", () => {
  const shortLine = "SUMMARY:Short title";
  assert.equal(foldIcsLine(shortLine), shortLine);

  const longAscii = `DESCRIPTION:${"a".repeat(200)}`;
  const foldedAscii = foldIcsLine(longAscii);
  assert.ok(foldedAscii.includes("\r\n "));
  for (const physicalLine of foldedAscii.split("\r\n")) {
    assert.ok(
      Buffer.byteLength(physicalLine, "utf8") <= 75,
      `Line exceeded 75 octets: ${Buffer.byteLength(physicalLine, "utf8")}`
    );
  }
  assert.equal(unfoldIcs(foldedAscii), longAscii);

  // Mix of 2-byte, 3-byte (CJK), and 4-byte (emoji) UTF-8 characters.
  const longUnicode = `SUMMARY:${"🚀計画 café ".repeat(20)}`;
  const foldedUnicode = foldIcsLine(longUnicode);
  for (const physicalLine of foldedUnicode.split("\r\n")) {
    assert.ok(
      Buffer.byteLength(physicalLine, "utf8") <= 75,
      `Unicode line exceeded 75 octets: ${Buffer.byteLength(physicalLine, "utf8")}`
    );
    // Ensure valid UTF-8 (no replacement char from split surrogate pairs).
    assert.equal(Buffer.from(physicalLine, "utf8").toString("utf8"), physicalLine);
  }
  assert.equal(unfoldIcs(foldedUnicode), longUnicode);
});

test("inclusive to exclusive DTEND date math handles month, year, and leap-year boundaries", () => {
  assert.equal(formatIcsDate(addUtcDays("2026-06-12", 1)), "20260613");
  assert.equal(formatIcsDate(addUtcDays("2026-01-31", 1)), "20260201");
  assert.equal(formatIcsDate(addUtcDays("2026-12-31", 1)), "20270101");
  assert.equal(formatIcsDate(addUtcDays("2024-02-28", 1)), "20240229");
  assert.equal(formatIcsDate(addUtcDays("2024-02-29", 1)), "20240301");
  assert.equal(formatIcsDate(addUtcDays("2025-02-28", 1)), "20250301");

  const ics = buildProjectIcs({
    projectId: "proj_dates",
    projectName: "Dates",
    generatedAt: new Date("2026-01-01T00:00:00Z"),
    items: [
      { id: "range", title: "Multi-day", status: "TODO", startDate: "2026-01-30", endDate: "2026-01-31" },
      { id: "startOnly", title: "Start only", status: "TODO", startDate: "2024-02-28", endDate: null },
      { id: "endOnly", title: "End only", status: "DONE", startDate: null, endDate: "2026-12-31" },
      { id: "inverted", title: "Inverted", status: "TODO", startDate: "2026-05-10", endDate: "2026-05-05" },
    ],
    sprints: [],
    milestones: [],
  });
  const unfolded = unfoldIcs(ics);

  assert.ok(unfolded.includes("UID:item-range@quick-planner\r\nDTSTAMP:20260101T000000Z\r\nDTSTART;VALUE=DATE:20260130\r\nDTEND;VALUE=DATE:20260201"));
  assert.ok(unfolded.includes("UID:item-startOnly@quick-planner\r\nDTSTAMP:20260101T000000Z\r\nDTSTART;VALUE=DATE:20240228\r\nDTEND;VALUE=DATE:20240229"));
  assert.ok(unfolded.includes("UID:item-endOnly@quick-planner\r\nDTSTAMP:20260101T000000Z\r\nDTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101"));
  assert.ok(unfolded.includes("UID:item-inverted@quick-planner\r\nDTSTAMP:20260101T000000Z\r\nDTSTART;VALUE=DATE:20260510\r\nDTEND;VALUE=DATE:20260511"));
});

test("buildProjectIcs renders items, sprints, and milestones with CRLF endings, escaping, and deep links", () => {
  const ics = buildProjectIcs({
    projectId: "proj_1",
    projectName: "Launch, Q3; Roadmap",
    baseUrl: "https://planner.example.com/",
    generatedAt: new Date("2026-06-01T12:00:00Z"),
    items: [
      {
        id: "n1",
        title: "Build API, v1",
        status: "TODO",
        typeName: "Story",
        description: "First line\nSecond; line, with \\ slash",
        startDate: new Date("2026-06-10T00:00:00Z"),
        endDate: new Date("2026-06-12T00:00:00Z"),
        updatedAt: new Date("2026-06-05T08:30:00Z"),
      },
      {
        id: "n2",
        title: "Completed task",
        status: "DONE",
        typeName: "Task",
        startDate: "2026-06-15",
        endDate: "2026-06-15",
      },
      {
        id: "n_archived",
        title: "Archived item must be excluded",
        status: "TODO",
        isArchived: true,
        startDate: "2026-06-16",
      },
      {
        id: "n_unscheduled",
        title: "Unscheduled item must be excluded",
        status: "TODO",
      },
    ],
    sprints: [
      {
        id: "s1",
        name: "Sprint 14",
        status: "ACTIVE",
        startDate: "2026-06-08",
        endDate: "2026-06-21",
      },
      {
        id: "s_nodates",
        name: "Backlog Sprint",
        status: "PLANNED",
      },
    ],
    milestones: [
      {
        id: "m1",
        name: "Public Beta",
        date: new Date("2026-06-30T00:00:00Z"),
        description: "Open access to beta users",
      },
    ],
  });

  // Strict CRLF line endings everywhere and trailing CRLF.
  assert.ok(ics.endsWith("\r\n"));
  assert.equal(ics.replace(/\r\n/g, "").includes("\n"), false);
  assert.equal(ics.replace(/\r\n/g, "").includes("\r"), false);

  for (const line of ics.split("\r\n")) {
    assert.ok(Buffer.byteLength(line, "utf8") <= 75);
  }

  const unfolded = unfoldIcs(ics);
  assert.ok(unfolded.startsWith("BEGIN:VCALENDAR\r\n"));
  assert.ok(unfolded.includes("VERSION:2.0\r\n"));
  assert.ok(unfolded.includes("PRODID:-//Quick Planner//EN\r\n"));
  assert.ok(unfolded.includes("CALSCALE:GREGORIAN\r\n"));
  assert.ok(unfolded.includes("X-WR-CALNAME:Launch\\, Q3\\; Roadmap\r\n"));
  assert.ok(unfolded.endsWith("END:VCALENDAR\r\n"));

  // Item n1
  assert.ok(unfolded.includes("SUMMARY:[TODO] Build API\\, v1\r\n"));
  assert.ok(unfolded.includes("CATEGORIES:Story\r\n"));
  assert.ok(unfolded.includes("DESCRIPTION:First line\\nSecond\\; line\\, with \\\\ slash\r\n"));
  assert.ok(unfolded.includes("URL:https://planner.example.com/project/proj_1/backlog?nodeId=n1\r\n"));
  assert.ok(unfolded.includes("DTSTART;VALUE=DATE:20260610\r\nDTEND;VALUE=DATE:20260613\r\n"));

  // Item n2
  assert.ok(unfolded.includes("SUMMARY:[DONE] Completed task\r\n"));

  // Excluded items & unscheduled sprint
  assert.equal(unfolded.includes("n_archived"), false);
  assert.equal(unfolded.includes("n_unscheduled"), false);
  assert.equal(unfolded.includes("s_nodates"), false);

  // Sprint s1
  assert.ok(unfolded.includes("SUMMARY:[Sprint] Sprint 14\r\n"));
  assert.ok(unfolded.includes("DTSTART;VALUE=DATE:20260608\r\nDTEND;VALUE=DATE:20260622\r\n"));
  assert.ok(unfolded.includes("URL:https://planner.example.com/project/proj_1/sprints\r\n"));

  // Milestone m1
  assert.ok(unfolded.includes("SUMMARY:[Milestone] Public Beta\r\n"));
  assert.ok(unfolded.includes("DTSTART;VALUE=DATE:20260630\r\nDTEND;VALUE=DATE:20260701\r\n"));
  assert.ok(unfolded.includes("DESCRIPTION:Open access to beta users\r\n"));
  assert.ok(unfolded.includes("URL:https://planner.example.com/project/proj_1/timeline\r\n"));
});

test("buildProjectIcs handles empty projects cleanly with zero VEVENT entries", () => {
  const ics = buildProjectIcs({
    projectId: "proj_empty",
    projectName: "Empty Project",
    generatedAt: new Date("2026-06-01T00:00:00Z"),
    items: [],
    sprints: [],
    milestones: [],
  });

  assert.equal(ics.includes("BEGIN:VEVENT"), false);
  assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\n"));
  assert.ok(ics.includes("X-WR-CALNAME:Empty Project\r\n"));
  assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
});

test("slugifyCalendarFilename and buildCalendarFeedUrls normalize inputs safely", () => {
  assert.equal(slugifyCalendarFilename("My Project 2026!!"), "my-project-2026");
  assert.equal(slugifyCalendarFilename("   !!!   "), "project");

  const urls = buildCalendarFeedUrls("https://planner.example.com///", "proj_abc");
  assert.equal(urls.downloadPath, "/api/v1/projects/proj_abc/calendar.ics");
  assert.equal(
    urls.subscriptionUrl,
    "https://planner.example.com/api/v1/projects/proj_abc/calendar.ics?token=qp_YOUR_READ_ONLY_TOKEN"
  );
});

test("/api/v1/projects/[projectId]/calendar.ics rejects unauthenticated or malformed-token requests with 401", async () => {
  const noAuth = await calendarGet(
    new Request("https://planner.example.com/api/v1/projects/proj_1/calendar.ics"),
    { params: Promise.resolve({ projectId: "proj_1" }) }
  );
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.headers.get("www-authenticate"), 'Bearer realm="quick-planner"');

  const badQuery = await calendarGet(
    new Request("https://planner.example.com/api/v1/projects/proj_1/calendar.ics?token=not_valid"),
    { params: Promise.resolve({ projectId: "proj_1" }) }
  );
  assert.equal(badQuery.status, 401);

  const badHeader = await calendarGet(
    new Request("https://planner.example.com/api/v1/projects/proj_1/calendar.ics", {
      headers: { Authorization: "Bearer invalid_token" },
    }),
    { params: Promise.resolve({ projectId: "proj_1" }) }
  );
  assert.equal(badHeader.status, 401);
});
