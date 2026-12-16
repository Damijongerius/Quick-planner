import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { OwnExport } from "../importer/formats";
import {
  extractWikilinks,
  parseObsidianNote,
  safeNoteFilename,
  serializeFrontmatter,
  serializeObsidianNote,
  splitFrontmatter,
} from "../obsidian/frontmatter";
import {
  extractAttachmentIds,
  rewriteObsidianEmbedsToPlanner,
  rewritePlannerLinksToObsidian,
  safeAttachmentFilename,
} from "../obsidian/attachments";
import { buildObsidianNewUri, buildObsidianOpenUri, defaultNotePath } from "../obsidian/uri";
import { exportToObsidianZip } from "../obsidian/vaultExport";
import { parseObsidianUpload } from "../obsidian/vaultImport";

test("safeNoteFilename strips illegal characters, guards reserved names, and deduplicates collisions", () => {
  assert.equal(safeNoteFilename('Fix: login / auth? "v2" <beta>|*\\'), "Fix login auth v2 beta");
  assert.equal(safeNoteFilename("///???***", "node-123"), "node-123");
  assert.equal(safeNoteFilename("CON"), "CON note");

  const used = new Set<string>();
  assert.equal(safeNoteFilename("Setup DB", "1", used), "Setup DB");
  assert.equal(safeNoteFilename("setup db", "2", used), "setup db (2)");
  assert.equal(safeNoteFilename("Setup DB", "3", used), "Setup DB (3)");
});

test("frontmatter round-trips scalars, arrays, special characters, and nested fields", () => {
  const original = {
    qp_id: "node-42",
    qp_project: "Alpha: Release #1",
    type: "Story",
    status: "IN_PROGRESS",
    archived: false,
    points: 8,
    tags: ["quick-planner", "story"],
    fields: {
      "Story points": 5,
      Priority: "High: P1",
      Verified: true,
    },
  };
  const yaml = serializeFrontmatter(original);
  const { frontmatter, body } = splitFrontmatter(`${yaml}\n\nHello world`);
  assert.equal(body.trim(), "Hello world");
  assert.equal(frontmatter.qp_id, "node-42");
  assert.equal(frontmatter.qp_project, "Alpha: Release #1");
  assert.equal(frontmatter.archived, false);
  assert.equal(frontmatter.points, 8);
  assert.deepEqual(frontmatter.tags, ["quick-planner", "story"]);
  assert.deepEqual(frontmatter.fields, {
    "Story points": 5,
    Priority: "High: P1",
    Verified: true,
  });
});

test("serializeObsidianNote and parseObsidianNote round-trip item metadata, wikilinks, and description", () => {
  const md = serializeObsidianNote(
    {
      ref: "item-9",
      title: "Implement OAuth callback",
      description: "Handle PKCE code exchange.\n\n- Verify state token\n- Store session",
      type: "Task",
      status: "REVIEW",
      sprint: "Sprint 3",
      assignee: "alex@example.com",
      startDate: "2026-04-01",
      endDate: "2026-04-08",
      archived: false,
      fields: { "Story points": 3, Area: "Auth" },
    },
    {
      projectName: "Auth Revamp",
      itemUrl: "https://planner.example.com/project/p1/backlog?nodeId=item-9",
      parentNoteName: "Authentication Epic",
      blockerNoteNames: ["Configure IdP", "Provision Secrets"],
    }
  );

  assert.match(md, /qp_id: item-9/);
  assert.match(md, /tags: \[quick-planner, task\]/);
  assert.match(md, /> \*\*Parent:\*\* \[\[Authentication Epic\]\]/);
  assert.match(md, /> \*\*Blocked by:\*\* \[\[Configure IdP\]\], \[\[Provision Secrets\]\]/);

  const parsed = parseObsidianNote("Items/Implement OAuth callback.md", md);
  assert.equal(parsed.ref, "item-9");
  assert.equal(parsed.title, "Implement OAuth callback");
  assert.equal(parsed.type, "Task");
  assert.equal(parsed.status, "REVIEW");
  assert.equal(parsed.sprint, "Sprint 3");
  assert.equal(parsed.assignee, "alex@example.com");
  assert.equal(parsed.startDate, "2026-04-01");
  assert.equal(parsed.endDate, "2026-04-08");
  assert.equal(parsed.archived, undefined);
  assert.equal(parsed.parentRef, "Authentication Epic");
  assert.deepEqual(parsed.blockedBy, ["Configure IdP", "Provision Secrets"]);
  assert.deepEqual(parsed.fields, { "Story points": 3, Area: "Auth" });
  assert.equal(parsed.description, "Handle PKCE code exchange.\n\n- Verify state token\n- Store session");
});

