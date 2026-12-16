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
