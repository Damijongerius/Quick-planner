import { test } from "node:test";
import assert from "node:assert/strict";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { generateToken, hashToken } from "../api/tokens";
import { Throttle } from "../mail/throttle";
import { UserError } from "../errors";
import {
  MCP_WWW_AUTHENTICATE,
  READ_ONLY_ERROR,
  assertWritable,
  authenticateMcpRequest,
  formatToolError,
  runTool,
  unwrapActionResult,
  type McpAuthContext,
  type TokenRecord,
} from "../mcp/auth";
import { createMcpServer, MCP_SERVER_NAME } from "../mcp/server";
import { buildMatchSnippet, extractMatchDetails } from "../mcp/toolsSearch";
import { buildBulkPatch } from "../mcp/toolsBulk";
import { decodeAttachmentBase64, formatAttachmentMarkdown } from "../mcp/toolsAttachments";
import { GET as mcpGet, DELETE as mcpDelete, POST as mcpPost } from "../../app/api/mcp/route";
import { buildMcpConfigs } from "../../components/integrations/McpSetupCard";

function makeReq(authHeader?: string): Request {
  const headers: Record<string, string> = {};
  if (authHeader !== undefined) headers.Authorization = authHeader;
  return new Request("https://planner.example.com/api/mcp", { method: "POST", headers });
}

test("authenticateMcpRequest rejects missing or malformed Bearer token with 401 and WWW-Authenticate", async () => {
  const missing = await authenticateMcpRequest(makeReq(), { findToken: async () => null });
  assert.equal(missing.ok, false);
  if (!missing.ok) {
    assert.equal(missing.response.status, 401);
    assert.equal(missing.response.headers.get("www-authenticate"), MCP_WWW_AUTHENTICATE);
  }

  const malformed = await authenticateMcpRequest(makeReq("Bearer not_a_qp_token"), {
    findToken: async () => null,
  });
  assert.equal(malformed.ok, false);
  if (!malformed.ok) {
    assert.equal(malformed.response.status, 401);
    assert.equal(malformed.response.headers.get("www-authenticate"), MCP_WWW_AUTHENTICATE);
  }
});

test("authenticateMcpRequest rejects unknown valid-format token with 401", async () => {
  const { token } = generateToken();
  const res = await authenticateMcpRequest(makeReq(`Bearer ${token}`), {
    findToken: async () => null,
  });
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.response.status, 401);
    assert.equal(res.response.headers.get("www-authenticate"), MCP_WWW_AUTHENTICATE);
  }
});

test("authenticateMcpRequest succeeds for valid token, updates stale lastUsedAt, and enforces rate limit", async () => {
  const { token, hash } = generateToken();
  const nowMs = 1_700_000_000_000;
  const touched: Array<{ id: string; at: Date }> = [];
  const throttle = new Throttle(2, 60_000);

  const staleRecord: TokenRecord = {
    id: "tok_1",
    userId: "user_1",
    readOnly: true,
    lastUsedAt: new Date(nowMs - 120_000),
  };

  const first = await authenticateMcpRequest(makeReq(`Bearer ${token}`), {
    findToken: async (h) => (h === hash ? staleRecord : null),
    touchToken: async (id, at) => {
      touched.push({ id, at });
    },
    throttle,
    now: () => nowMs,
  });

  assert.equal(first.ok, true);
  if (first.ok) {
    assert.deepEqual(first.ctx, { userId: "user_1", tokenId: "tok_1", readOnly: true });
  }
  assert.equal(touched.length, 1);
  assert.equal(touched[0].id, "tok_1");

  const recentRecord: TokenRecord = { ...staleRecord, lastUsedAt: new Date(nowMs - 5_000) };
  const second = await authenticateMcpRequest(makeReq(`Bearer ${token}`), {
    findToken: async (h) => (h === hashToken(token) ? recentRecord : null),
    touchToken: async (id, at) => {
      touched.push({ id, at });
    },
    throttle,
    now: () => nowMs,
  });
  assert.equal(second.ok, true);
  assert.equal(touched.length, 1); // not touched again within 60s

  const limited = await authenticateMcpRequest(makeReq(`Bearer ${token}`), {
    findToken: async (h) => (h === hash ? recentRecord : null),
    throttle,
    now: () => nowMs,
  });
  assert.equal(limited.ok, false);
  if (!limited.ok) {
    assert.equal(limited.response.status, 429);
    assert.equal(limited.response.headers.get("retry-after"), "30");
  }
});

