import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { McpAuthContext } from "./auth";
import { registerProjectTools } from "./toolsProjects";
import { registerNodeTools } from "./toolsNodes";
import { registerSprintTools } from "./toolsSprints";
import { registerLinkTools } from "./toolsLinks";
import { registerCommentTools } from "./toolsComments";
import { registerSearchTools } from "./toolsSearch";
import { registerBulkTools } from "./toolsBulk";
import { registerNodeTypeTools } from "./toolsNodeTypes";
import { registerAttachmentTools } from "./toolsAttachments";
import { registerResources } from "./resources";
import { registerPrompts } from "./prompts";

export const MCP_SERVER_NAME = "quick-planner";
export const MCP_SERVER_VERSION = "2.0.0";

/** Creates a stateless per-request McpServer configured with all Quick Planner tools, resources, and prompts. */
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
  registerSearchTools(server, ctx);
  registerBulkTools(server, ctx);
  registerNodeTypeTools(server, ctx);
  registerAttachmentTools(server, ctx);
  registerResources(server);
  registerPrompts(server);

  return server;
}