test("parseObsidianNote handles plain markdown notes, wikilink aliases, and field_ prefixes", () => {
  const plain = parseObsidianNote("Notes/Quick Idea.md", "Just some rough thoughts\nwith two lines.");
  assert.equal(plain.ref, "Quick Idea");
  assert.equal(plain.title, "Quick Idea");
  assert.equal(plain.description, "Just some rough thoughts\nwith two lines.");

  assert.deepEqual(
    extractWikilinks("See [[Items/Parent Note.md|Parent]] and [[Blocker#Section]]"),
    ["Parent Note", "Blocker"]
  );

  const flatFm = [
    "---",
    "status: Waiting on design",
    "field_story_points: 5",
    "archived: true",
    "---",
    "",
    "# Polish UI",
    "Parent: [[Items/Design Epic|Design Epic]]",
    "",
    "Update spacing.",
  ].join("\n");
  const parsed = parseObsidianNote("Polish UI.md", flatFm);
  assert.equal(parsed.rawStatus, "Waiting on design");
  assert.equal(parsed.archived, true);
  assert.equal(parsed.parentRef, "Design Epic");
  assert.deepEqual(parsed.fields, { "story points": 5 });
  assert.equal(parsed.description, "Update spacing.");
});

test("obsidian:// URI builders encode properly and bound huge new-note payloads", () => {
  assert.equal(
    buildObsidianOpenUri("My Vault", "project-x/Items/Fix Login.md"),
    "obsidian://open?vault=My%20Vault&file=project-x%2FItems%2FFix%20Login.md"
  );
  assert.equal(
    buildObsidianOpenUri("Work", "\\leading\\slash\\Note"),
    "obsidian://open?vault=Work&file=leading%2Fslash%2FNote"
  );

  const shortNew = buildObsidianNewUri({
    vault: "My Vault",
    fileName: "my-project/Items/Hello World.md",
    content: "# Hello World\n\nBody text",
  });
  assert.equal(
    shortNew,
    "obsidian://new?vault=My%20Vault&name=my-project%2FItems%2FHello%20World&content=%23%20Hello%20World%0A%0ABody%20text"
  );

  const hugeNew = buildObsidianNewUri({
    vault: "My Vault",
    fileName: "Items/Huge Note",
    content: "Long line with spaces & symbols! ".repeat(400),
  });
  assert.ok(hugeNew.startsWith("obsidian://new?vault=My%20Vault&name=Items%2FHuge%20Note&content="));
  assert.ok(hugeNew.length <= 4096, `Expected URI <= 4096 chars, got ${hugeNew.length}`);
  assert.match(decodeURIComponent(hugeNew), /truncated for obsidian:\/\/ URI limit/);

  assert.equal(defaultNotePath("Fix: API/v2", "My Project"), "my-project/Items/Fix API v2");
  assert.equal(defaultNotePath("Solo Note"), "Items/Solo Note");
});