test("read-only guard blocks mutating tools without invoking handler and allows read tools", async () => {
  const roCtx: McpAuthContext = { userId: "u1", tokenId: "t1", readOnly: true };
  const rwCtx: McpAuthContext = { userId: "u1", tokenId: "t2", readOnly: false };

  assert.ok(assertWritable(roCtx)?.isError);
  assert.equal(assertWritable(rwCtx), null);

  let called = false;
  const blocked = await runTool(roCtx, { mutating: true }, async () => {
    called = true;
    return { ok: true };
  });
  assert.equal(called, false);
  assert.equal(blocked.isError, true);
  assert.equal(blocked.content[0].type, "text");
  if (blocked.content[0].type === "text") {
    assert.equal(blocked.content[0].text, READ_ONLY_ERROR);
  }

  const readOk = await runTool(roCtx, {}, async () => ({ items: [1, 2] }));
  assert.equal(readOk.isError, undefined);
  if (readOk.content[0].type === "text") {
    assert.deepEqual(JSON.parse(readOk.content[0].text), { items: [1, 2] });
  }

  const writeOk = await runTool(rwCtx, { mutating: true }, async () => ({ created: true }));
  assert.equal(writeOk.isError, undefined);
});

test("error formatting and unwrapActionResult handle UserError and hide overly long internal errors", async () => {
  assert.throws(() => unwrapActionResult({ error: "Bad input" }), UserError);
  assert.doesNotThrow(() => unwrapActionResult({}));
  assert.equal(formatToolError(new UserError("Item not found.")), "Item not found.");
  assert.equal(formatToolError(new Error("Unauthorized")), "Missing or invalid API token.");
  assert.equal(
    formatToolError(new Error("x".repeat(300))),
    "Something went wrong while executing this tool."
  );

  const rwCtx: McpAuthContext = { userId: "u1", tokenId: "t2", readOnly: false };
  const failed = await runTool(rwCtx, { mutating: true }, async () => {
    unwrapActionResult({ error: "Circular dependency detected" });
    return {};
  });
  assert.equal(failed.isError, true);
  if (failed.content[0].type === "text") {
    assert.equal(failed.content[0].text, "Circular dependency detected");
  }
});

test("buildMcpConfigs generates valid JSON snippets with normalized endpoint and Bearer placeholder", () => {
  const cfg = buildMcpConfigs("https://planner.example.com///", "proj_123");
  assert.equal(cfg.endpoint, "https://planner.example.com/api/mcp");
  assert.equal(cfg.schemaResourceUri, "quickplanner://projects/proj_123/schema");

  const claude = JSON.parse(cfg.claudeDesktop);
  assert.equal(claude.mcpServers["quick-planner"].type, "streamable-http");
  assert.equal(claude.mcpServers["quick-planner"].url, "https://planner.example.com/api/mcp");
  assert.equal(claude.mcpServers["quick-planner"].headers.Authorization, "Bearer qp_YOUR_TOKEN");

  const cursor = JSON.parse(cfg.cursor);
  assert.equal(cursor.mcpServers["quick-planner"].url, "https://planner.example.com/api/mcp");
  assert.equal(cursor.mcpServers["quick-planner"].headers.Authorization, "Bearer qp_YOUR_TOKEN");

  const generic = JSON.parse(cfg.generic);
  assert.equal(generic.transport, "streamable-http");
  assert.equal(generic.resources.projectSchema, "quickplanner://projects/proj_123/schema");
});

test("stateless WebStandardStreamableHTTPServerTransport handles initialize and read-only tool guard over HTTP", async () => {
  const roCtx: McpAuthContext = { userId: "u1", tokenId: "t1", readOnly: true };

  async function sendRpc(payload: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
    const server = new McpServer({ name: "quick-planner-test", version: "1.0.0" });
    server.registerTool("demo_mutate", { description: "Mutates" }, () =>
      runTool(roCtx, { mutating: true }, async () => ({ mutated: true }))
    );
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
      const req = new Request("https://planner.example.com/api/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify(payload),
      });
      const res = await transport.handleRequest(req);
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    } finally {
      await server.close();
    }
  }

  const init = await sendRpc({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test-client", version: "1.0.0" },
    },
  });
  assert.equal(init.status, 200);
  const initResult = init.body.result as { serverInfo: { name: string } };
  assert.equal(initResult.serverInfo.name, "quick-planner-test");

  const call = await sendRpc({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "demo_mutate", arguments: {} },
  });
  assert.equal(call.status, 200);
  const toolResult = call.body.result as { isError?: boolean; content: Array<{ text: string }> };
  assert.equal(toolResult.isError, true);
  assert.equal(toolResult.content[0].text, READ_ONLY_ERROR);
});

