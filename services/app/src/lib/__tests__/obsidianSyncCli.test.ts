import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const CLI_PATH = path.resolve(process.cwd(), "../../tools/obsidian-sync/sync.mjs");
const TEST_TOKEN = "qp_test_token_0123456789abcdef0123456789";

interface MockItem {
  id: string;
  projectId: string;
  title: string;
  description: string | null;
  type: { id: string; name: string };
  status: string;
  archived: boolean;
  sprintId: string | null;
  assignee: { id: string; name: string; email: string } | null;
  startDate: string | null;
  endDate: string | null;
  fields: Record<string, unknown>;
  obsidianPath: string | null;
  updatedAt: string;
  url: string;
}

interface MockAttachment {
  id: string;
  nodeId: string | null;
  filename: string;
  mimeType: string;
  kind: string;
  bytes: Uint8Array;
  createdAt: string;
}

interface MockServerHandle {
  baseUrl: string;
  items: Map<string, MockItem>;
  requests: Array<{ method: string; url: string }>;
  close: () => Promise<void>;
}

function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.from(c)));
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

function tryHandleAttachmentRoute(
  method: string,
  pathname: string,
  attachments: Map<string, MockAttachment> | null,
  res: http.ServerResponse
): boolean {
  if (!attachments) return false;
  if (method === "GET" && pathname === "/api/v1/projects/proj_1/attachments") {
    const list = [...attachments.values()].map((att) => ({
      id: att.id,
      nodeId: att.nodeId,
      filename: att.filename,
      mimeType: att.mimeType,
      sizeBytes: att.bytes.byteLength,
      kind: att.kind,
      url: `/api/projects/proj_1/attachments/${att.id}`,
      createdAt: att.createdAt,
    }));
    sendJson(res, 200, { attachments: list });
    return true;
  }
  const attMatch = /^\/api\/v1\/projects\/proj_1\/attachments\/([^/]+)$/.exec(pathname);
  if (method === "GET" && attMatch) {
    const found = attachments.get(attMatch[1]);
    if (!found) {
      sendJson(res, 404, { error: { code: "not_found", message: "Attachment not found" } });
      return true;
    }
    res.writeHead(200, {
      "Content-Type": found.mimeType,
      "Content-Length": String(found.bytes.byteLength),
    });
    res.end(Buffer.from(found.bytes));
    return true;
  }
  return false;
}