test("exportToObsidianZip and parseObsidianUpload round-trip a full project archive", () => {
  const exportData: OwnExport = {
    format: "quick-planner",
    version: 1,
    project: { name: "Launch Platform" },
    sprints: [{ name: "Sprint 1", status: "ACTIVE" }],
    milestones: [{ name: "Beta Launch", date: "2026-06-01", description: "Public beta" }],
    items: [
      {
        ref: "epic-1",
        title: "Core Auth",
        type: "Epic",
        status: "IN_PROGRESS",
        sprint: "Sprint 1",
        description: "End-to-end authentication flow.",
      },
      {
        ref: "task-1",
        title: "Build Sign-in Form",
        type: "Task",
        status: "DONE",
        parentRef: "epic-1",
        sprint: "Sprint 1",
        assignee: "sam@example.com",
        startDate: "2026-05-01",
        endDate: "2026-05-04",
        fields: { "Story points": 3 },
        description: "Accessible sign-in UI.",
      },
      {
        ref: "task-2",
        title: "Build Sign-in Form",
        type: "Task",
        status: "TODO",
        parentRef: "epic-1",
        blockedBy: ["task-1"],
        description: "Mobile variant of sign-in form.",
      },
    ],
  };

  const zipBytes = exportToObsidianZip(exportData, "https://qp.local", "proj-1");
  const unzipped = unzipSync(zipBytes);
  const paths = Object.keys(unzipped).sort();

  assert.deepEqual(paths, [
    "launch-platform/Items/Build Sign-in Form (2).md",
    "launch-platform/Items/Build Sign-in Form.md",
    "launch-platform/Items/Core Auth.md",
    "launch-platform/_Project Index.md",
  ]);

  const moc = strFromU8(unzipped["launch-platform/_Project Index.md"]);
  assert.match(moc, /# Launch Platform — Project Index/);
  assert.match(moc, /## Milestones/);
  assert.match(moc, /\*\*Beta Launch\*\* \(2026-06-01\)/);
  assert.match(moc, /### Sprint 1/);
  assert.match(moc, /\[\[Core Auth\]\]/);
  assert.match(moc, /\[\[Build Sign-in Form \(2\)\]\]/);

  const imported = parseObsidianUpload([{ name: "launch-platform-obsidian.zip", bytes: zipBytes }]);
  assert.equal(imported.projectName, "Launch Platform");
  assert.equal(imported.items.length, 3);
  assert.deepEqual(imported.sprints.map((s) => s.name), ["Sprint 1"]);

  const epic = imported.items.find((i) => i.ref === "epic-1");
  const firstTask = imported.items.find((i) => i.ref === "task-1");
  const secondTask = imported.items.find((i) => i.ref === "task-2");
  assert.ok(epic && firstTask && secondTask);
  assert.equal(firstTask.parentRef, "epic-1");
  assert.equal(firstTask.assignee, "sam@example.com");
  assert.deepEqual(firstTask.fields, { "Story points": 3 });
  assert.equal(secondTask.parentRef, "epic-1");
  assert.deepEqual(secondTask.blockedBy, ["task-1"]);
  assert.equal(imported.warnings.length, 0);
});

test("parseObsidianUpload skips hidden files, supports standalone .md files, and warns on corrupt zip", () => {
  const archiveWithHidden = zipSync({
    ".obsidian/app.json": strToU8('{"vimMode":true}'),
    ".trash/Deleted.md": strToU8("# Deleted"),
    "vault/_Project Index.md": strToU8("# Index"),
    "vault/Epic A.md": strToU8("---\ntype: Epic\n---\n\n# Epic A\n\nRoot item."),
    "vault/Task B.md": strToU8("# Task B\n\n> **Parent:** [[Epic A]]\n\nChild item."),
  });

  const parsedZip = parseObsidianUpload([{ name: "vault.zip", bytes: archiveWithHidden }]);
  assert.equal(parsedZip.items.length, 2);
  const taskB = parsedZip.items.find((i) => i.title === "Task B");
  assert.equal(taskB?.parentRef, "Epic A");

  const standalone = parseObsidianUpload([
    { name: "First.md", bytes: strToU8("# First\n\nHello") },
    { name: "Second.md", bytes: strToU8("# Second\n\nBlocked by: [[First]]\n\nWorld") },
  ]);
  assert.equal(standalone.items.length, 2);
  assert.deepEqual(standalone.items[1].blockedBy, ["First"]);

  const corrupt = parseObsidianUpload([{ name: "broken.zip", bytes: strToU8("not a zip") }]);
  assert.equal(corrupt.items.length, 0);
  assert.ok(corrupt.warnings.some((w) => /Could not unzip/i.test(w)));
});

test("safeAttachmentFilename cleans paths, guards reserved names, preserves extensions, and deduplicates", () => {
  assert.equal(safeAttachmentFilename("folder/My: Diagram?.PNG", "att-1"), "My Diagram.png");
  assert.equal(safeAttachmentFilename("C:\\docs\\???*.pdf", "att-2"), "att-2.pdf");
  assert.equal(safeAttachmentFilename("CON.pdf", "att-3"), "CON file.pdf");

  const used = new Set<string>();
  assert.equal(safeAttachmentFilename("diagram.png", "a1", used), "diagram.png");
  assert.equal(safeAttachmentFilename("Diagram.png", "a2", used), "Diagram (2).png");
  assert.equal(safeAttachmentFilename("diagram.png", "a3", used), "diagram (3).png");
  assert.equal(safeAttachmentFilename("notes", "a4", used), "notes");
  assert.equal(safeAttachmentFilename("notes", "a5", used), "notes (2)");
});

test("extractAttachmentIds and bidirectional Obsidian attachment link rewriters round-trip cleanly", () => {
  const plannerMarkdown = [
    "Overview diagram:",
    "![Architecture](/api/projects/proj_1/attachments/att_img)",
    "Full spec: [📄 Spec.pdf](/api/projects/proj_1/attachments/att_pdf?download=1)",
    "Duplicate reference: ![Again](/api/projects/proj_1/attachments/att_img)",
    "Unknown stays intact: ![Missing](/api/projects/proj_1/attachments/att_unknown)",
    "External link: [Docs](https://example.com/guide.pdf)",
  ].join("\n\n");

  assert.deepEqual(extractAttachmentIds(plannerMarkdown), ["att_img", "att_pdf", "att_unknown"]);

  const filenameById = new Map<string, string>([
    ["att_img", "architecture.png"],
    ["att_pdf", "Spec.pdf"],
  ]);

  const obsidianMd = rewritePlannerLinksToObsidian(plannerMarkdown, filenameById);
  assert.match(obsidianMd, /!\[\[architecture\.png\]\]/);
  assert.match(obsidianMd, /Full spec: !\[\[Spec\.pdf\]\]/);
  assert.match(obsidianMd, /!\[Missing\]\(\/api\/projects\/proj_1\/attachments\/att_unknown\)/);
  assert.match(obsidianMd, /\[Docs\]\(https:\/\/example\.com\/guide\.pdf\)/);

  const idByFilename = new Map([
    ["architecture.png", { id: "att_img", mimeType: "image/png" }],
    ["Spec.pdf", { id: "att_pdf", mimeType: "application/pdf" }],
  ]);

  const editedObsidianMd = [
    "Updated diagram: ![[Attachments/architecture.png|400]]",
    "Read ![[Spec.pdf]] and ![[Attachments/Spec.pdf#page=2]]",
    "Keep note embed ![[Related Note]] untouched.",
  ].join("\n");

  const pushedBack = rewriteObsidianEmbedsToPlanner(editedObsidianMd, "proj_1", idByFilename);
  assert.equal(
    pushedBack,
    [
      "Updated diagram: ![architecture.png](/api/projects/proj_1/attachments/att_img)",
      "Read [📄 Spec.pdf](/api/projects/proj_1/attachments/att_pdf) and [📄 Spec.pdf](/api/projects/proj_1/attachments/att_pdf)",
      "Keep note embed ![[Related Note]] untouched.",
    ].join("\n")
  );
});

test("exportToObsidianZip bundles Attachments/, rewrites inline links, and appends non-inline attachments", () => {
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
  const extraImgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);

  const exportData: OwnExport = {
    format: "quick-planner",
    version: 1,
    project: { name: "Media Vault" },
    items: [
      {
        ref: "node-1",
        title: "Design Spec",
        type: "Task",
        status: "IN_PROGRESS",
        description: [
          "Inline image: ![Hero](/api/projects/p1/attachments/att-1)",
          "Inline doc: [Spec](/api/projects/p1/attachments/att-2)",
        ].join("\n\n"),
      },
      {
        ref: "node-2",
        title: "Plain Task",
        type: "Task",
        status: "TODO",
      },
    ],
  };

  const zipBytes = exportToObsidianZip(exportData, "https://qp.local", "p1", [
    { id: "att-1", nodeId: "node-1", filename: "diagram.png", mimeType: "image/png", bytes: pngBytes },
    { id: "att-2", nodeId: "node-1", filename: "spec.pdf", mimeType: "application/pdf", bytes: pdfBytes },
    { id: "att-3", nodeId: "node-1", filename: "diagram.png", mimeType: "image/jpeg", bytes: extraImgBytes },
    { id: "att-4", nodeId: "node-2", filename: "handbook.pdf", mimeType: "application/pdf", bytes: pdfBytes },
  ]);

  const unzipped = unzipSync(zipBytes);
  const paths = Object.keys(unzipped).sort();

  assert.deepEqual(paths, [
    "media-vault/Attachments/diagram (2).png",
    "media-vault/Attachments/diagram.png",
    "media-vault/Attachments/handbook.pdf",
    "media-vault/Attachments/spec.pdf",
    "media-vault/Items/Design Spec.md",
    "media-vault/Items/Plain Task.md",
    "media-vault/_Project Index.md",
  ]);

  assert.deepEqual(unzipped["media-vault/Attachments/diagram.png"], pngBytes);
  assert.deepEqual(unzipped["media-vault/Attachments/spec.pdf"], pdfBytes);
  assert.deepEqual(unzipped["media-vault/Attachments/diagram (2).png"], extraImgBytes);

  const designNote = strFromU8(unzipped["media-vault/Items/Design Spec.md"]);
  assert.match(designNote, /Inline image: !\[\[diagram\.png\]\]/);
  assert.match(designNote, /Inline doc: !\[\[spec\.pdf\]\]/);
  assert.match(designNote, /## Attachments\n\n- !\[\[diagram \(2\)\.png\]\]\n$/);
  assert.doesNotMatch(designNote, /- !\[\[diagram\.png\]\]/);
  assert.doesNotMatch(designNote, /- !\[\[spec\.pdf\]\]/);

  const plainNote = strFromU8(unzipped["media-vault/Items/Plain Task.md"]);
  assert.match(plainNote, /## Attachments\n\n- !\[\[handbook\.pdf\]\]\n$/);
});
