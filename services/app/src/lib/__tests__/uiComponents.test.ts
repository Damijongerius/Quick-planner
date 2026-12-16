import { test } from "node:test";
import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Node, Project } from "../types";

// Ignore CSS side-effect imports when rendering React components in Node's test runner (Node 20/22/24).
const req = createRequire(import.meta.url);
req.extensions[".css"] = () => undefined;

type HookApi = {
  registerHooks?: (hooks: {
    load: (url: string, context: unknown, nextLoad: (u: string, c: unknown) => unknown) => unknown;
  }) => void;
};
(Module as unknown as HookApi).registerHooks?.({
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) return { format: "module", source: "export {};", shortCircuit: true };
    return nextLoad(url, context);
  },
});

const SAMPLE_NODE: Node = {
  id: "node_1",
  title: "Write API Docs",
  description: "Document endpoints.",
  status: "IN_PROGRESS",
  content: {},
  nodeTypeId: "nt_1",
  type: { id: "nt_1", name: "Task", userId: "u1", projectId: "proj_1", isSprintEligible: true },
  obsidianPath: "alpha/Items/Write API Docs",
  createdAt: "2026-06-01T00:00:00.000Z",
  updatedAt: "2026-06-02T00:00:00.000Z",
};

const BASE_PROJECT: Project = {
  id: "proj_1",
  name: "Launch Rocket",
  userId: "u1",
  isArchived: false,
  createdAt: "2026-06-01T00:00:00.000Z",
  updatedAt: "2026-06-02T00:00:00.000Z",
  _count: { nodes: 12, sprints: 2, members: 1 },
};

test("MarkdownView renders GFM tables, checkboxes, mentions, safe links, images, and strips javascript: URLs", async () => {
  const { MarkdownView } = await import("../../components/markdown/MarkdownView");
  const md = [
    "## Release Plan",
    "",
    "Ping [@Alex Rivera](user:user-1) and check [Spec](https://example.com/spec.pdf) and [Bad](javascript:alert(1)).",
    "",
    "- [ ] Draft notes",
    "- [x] Ship MCP",
    "",
    "| Col A | Col B |",
    "| ----- | ----- |",
    "| 1     | 2     |",
    "",
    "![Wireframe](/api/projects/proj_1/attachments/att_1)",
  ].join("\n");

  const html = renderToStaticMarkup(React.createElement(MarkdownView, { content: md }));
  assert.match(html, /<h2>Release Plan<\/h2>/);
  assert.match(html, /@Alex Rivera/);
  assert.match(html, /href="https:\/\/example\.com\/spec\.pdf"/);
  assert.doesNotMatch(html, /javascript:/i);
  assert.match(html, /<table>/);
  assert.match(html, /type="checkbox"/);
  assert.match(html, /src="\/api\/projects\/proj_1\/attachments\/att_1"/);

  const emptyHtml = renderToStaticMarkup(React.createElement(MarkdownView, { content: "   ", emptyText: "No notes yet." }));
  assert.match(emptyHtml, /No notes yet\./);
});

test("McpSetupCard renders endpoint URL and client configuration snippet", async () => {
  const { McpSetupCard } = await import("../../components/integrations/McpSetupCard");
  const html = renderToStaticMarkup(
    React.createElement(McpSetupCard, { baseUrl: "https://planner.example.com", projectId: "proj_1" })
  );
  assert.match(html, /https:\/\/planner\.example\.com\/api\/mcp/);
  assert.match(html, /Bearer qp_YOUR_TOKEN/);
  assert.match(html, /Claude Desktop/);
  assert.match(html, /Cursor/);
});

test("ObsidianNodeLink renders obsidian://open and obsidian://new links when vault is set, or setup link otherwise", async () => {
  const { ObsidianNodeLink } = await import("../../components/obsidian/ObsidianNodeLink");
  const linkedHtml = renderToStaticMarkup(
    React.createElement(ObsidianNodeLink, {
      projectId: "proj_1",
      projectName: "Launch Rocket",
      node: SAMPLE_NODE,
      vaultName: "Work Vault",
    })
  );
  assert.match(linkedHtml, /obsidian:\/\/open\?vault=Work%20Vault/);
  assert.match(linkedHtml, /obsidian:\/\/new\?vault=Work%20Vault/);
  assert.match(linkedHtml, /Open in Obsidian/);

  const unlinkedHtml = renderToStaticMarkup(
    React.createElement(ObsidianNodeLink, {
      projectId: "proj_1",
      projectName: "Launch Rocket",
      node: SAMPLE_NODE,
      vaultName: null,
    })
  );
  assert.match(unlinkedHtml, /\/project\/proj_1\/settings\/integrations/);
});

test("ProjectCard renders custom uploaded icon, cover banner, emoji icon, and archived badge", async () => {
  const { ProjectCard } = await import("../../components/projects/ProjectCard");
  const withUploads = renderToStaticMarkup(
    React.createElement(ProjectCard, {
      project: {
        ...BASE_PROJECT,
        iconAttachmentId: "att_icon_1",
        coverAttachmentId: "att_cover_1",
        accentColor: "#2563eb",
      },
    })
  );
  assert.match(withUploads, /\/api\/projects\/proj_1\/attachments\/att_icon_1/);
  assert.match(withUploads, /\/api\/projects\/proj_1\/attachments\/att_cover_1/);
  assert.match(withUploads, /Launch Rocket/);
  assert.match(withUploads, /12 items/);

  const withEmojiArchived = renderToStaticMarkup(
    React.createElement(ProjectCard, {
      project: { ...BASE_PROJECT, icon: "🚀", isArchived: true },
      isArchived: true,
    })
  );
  assert.match(withEmojiArchived, /🚀/);
  assert.match(withEmojiArchived, /Archived/);
});