async function startMockApi(
  initialItems: MockItem[],
  initialAttachments?: MockAttachment[]
): Promise<MockServerHandle> {
  const items = new Map(initialItems.map((i) => [i.id, { ...i }]));
  const attachments = initialAttachments ? new Map(initialAttachments.map((a) => [a.id, { ...a }])) : null;
  const requests: Array<{ method: string; url: string }> = [];
  let seq = 100;

  const server = http.createServer(async (req, res) => {
    const method = req.method || "GET";
    const url = req.url || "/";
    requests.push({ method, url });

    if (req.headers.authorization !== `Bearer ${TEST_TOKEN}`) {
      return sendJson(res, 401, { error: { code: "unauthorized", message: "Bad token" } });
    }

    const parsed = new URL(url, "http://127.0.0.1");
    if (tryHandleAttachmentRoute(method, parsed.pathname, attachments, res)) {
      return;
    }
    if (method === "GET" && parsed.pathname === "/api/v1/projects/proj_1") {
      return sendJson(res, 200, {
        id: "proj_1",
        name: "Alpha Project",
        types: [{ id: "type_task", name: "Task" }],
        sprints: [{ id: "spr_1", name: "Sprint 1", status: "ACTIVE" }],
      });
    }

    if (method === "GET" && parsed.pathname === "/api/v1/projects/proj_1/items") {
      return sendJson(res, 200, { items: [...items.values()], nextCursor: null });
    }

    if (method === "POST" && parsed.pathname === "/api/v1/projects/proj_1/items") {
      const body = await readBody(req);
      const id = `item_${++seq}`;
      const created: MockItem = {
        id,
        projectId: "proj_1",
        title: String(body.title ?? "Untitled"),
        description: typeof body.description === "string" ? body.description : null,
        type: { id: "type_task", name: String(body.type ?? "Task") },
        status: String(body.status ?? "TODO"),
        archived: Boolean(body.archived),
        sprintId: typeof body.sprintId === "string" ? body.sprintId : null,
        assignee: null,
        startDate: typeof body.startDate === "string" ? body.startDate : null,
        endDate: typeof body.endDate === "string" ? body.endDate : null,
        fields: (body.fields as Record<string, unknown>) ?? {},
        obsidianPath: typeof body.obsidianPath === "string" ? body.obsidianPath : null,
        updatedAt: new Date(Date.now() + seq * 1000).toISOString(),
        url: `http://planner.local/project/proj_1/backlog?nodeId=${id}`,
      };
      items.set(id, created);
      return sendJson(res, 201, created);
    }

    const patchMatch = /^\/api\/v1\/projects\/proj_1\/items\/([^/]+)$/.exec(parsed.pathname);
    if (method === "PATCH" && patchMatch) {
      const target = items.get(patchMatch[1]);
      if (!target) return sendJson(res, 404, { error: { code: "not_found", message: "Not found" } });
      const body = await readBody(req);
      if (typeof body.title === "string") target.title = body.title;
      if (typeof body.description === "string") target.description = body.description;
      if (typeof body.status === "string") target.status = body.status;
      if (typeof body.obsidianPath === "string") target.obsidianPath = body.obsidianPath;
      target.updatedAt = new Date(Date.now() + ++seq * 1000).toISOString();
      return sendJson(res, 200, target);
    }

    return sendJson(res, 404, { error: { code: "not_found", message: "Unknown route" } });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    items,
    requests,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

async function runCli(args: string[], env: Record<string, string> = {}) {
  return execFileAsync(process.execPath, [CLI_PATH, ...args], {
    env: { ...process.env, QP_API_TOKEN: TEST_TOKEN, ...env },
  });
}

function makeSeedItem(id: string, title: string, description: string, updatedAt: string): MockItem {
  return {
    id,
    projectId: "proj_1",
    title,
    description,
    type: { id: "type_task", name: "Task" },
    status: "TODO",
    archived: false,
    sprintId: "spr_1",
    assignee: { id: "u1", name: "Alex", email: "alex@example.com" },
    startDate: "2026-06-01",
    endDate: "2026-06-05",
    fields: { Points: 3 },
    obsidianPath: null,
    updatedAt,
    url: `http://planner.local/project/proj_1/backlog?nodeId=${id}`,
  };
}

test("obsidian-sync CLI: init, dry-run pull, pull, and push (create + update)", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "qp-sync-cli-"));
  const api = await startMockApi([makeSeedItem("item_1", "Ship MCP", "Expose `/api/mcp`.", "2026-06-01T10:00:00.000Z")]);

  try {
    await assert.rejects(() => runCli(["init", "--url", "ftp://bad.host", "--project", "proj_1", "--dir", dir]));

    await runCli(["init", "--url", api.baseUrl, "--project", "proj_1", "--dir", dir]);
    const cfg = JSON.parse(await fs.readFile(path.join(dir, ".qp-sync.json"), "utf8")) as { url: string; projectId: string };
    assert.equal(cfg.url, api.baseUrl);
    assert.equal(cfg.projectId, "proj_1");

    const dry = await runCli(["pull", "--dir", dir, "--dry-run"]);
    assert.match(dry.stdout, /\[dry-run\] PULL/);
    await assert.rejects(() => fs.stat(path.join(dir, "Items", "Ship MCP.md")));

    const pulled = await runCli(["pull", "--dir", dir]);
    assert.match(pulled.stdout, /1 note\(s\) updated/);
    const pulledMd = await fs.readFile(path.join(dir, "Items", "Ship MCP.md"), "utf8");
    assert.match(pulledMd, /qp_id: item_1/);
    assert.match(pulledMd, /# Ship MCP/);

    // Edit existing note and add a brand-new local note
    await fs.writeFile(
      path.join(dir, "Items", "Ship MCP.md"),
      pulledMd.replace("status: TODO", "status: DONE").replace("Expose `/api/mcp`.", "MCP is live."),
      "utf8"
    );
    await fs.writeFile(
      path.join(dir, "Items", "New Obsidian Idea.md"),
      "---\ntype: Task\nstatus: IN_PROGRESS\n---\n\n# New Obsidian Idea\n\nCreated in vault.\n",
      "utf8"
    );

    const pushed = await runCli(["push", "--dir", dir]);
    assert.match(pushed.stdout, /1 created, 1 updated/);
    assert.equal(api.items.get("item_1")?.status, "DONE");
    assert.equal(api.items.get("item_1")?.description, "MCP is live.");

    const createdNote = await fs.readFile(path.join(dir, "Items", "New Obsidian Idea.md"), "utf8");
    assert.match(createdNote, /qp_id: item_101/);
    assert.equal(api.items.get("item_101")?.title, "New Obsidian Idea");
  } finally {
    await api.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("obsidian-sync CLI: two-way sync pulls remote changes, pushes local changes, and flags conflicts", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "qp-sync-twoway-"));
  const api = await startMockApi([
    makeSeedItem("item_a", "Remote Edits Me", "Original A", "2026-06-01T10:00:00.000Z"),
    makeSeedItem("item_b", "Local Edits Me", "Original B", "2026-06-01T10:00:00.000Z"),
    makeSeedItem("item_c", "Conflict Item", "Original C", "2026-06-01T10:00:00.000Z"),
  ]);

  try {
    await runCli(["init", "--url", api.baseUrl, "--project", "proj_1", "--dir", dir]);
    await runCli(["sync", "--dir", dir]);

    // 1. Remote-only edit on item_a
    const itemA = api.items.get("item_a");
    assert.ok(itemA);
    itemA.description = "Updated on server";
    itemA.updatedAt = "2026-06-02T12:00:00.000Z";

    // 2. Local-only edit on item_b
    const pathB = path.join(dir, "Items", "Local Edits Me.md");
    const rawB = await fs.readFile(pathB, "utf8");
    await fs.writeFile(pathB, rawB.replace("Original B", "Updated locally"), "utf8");

    // 3. Simultaneous remote + local edit on item_c -> must be flagged as CONFLICT without overwriting
    const itemC = api.items.get("item_c");
    assert.ok(itemC);
    itemC.description = "Server conflict edit";
    itemC.updatedAt = "2026-06-02T13:00:00.000Z";
    const pathC = path.join(dir, "Items", "Conflict Item.md");
    const rawC = await fs.readFile(pathC, "utf8");
    await fs.writeFile(pathC, rawC.replace("Original C", "Local conflict edit"), "utf8");

    const res = await runCli(["sync", "--dir", dir]);
    assert.match(res.stdout, /1 pulled, 1 pushed, 0 created, 1 conflict\(s\)/);
    assert.match(res.stderr, /CONFLICT:.*item_c/);

    const afterA = await fs.readFile(path.join(dir, "Items", "Remote Edits Me.md"), "utf8");
    assert.match(afterA, /Updated on server/);
    assert.equal(api.items.get("item_b")?.description, "Updated locally");

    // Conflict left untouched on both sides
    const afterC = await fs.readFile(pathC, "utf8");
    assert.match(afterC, /Local conflict edit/);
    assert.equal(api.items.get("item_c")?.description, "Server conflict edit");
  } finally {
    await api.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("obsidian-sync CLI: downloads attachments into Attachments/, rewrites links on pull/sync, and restores planner URLs on push", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "qp-sync-attachments-"));
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a]);
  const extraPdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a]);

  const api = await startMockApi(
    [
      makeSeedItem(
        "item_1",
        "Architecture Review",
        [
          "Diagram below:",
          "![Architecture](/api/projects/proj_1/attachments/att_img)",
          "Spec link: [📄 Spec](/api/projects/proj_1/attachments/att_pdf)",
        ].join("\n\n"),
        "2026-06-01T10:00:00.000Z"
      ),
    ],
    [
      {
        id: "att_img",
        nodeId: "item_1",
        filename: "diagram.png",
        mimeType: "image/png",
        kind: "INLINE",
        bytes: pngBytes,
        createdAt: "2026-06-01T09:00:00.000Z",
      },
      {
        id: "att_pdf",
        nodeId: "item_1",
        filename: "spec.pdf",
        mimeType: "application/pdf",
        kind: "INLINE",
        bytes: pdfBytes,
        createdAt: "2026-06-01T09:05:00.000Z",
      },
      {
        id: "att_extra",
        nodeId: "item_1",
        filename: "report.pdf",
        mimeType: "application/pdf",
        kind: "ATTACHMENT",
        bytes: extraPdfBytes,
        createdAt: "2026-06-01T09:10:00.000Z",
      },
    ]
  );

  try {
    await runCli(["init", "--url", api.baseUrl, "--project", "proj_1", "--dir", dir]);

    const pullRes = await runCli(["pull", "--dir", dir]);
    assert.match(pullRes.stdout, /3 attachment\(s\) downloaded/);

    const downloadedPng = await fs.readFile(path.join(dir, "Attachments", "diagram.png"));
    const downloadedPdf = await fs.readFile(path.join(dir, "Attachments", "spec.pdf"));
    const downloadedExtra = await fs.readFile(path.join(dir, "Attachments", "report.pdf"));
    assert.deepEqual(new Uint8Array(downloadedPng), pngBytes);
    assert.deepEqual(new Uint8Array(downloadedPdf), pdfBytes);
    assert.deepEqual(new Uint8Array(downloadedExtra), extraPdfBytes);

    const state = JSON.parse(await fs.readFile(path.join(dir, ".qp-sync-state.json"), "utf8")) as {
      attachments: Record<string, { filename: string; mimeType: string }>;
    };
    assert.deepEqual(state.attachments.att_img, { filename: "diagram.png", mimeType: "image/png" });
    assert.deepEqual(state.attachments.att_pdf, { filename: "spec.pdf", mimeType: "application/pdf" });
    assert.deepEqual(state.attachments.att_extra, { filename: "report.pdf", mimeType: "application/pdf" });

    const notePath = path.join(dir, "Items", "Architecture Review.md");
    const pulledNote = await fs.readFile(notePath, "utf8");
    assert.match(pulledNote, /!\[\[diagram\.png\]\]/);
    assert.match(pulledNote, /Spec link: !\[\[spec\.pdf\]\]/);
    assert.match(pulledNote, /## Attachments\n\n- !\[\[report\.pdf\]\]\n$/);
    assert.doesNotMatch(pulledNote, /- !\[\[diagram\.png\]\]/);

    // Remove one local attachment and edit the note using both bare and Attachments/ embed forms
    await fs.unlink(path.join(dir, "Attachments", "diagram.png"));
    const edited = pulledNote
      .replace("Diagram below:", "Updated diagram below:")
      .replace("![[diagram.png]]", "![[Attachments/diagram.png]]");
    await fs.writeFile(notePath, edited, "utf8");

    const syncRes = await runCli(["sync", "--dir", dir]);
    assert.match(syncRes.stdout, /1 pushed/);
    assert.match(syncRes.stdout, /1 attachment\(s\) downloaded/);

    // Missing attachment was restored locally
    const restoredPng = await fs.readFile(path.join(dir, "Attachments", "diagram.png"));
    assert.deepEqual(new Uint8Array(restoredPng), pngBytes);

    // Server received rewritten Quick Planner URLs for images and PDFs
    const pushedDesc = api.items.get("item_1")?.description ?? "";
    assert.match(pushedDesc, /Updated diagram below:/);
    assert.match(pushedDesc, /!\[diagram\.png\]\(\/api\/projects\/proj_1\/attachments\/att_img\)/);
    assert.match(pushedDesc, /\[📄 spec\.pdf\]\(\/api\/projects\/proj_1\/attachments\/att_pdf\)/);
    assert.match(pushedDesc, /\[📄 report\.pdf\]\(\/api\/projects\/proj_1\/attachments\/att_extra\)/);

    // Also verify standalone `push` rewrites embeds using tracked state.attachments
    const editedAgain = edited.replace("Updated diagram below:", "Pushed directly:");
    await fs.writeFile(notePath, editedAgain, "utf8");
    const pushRes = await runCli(["push", "--dir", dir]);
    assert.match(pushRes.stdout, /0 created, 1 updated/);
    const pushedDirectDesc = api.items.get("item_1")?.description ?? "";
    assert.match(pushedDirectDesc, /Pushed directly:/);
    assert.match(pushedDirectDesc, /!\[diagram\.png\]\(\/api\/projects\/proj_1\/attachments\/att_img\)/);
    assert.match(pushedDirectDesc, /\[📄 spec\.pdf\]\(\/api\/projects\/proj_1\/attachments\/att_pdf\)/);
  } finally {
    await api.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