async function callRealMcpServer(
  ctx: McpAuthContext,
  payload: unknown
): Promise<{ status: number; body: Record<string, unknown> }> {
  const server = createMcpServer(ctx);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    const req = new Request("https://planner.example.com/api/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(payload),
    });
    const res = await transport.handleRequest(req);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  } finally {
    await server.close();
  }
}

test("real createMcpServer registers all 32 tools, 4 prompts, and resource templates over Streamable HTTP", async () => {
  const ctx: McpAuthContext = { userId: "u1", tokenId: "t1", readOnly: true };

  const init = await callRealMcpServer(ctx, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "integration-test", version: "1.0.0" },
    },
  });
  assert.equal(init.status, 200);
  const initRes = init.body.result as { serverInfo: { name: string } };
  assert.equal(initRes.serverInfo.name, MCP_SERVER_NAME);

  const toolsRes = await callRealMcpServer(ctx, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  assert.equal(toolsRes.status, 200);
  const tools = (toolsRes.body.result as { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> }).tools;
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, [
    "add_comment",
    "add_dependency",
    "add_field_definition",
    "allow_relation",
    "archive_item",
    "bulk_update_items",
    "create_item",
    "create_milestone",
    "create_node_type",
    "create_project",
    "create_sprint",
    "delete_field_definition",
    "delete_item",
    "delete_node_type",
    "delete_sprint",
    "disallow_relation",
    "get_item",
    "get_project",
    "list_attachments",
    "list_comments",
    "list_items",
    "list_milestones",
    "list_projects",
    "list_sprints",
    "remove_dependency",
    "search_items",
    "set_parent",
    "update_item",
    "update_node_type",
    "update_project",
    "update_sprint",
    "upload_attachment",
  ]);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, "object", `Tool ${tool.name} should expose an object schema`);
  }

  const templatesRes = await callRealMcpServer(ctx, {
    jsonrpc: "2.0",
    id: 3,
    method: "resources/templates/list",
    params: {},
  });
  assert.equal(templatesRes.status, 200);
  const templates = (templatesRes.body.result as { resourceTemplates: Array<{ uriTemplate: string }> })
    .resourceTemplates;
  assert.ok(templates.some((t) => t.uriTemplate === "quickplanner://projects/{projectId}/schema"));
});

test("real createMcpServer lists all 4 workflow prompts and returns valid messages on prompts/get", async () => {
  const ctx: McpAuthContext = { userId: "u1", tokenId: "t1", readOnly: true };

  const listRes = await callRealMcpServer(ctx, {
    jsonrpc: "2.0",
    id: "prompts-list",
    method: "prompts/list",
    params: {},
  });
  assert.equal(listRes.status, 200);
  const prompts = (listRes.body.result as { prompts: Array<{ name: string }> }).prompts;
  assert.deepEqual(
    prompts.map((p) => p.name).sort(),
    ["plan_sprint", "scaffold_project", "sprint_standup", "triage_backlog"]
  );

  const promptCalls: Array<{ name: string; arguments: Record<string, string>; expectedSnippet: string }> = [
    {
      name: "sprint_standup",
      arguments: { projectId: "proj_alpha" },
      expectedSnippet: "quickplanner://projects/proj_alpha/schema",
    },
    {
      name: "plan_sprint",
      arguments: { projectId: "proj_alpha", sprintName: "Sprint 12", capacity: "34 points" },
      expectedSnippet: "bulk_update_items",
    },
    {
      name: "triage_backlog",
      arguments: { projectId: "proj_alpha" },
      expectedSnippet: "Unestimated",
    },
    {
      name: "scaffold_project",
      arguments: { goal: "Launch mobile app v2", projectName: "Mobile V2" },
      expectedSnippet: "create_node_type",
    },
  ];

  for (const call of promptCalls) {
    const res = await callRealMcpServer(ctx, {
      jsonrpc: "2.0",
      id: `prompt-${call.name}`,
      method: "prompts/get",
      params: { name: call.name, arguments: call.arguments },
    });
    assert.equal(res.status, 200, `${call.name} should return HTTP 200`);
    const result = res.body.result as {
      description?: string;
      messages: Array<{ role: string; content: { type: string; text: string } }>;
    };
    assert.ok(result.messages.length >= 1, `${call.name} should return at least one message`);
    assert.equal(result.messages[0].role, "user");
    assert.equal(result.messages[0].content.type, "text");
    assert.ok(
      result.messages[0].content.text.includes(call.expectedSnippet),
      `${call.name} message should include "${call.expectedSnippet}"`
    );
  }
});

