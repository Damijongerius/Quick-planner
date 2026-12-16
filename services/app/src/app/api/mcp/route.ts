import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { runAsUser } from "@/lib/actions/context";
import { authenticateMcpRequest, mcpErrorResponse } from "@/lib/mcp/auth";
import { createMcpServer } from "@/lib/mcp/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Stateless Streamable HTTP MCP endpoint. Every request is authenticated via Bearer qp_... token. */
export async function POST(req: Request): Promise<Response> {
  const auth = await authenticateMcpRequest(req);
  if (!auth.ok) return auth.response;

  return runAsUser(
    auth.ctx.userId,
    async () => {
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      const server = createMcpServer(auth.ctx);
      await server.connect(transport);
      try {
        return await transport.handleRequest(req);
      } finally {
        await server.close();
      }
    },
    { readOnly: auth.ctx.readOnly }
  );
}

/** Stateless mode does not maintain persistent server-initiated GET SSE streams. */
export async function GET(req: Request): Promise<Response> {
  const auth = await authenticateMcpRequest(req);
  if (!auth.ok) return auth.response;
  return mcpErrorResponse(
    405,
    -32000,
    "Method Not Allowed: this MCP server runs in stateless Streamable HTTP mode. Use POST.",
    { Allow: "POST, DELETE" }
  );
}

/** Stateless mode has no server-side sessions to tear down; acknowledge cleanly. */
export async function DELETE(req: Request): Promise<Response> {
  const auth = await authenticateMcpRequest(req);
  if (!auth.ok) return auth.response;
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}
