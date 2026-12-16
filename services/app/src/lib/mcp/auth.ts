import { Prisma } from "@prisma/client";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import prisma from "@/lib/db";
import { UserError } from "@/lib/errors";
import { Throttle } from "@/lib/mail/throttle";
import { hashToken, parseBearer } from "@/lib/api/tokens";

export interface McpAuthContext {
  userId: string;
  tokenId: string;
  readOnly: boolean;
}

export type McpAuthResult =
  | { ok: true; ctx: McpAuthContext }
  | { ok: false; response: Response };

export interface TokenRecord {
  id: string;
  userId: string;
  readOnly: boolean;
  lastUsedAt: Date | null;
}

export interface McpAuthDeps {
  findToken?: (tokenHash: string) => Promise<TokenRecord | null>;
  touchToken?: (id: string, at: Date) => Promise<void>;
  throttle?: Throttle;
  now?: () => number;
}

export const MCP_WWW_AUTHENTICATE = 'Bearer realm="quick-planner"';
export const READ_ONLY_ERROR = "This API token is read-only and cannot perform mutations.";

const LAST_USED_REFRESH_MS = 60_000;
const defaultThrottle = new Throttle(120, 60_000);

export function mcpErrorResponse(
  status: number,
  code: number,
  message: string,
  headers: Record<string, string> = {}
): Response {
  return Response.json(
    { jsonrpc: "2.0", error: { code, message }, id: null },
    { status, headers: { "Cache-Control": "no-store", ...headers } }
  );
}

async function defaultFindToken(tokenHash: string): Promise<TokenRecord | null> {
  return prisma.apiToken.findUnique({
    where: { tokenHash },
    select: { id: true, userId: true, readOnly: true, lastUsedAt: true },
  });
}

async function defaultTouchToken(id: string, at: Date): Promise<void> {
  await prisma.apiToken.update({ where: { id }, data: { lastUsedAt: at } });
}

/** Authenticates an incoming MCP HTTP request via Bearer qp_... API token and rate limits it. */
export async function authenticateMcpRequest(
  req: Request,
  deps: McpAuthDeps = {}
): Promise<McpAuthResult> {
  const token = parseBearer(req.headers.get("authorization"));
  if (!token) {
    return {
      ok: false,
      response: mcpErrorResponse(401, -32001, 'Send your API token as "Authorization: Bearer qp_...".', {
        "WWW-Authenticate": MCP_WWW_AUTHENTICATE,
      }),
    };
  }

  const findToken = deps.findToken ?? defaultFindToken;
  const row = await findToken(hashToken(token));
  if (!row) {
    return {
      ok: false,
      response: mcpErrorResponse(401, -32001, "Missing or invalid API token.", {
        "WWW-Authenticate": MCP_WWW_AUTHENTICATE,
      }),
    };
  }

  const throttle = deps.throttle ?? defaultThrottle;
  if (!throttle.take(row.id)) {
    return {
      ok: false,
      response: mcpErrorResponse(429, -32002, "Too many requests: the limit is 120 per minute.", {
        "Retry-After": "30",
      }),
    };
  }

  const nowMs = (deps.now ?? Date.now)();
  const shouldTouch = !row.lastUsedAt || nowMs - row.lastUsedAt.getTime() > LAST_USED_REFRESH_MS;
  if (shouldTouch) {
    const touchToken = deps.touchToken ?? defaultTouchToken;
    void touchToken(row.id, new Date(nowMs)).catch((err: unknown) => {
      console.warn("[mcp] failed to update token lastUsedAt:", err);
    });
  }

  return { ok: true, ctx: { userId: row.userId, tokenId: row.id, readOnly: row.readOnly } };
}

export function jsonToolResult(data: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

export function errorToolResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

export function assertWritable(ctx: McpAuthContext): CallToolResult | null {
  return ctx.readOnly ? errorToolResult(READ_ONLY_ERROR) : null;
}

export function unwrapActionResult(result: { error?: string } | undefined): void {
  if (result?.error) throw new UserError(result.error);
}

function isPrismaInternalError(error: Error): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError ||
    error instanceof Prisma.PrismaClientValidationError ||
    error instanceof Prisma.PrismaClientUnknownRequestError
  );
}

export function formatToolError(error: unknown): string {
  if (error instanceof UserError) return error.message;
  if (error instanceof Error) {
    if (error.message === "Unauthorized") return "Missing or invalid API token.";
    if (!isPrismaInternalError(error) && error.message.length > 0 && error.message.length < 250) {
      return error.message;
    }
  }
  console.error("[mcp] tool execution error:", error);
  return "Something went wrong while executing this tool.";
}

/** Runs an MCP tool handler with read-only enforcement and consistent error formatting. */
export async function runTool<T>(
  ctx: McpAuthContext,
  options: { mutating?: boolean },
  fn: () => Promise<T>
): Promise<CallToolResult> {
  if (options.mutating) {
    const denied = assertWritable(ctx);
    if (denied) return denied;
  }
  try {
    return jsonToolResult(await fn());
  } catch (error) {
    return errorToolResult(formatToolError(error));
  }
}
