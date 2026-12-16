import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { McpAuthContext } from "./auth";
import { registerProjectTools } from "./toolsProjects";
import { registerNodeTools } from "./toolsNodes";
import { registerSprintTools } from "./toolsSprints";
import { registerLinkTools } from "./toolsLinks";
import { registerCommentTools } from "./toolsComments";
import { registerResources } from "./resources";

export const MCP_SERVER_NAME = "quick-planner";
export const MCP_SERVER_VERSION = "1.0.0";

/** Creates a stateless per-request McpServer configured with all Quick Planner tools and resources. */
export function createMcpServer(ctx: McpAuthContext): McpServer {
  const server = new McpServer({
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
  });

  registerProjectTools(server, ctx);
  registerNodeTools(server, ctx);
  registerSprintTools(server, ctx);
  registerLinkTools(server, ctx);
  registerCommentTools(server, ctx);
  registerResources(server);

  return server;
}