test("real createMcpServer blocks every mutating tool for read-only tokens and rejects invalid input", async () => {
  const roCtx: McpAuthContext = { userId: "u1", tokenId: "t1", readOnly: true };

  const mutatingCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [
    { name: "create_project", arguments: { name: "Demo" } },
    { name: "update_project", arguments: { projectId: "p1", name: "Renamed" } },
    { name: "create_item", arguments: { projectId: "p1", title: "Task A", typeName: "Task" } },
    { name: "update_item", arguments: { projectId: "p1", itemId: "n1", title: "Task B" } },
    { name: "archive_item", arguments: { projectId: "p1", itemId: "n1", archived: true } },
    { name: "delete_item", arguments: { projectId: "p1", itemId: "n1" } },
    { name: "bulk_update_items", arguments: { projectId: "p1", itemIds: ["n1", "n2"], status: "DONE" } },
    { name: "create_sprint", arguments: { projectId: "p1", name: "Sprint 1" } },
    { name: "update_sprint", arguments: { projectId: "p1", sprintId: "s1", name: "Sprint 2" } },
    { name: "delete_sprint", arguments: { projectId: "p1", sprintId: "s1" } },
    { name: "create_milestone", arguments: { projectId: "p1", name: "Launch", date: "2026-07-01" } },
    { name: "set_parent", arguments: { projectId: "p1", itemId: "n1", parentId: null } },
    { name: "add_dependency", arguments: { projectId: "p1", blockedItemId: "n1", blockingItemId: "n2" } },
    { name: "remove_dependency", arguments: { projectId: "p1", dependencyId: "d1" } },
    { name: "add_comment", arguments: { projectId: "p1", itemId: "n1", body: "Hello" } },
    { name: "create_node_type", arguments: { projectId: "p1", name: "Bug", color: "#ef4444" } },
    { name: "update_node_type", arguments: { projectId: "p1", nodeTypeId: "nt1", name: "Defect" } },
    { name: "delete_node_type", arguments: { projectId: "p1", nodeTypeId: "nt1" } },
    {
      name: "add_field_definition",
      arguments: { projectId: "p1", nodeTypeId: "nt1", name: "Severity", type: "SELECT", options: ["High", "Low"] },
    },
    { name: "delete_field_definition", arguments: { projectId: "p1", fieldId: "f1" } },
    { name: "allow_relation", arguments: { projectId: "p1", parentNodeTypeId: "nt1", childNodeTypeId: "nt2" } },
    { name: "disallow_relation", arguments: { projectId: "p1", parentNodeTypeId: "nt1", childNodeTypeId: "nt2" } },
    {
      name: "upload_attachment",
      arguments: {
        projectId: "p1",
        filename: "diagram.png",
        contentBase64: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]).toString("base64"),
      },
    },
  ];

  for (const call of mutatingCalls) {
    const res = await callRealMcpServer(roCtx, {
      jsonrpc: "2.0",
      id: call.name,
      method: "tools/call",
      params: call,
    });
    assert.equal(res.status, 200, `${call.name} should return JSON-RPC 200`);
    const result = res.body.result as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(result.isError, true, `${call.name} must fail for read-only token`);
    assert.equal(result.content[0].text, READ_ONLY_ERROR);
  }

  const invalidRes = await callRealMcpServer(roCtx, {
    jsonrpc: "2.0",
    id: "bad-args",
    method: "tools/call",
    params: { name: "create_item", arguments: { projectId: "", title: "" } },
  });
  assert.equal(invalidRes.status, 200);
  const hasValidationError =
    Boolean(invalidRes.body.error) || Boolean((invalidRes.body.result as { isError?: boolean } | undefined)?.isError);
  assert.equal(hasValidationError, true);

  const invalidBulkRes = await callRealMcpServer(roCtx, {
    jsonrpc: "2.0",
    id: "bad-bulk-args",
    method: "tools/call",
    params: { name: "bulk_update_items", arguments: { projectId: "p1", itemIds: [], status: "DONE" } },
  });
  assert.equal(invalidBulkRes.status, 200);
  const hasBulkValidationError =
    Boolean(invalidBulkRes.body.error) ||
    Boolean((invalidBulkRes.body.result as { isError?: boolean } | undefined)?.isError);
  assert.equal(hasBulkValidationError, true);
});

