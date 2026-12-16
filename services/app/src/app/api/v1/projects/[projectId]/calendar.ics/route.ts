import { Prisma } from "@prisma/client";
import prisma from "@/lib/db";
import { currentUserId, runAsUser } from "@/lib/actions/context";
import { getProjectAccess } from "@/lib/actions/helpers";
import { hashToken, parseBearer } from "@/lib/api/tokens";
import { buildProjectIcs, slugifyCalendarFilename } from "@/lib/calendar/ics";
import { appBaseUrl } from "@/lib/mail/config";
import { Throttle } from "@/lib/mail/throttle";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const QUERY_TOKEN_RE = /^(qp_[A-Za-z0-9_-]{20,100})$/;
const WWW_AUTHENTICATE = 'Bearer realm="quick-planner"';
const LAST_USED_REFRESH_MS = 60_000;
const calendarThrottle = new Throttle(60, 60_000);

type AuthOutcome =
  | { ok: true; userId: string; throttleKey: string; viaToken: boolean }
  | { ok: false; response: Response };

function unauthorizedResponse(message: string): Response {
  return Response.json(
    { error: { code: "unauthorized", message } },
    {
      status: 401,
      headers: {
        "Cache-Control": "no-store",
        "WWW-Authenticate": WWW_AUTHENTICATE,
      },
    }
  );
}

function rateLimitedResponse(): Response {
  return Response.json(
    { error: { code: "rate_limited", message: "Too many calendar requests: please try again shortly." } },
    {
      status: 429,
      headers: {
        "Cache-Control": "no-store",
        "Retry-After": "30",
      },
    }
  );
}

function notFoundResponse(): Response {
  return Response.json(
    { error: { code: "not_found", message: "Project not found." } },
    { status: 404, headers: { "Cache-Control": "no-store" } }
  );
}

function extractToken(req: Request, url: URL): { token: string | null; attemptedToken: boolean } {
  const authHeader = req.headers.get("authorization");
  const rawQueryToken = url.searchParams.get("token");

  if (authHeader !== null) {
    return { token: parseBearer(authHeader), attemptedToken: true };
  }
  if (rawQueryToken !== null && rawQueryToken.trim().length > 0) {
    const trimmed = rawQueryToken.trim();
    return { token: QUERY_TOKEN_RE.test(trimmed) ? trimmed : null, attemptedToken: true };
  }
  return { token: null, attemptedToken: false };
}

async function resolveSessionUserId(): Promise<string | null> {
  try {
    return await currentUserId();
  } catch (error) {
    console.warn("[calendar.ics] session lookup unavailable:", error);
    return null;
  }
}

async function authenticateCalendarRequest(req: Request, url: URL): Promise<AuthOutcome> {
  const { token, attemptedToken } = extractToken(req, url);

  if (attemptedToken) {
    if (!token) {
      return {
        ok: false,
        response: unauthorizedResponse('Invalid API token format. Use "Authorization: Bearer qp_…" or "?token=qp_…".'),
      };
    }

    const row = await prisma.apiToken.findUnique({
      where: { tokenHash: hashToken(token) },
      select: { id: true, userId: true, lastUsedAt: true },
    });
    if (!row) {
      return { ok: false, response: unauthorizedResponse("Missing or invalid API token.") };
    }

    if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > LAST_USED_REFRESH_MS) {
      void prisma.apiToken
        .update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
        .catch((err: unknown) => {
          console.warn("[calendar.ics] failed to update token lastUsedAt:", err);
        });
    }

    return { ok: true, userId: row.userId, throttleKey: `token:${row.id}`, viaToken: true };
  }

  const sessionUserId = await resolveSessionUserId();
  if (!sessionUserId) {
    return {
      ok: false,
      response: unauthorizedResponse('Sign in or send your API token via "Authorization: Bearer qp_…" or "?token=qp_…".'),
    };
  }

  return { ok: true, userId: sessionUserId, throttleKey: `user:${sessionUserId}`, viaToken: false };
}

const PROJECT_CALENDAR_SELECT = {
  id: true,
  name: true,
  nodes: {
    where: {
      isArchived: false,
      OR: [{ startDate: { not: null } }, { endDate: { not: null } }],
    },
    orderBy: [{ startDate: "asc" }, { endDate: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      title: true,
      status: true,
      isArchived: true,
      description: true,
      startDate: true,
      endDate: true,
      updatedAt: true,
      type: { select: { name: true } },
    },
  },
  sprints: {
    where: {
      OR: [{ startDate: { not: null } }, { endDate: { not: null } }],
    },
    orderBy: [{ startDate: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      name: true,
      status: true,
      startDate: true,
      endDate: true,
      updatedAt: true,
    },
  },
  milestones: {
    orderBy: [{ date: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      name: true,
      date: true,
      description: true,
      createdAt: true,
    },
  },
} satisfies Prisma.ProjectSelect;

async function buildCalendarResponse(projectId: string): Promise<Response> {
  const access = await getProjectAccess(projectId);
  if (!access) {
    return notFoundResponse();
  }

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: PROJECT_CALENDAR_SELECT,
  });

  if (!project) {
    return notFoundResponse();
  }

  const ics = buildProjectIcs({
    projectId: project.id,
    projectName: project.name,
    baseUrl: appBaseUrl(),
    items: project.nodes.map((node) => ({
      id: node.id,
      title: node.title,
      status: node.status,
      isArchived: node.isArchived,
      typeName: node.type.name,
      description: node.description,
      startDate: node.startDate,
      endDate: node.endDate,
      updatedAt: node.updatedAt,
    })),
    sprints: project.sprints,
    milestones: project.milestones,
  });

  const slug = slugifyCalendarFilename(project.name);
  return new Response(ics, {
    status: 200,
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `inline; filename="${slug}.ics"`,
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/** Subscribable RFC 5545 iCalendar feed for a Quick Planner project. */
export async function GET(
  req: Request,
  segment: { params: Promise<{ projectId: string }> }
): Promise<Response> {
  const url = new URL(req.url);
  const auth = await authenticateCalendarRequest(req, url);
  if (!auth.ok) {
    return auth.response;
  }

  if (!calendarThrottle.take(auth.throttleKey)) {
    return rateLimitedResponse();
  }

  const { projectId } = await segment.params;
  if (auth.viaToken) {
    return runAsUser(auth.userId, () => buildCalendarResponse(projectId), { readOnly: true });
  }
  return buildCalendarResponse(projectId);
}