test("search snippet and match extraction helpers identify matched fields and center snippets", () => {
  const longText = `${"alpha ".repeat(20)}Payment gateway timeout under load${" omega".repeat(20)}`;
  const snippet = buildMatchSnippet(longText, "gateway", 20);
  assert.ok(snippet.startsWith("…"));
  assert.ok(snippet.endsWith("…"));
  assert.ok(snippet.toLowerCase().includes("gateway"));

  const multi = extractMatchDetails(
    {
      title: "Fix gateway retry",
      description: "Observed gateway timeouts in staging.",
      comments: [{ body: "Confirmed gateway fix locally" }],
    },
    "GATEWAY"
  );
  assert.deepEqual(multi.matchedIn, ["title", "description", "comment"]);
  assert.ok(multi.snippet.includes("staging"));

  const commentOnly = extractMatchDetails(
    {
      title: "Unrelated title",
      description: null,
      comments: [{ body: "Root cause is Redis eviction policy" }],
    },
    "redis"
  );
  assert.deepEqual(commentOnly.matchedIn, ["comment"]);
  assert.ok(commentOnly.snippet.includes("Redis"));
});

test("buildBulkPatch maps fields, resolves 'me', and rejects empty patches", () => {
  const patch = buildBulkPatch(
    { projectId: "p1", itemIds: ["n1"], status: "IN_PROGRESS", assigneeId: "me", sprintId: null, archived: false },
    "user_42"
  );
  assert.deepEqual(patch, {
    status: "IN_PROGRESS",
    assigneeId: "user_42",
    sprintId: null,
    isArchived: false,
  });

  assert.throws(
    () => buildBulkPatch({ projectId: "p1", itemIds: ["n1"] }, "user_42"),
    UserError
  );
});

test("/api/mcp route handlers reject unauthenticated POST, GET, and DELETE requests with 401", async () => {
  for (const [method, handler] of [
    ["POST", mcpPost],
    ["GET", mcpGet],
    ["DELETE", mcpDelete],
  ] as const) {
    const res = await handler(new Request("https://planner.example.com/api/mcp", { method }));
    assert.equal(res.status, 401, `${method} /api/mcp should require auth`);
    assert.equal(res.headers.get("www-authenticate"), MCP_WWW_AUTHENTICATE);
  }
});

test("decodeAttachmentBase64 decodes valid payloads, strips data URIs/whitespace, and rejects invalid or oversized input", () => {
  const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const b64 = Buffer.from(pngHeader).toString("base64");

  assert.deepEqual(decodeAttachmentBase64(b64), pngHeader);
  assert.deepEqual(decodeAttachmentBase64(`data:image/png;base64, ${b64.slice(0, 4)}\n${b64.slice(4)}`), pngHeader);

  assert.throws(() => decodeAttachmentBase64(""), UserError);
  assert.throws(() => decodeAttachmentBase64("   "), UserError);
  assert.throws(() => decodeAttachmentBase64("not-valid-base64!!!"), UserError);
  assert.throws(() => decodeAttachmentBase64("abc"), UserError);
  assert.throws(() => decodeAttachmentBase64("data:text/plain,hello"), UserError);

  // Enforce max byte size limit cleanly without accepting oversized payloads.
  const tenBytesB64 = Buffer.alloc(10, 0x41).toString("base64");
  assert.equal(decodeAttachmentBase64(tenBytesB64, 10).byteLength, 10);
  assert.throws(() => decodeAttachmentBase64(tenBytesB64, 9), UserError);
});

test("formatAttachmentMarkdown renders image vs document markdown and escapes brackets", () => {
  assert.equal(
    formatAttachmentMarkdown("arch[v1].png", "/api/projects/p1/attachments/a1", "image/png"),
    "![arch_v1_.png](/api/projects/p1/attachments/a1)"
  );
  assert.equal(
    formatAttachmentMarkdown("spec.pdf", "/api/projects/p1/attachments/a2", "application/pdf"),
    "[spec.pdf](/api/projects/p1/attachments/a2)"
  );
});
