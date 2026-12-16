import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  COPY_MCP_COMMAND,
  buildQuickCommands,
  filterCommands,
  rankSearchHits,
  scoreMatch,
  snippetAround,
  type SearchHit,
} from "../search";

function makeHit(overrides: Partial<SearchHit> & { id: string; title: string }): SearchHit {
  return {
    status: "TODO",
    nodeTypeName: "Task",
    nodeTypeIcon: "Target",
    nodeTypeColor: "#3b82f6",
    matchedIn: "title",
    snippet: "",
    updatedAt: "2026-01-10T10:00:00.000Z",
    ...overrides,
  };
}

describe("snippetAround", () => {
  test("returns empty string for missing text or non-positive maxLen", () => {
    assert.equal(snippetAround(null, "auth"), "");
    assert.equal(snippetAround(undefined, "auth"), "");
    assert.equal(snippetAround("   ", "auth"), "");
    assert.equal(snippetAround("hello world", "hello", 0), "");
  });

  test("strips markdown syntax noise gently and collapses whitespace", () => {
    const md = [
      "## Sprint **Retrospective**",
      "> Check [API docs](https://example.com) and ![diagram](img.png)",
      "- Review `snake_case_flag` in *staging*",
      "```ts",
      "const ok = true;",
      "```",
    ].join("\n");

    const out = snippetAround(md, "", 200);
    assert.equal(
      out,
      "Sprint Retrospective Check API docs and diagram Review snake_case_flag in staging const ok = true;"
    );
  });

  test("centers excerpt around the first case-insensitive match with ellipses", () => {
    const longText =
      "Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega end";
    const snippet = snippetAround(longText, "OMICRON", 45);
    assert.ok(snippet.includes("omicron"), `expected snippet to contain match, got: ${snippet}`);
    assert.ok(snippet.startsWith("…"), `expected leading ellipsis, got: ${snippet}`);
    assert.ok(snippet.endsWith("…"), `expected trailing ellipsis, got: ${snippet}`);
    assert.ok(snippet.length <= 52, `expected bounded snippet length, got ${snippet.length}`);
  });

  test("returns truncated start when query is empty or absent", () => {
    const longText = "One two three four five six seven eight nine ten eleven twelve thirteen";
    const noQuery = snippetAround(longText, "", 30);
    const missing = snippetAround(longText, "nonexistent", 30);
    assert.ok(noQuery.startsWith("One two"));
    assert.ok(noQuery.endsWith("…"));
    assert.equal(missing, noQuery);
  });

  test("omits leading ellipsis when match is near start and trailing when near end", () => {
    const text = "Authentication token rotation guide with detailed steps and audit verification checklist";
    const startSnippet = snippetAround(text, "authentication", 40);
    const endSnippet = snippetAround(text, "checklist", 40);

    assert.ok(!startSnippet.startsWith("…"));
    assert.ok(startSnippet.endsWith("…"));
    assert.ok(endSnippet.startsWith("…"));
    assert.ok(!endSnippet.endsWith("…"));
  });
});

describe("scoreMatch", () => {
  test("returns 0 for empty inputs or non-matches", () => {
    assert.equal(scoreMatch(null, "board"), 0);
    assert.equal(scoreMatch(undefined, "board"), 0);
    assert.equal(scoreMatch("Board", ""), 0);
    assert.equal(scoreMatch("Board", "   "), 0);
    assert.equal(scoreMatch("Board", "zzz"), 0);
  });

  test("ranks exact > startsWith > word boundary > contains > all tokens", () => {
    const exact = scoreMatch("Sprint", "sprint");
    const starts = scoreMatch("Sprint planning", "sprint");
    const boundary = scoreMatch("Next-sprint review", "sprint");
    const contains = scoreMatch("resprint backlog", "sprint");
    const multiToken = scoreMatch("Fix auth bug in login", "login auth");

    assert.ok(exact > starts, `${exact} should be > ${starts}`);
    assert.ok(starts > boundary, `${starts} should be > ${boundary}`);
    assert.ok(boundary > contains, `${boundary} should be > ${contains}`);
    assert.ok(contains > multiToken, `${contains} should be > ${multiToken}`);
    assert.ok(multiToken > 0, `${multiToken} should be > 0`);
  });
});

describe("rankSearchHits", () => {
  test("sorts by relevance descending, then updatedAt descending, without mutating input", () => {
    const hits: SearchHit[] = [
      makeHit({
        id: "comment-hit",
        title: "Unrelated card",
        matchedIn: "comment",
        snippet: "Mentioned oauth flow in comment",
        updatedAt: "2026-03-10T10:00:00.000Z",
      }),
      makeHit({
        id: "older-exact",
        title: "OAuth",
        matchedIn: "title",
        updatedAt: "2026-02-01T10:00:00.000Z",
      }),
      makeHit({
        id: "newer-exact",
        title: "OAuth",
        matchedIn: "title",
        updatedAt: "2026-03-01T10:00:00.000Z",
      }),
      makeHit({
        id: "prefix-hit",
        title: "OAuth callback fix",
        matchedIn: "title",
        updatedAt: "2026-03-12T10:00:00.000Z",
      }),
    ];

    const originalOrder = hits.map((h) => h.id);
    const ranked = rankSearchHits(hits, "oauth");

    assert.deepEqual(
      hits.map((h) => h.id),
      originalOrder,
      "input array must not be mutated"
    );
    assert.deepEqual(
      ranked.map((h) => h.id),
      ["newer-exact", "older-exact", "prefix-hit", "comment-hit"]
    );
  });

  test("sorts by updatedAt descending when query is empty", () => {
    const hits: SearchHit[] = [
      makeHit({ id: "a", title: "Old", matchedIn: "recent", updatedAt: "2026-01-01T00:00:00.000Z" }),
      makeHit({ id: "b", title: "Newest", matchedIn: "recent", updatedAt: "2026-03-01T00:00:00.000Z" }),
      makeHit({ id: "c", title: "Middle", matchedIn: "recent", updatedAt: "2026-02-01T00:00:00.000Z" }),
    ];

    const ranked = rankSearchHits(hits, "");
    assert.deepEqual(
      ranked.map((h) => h.id),
      ["b", "c", "a"]
    );
  });
});

describe("buildQuickCommands and filterCommands", () => {
  test("includes all required navigation destinations with encoded projectId", () => {
    const commands = buildQuickCommands("proj 123");
    const labels = commands.map((c) => c.label);

    for (const expected of [
      "Board",
      "Backlog",
      "Timeline",
      "Sprints",
      "Planning",
      "Reports",
      "Item types",
      "Members",
      "Import & export",
      "Integrations",
      "History",
      "All projects",
      "Account",
    ]) {
      assert.ok(labels.includes(expected), `missing command: ${expected}`);
    }

    assert.equal(new Set(commands.map((c) => c.id)).size, commands.length);
    const board = commands.find((c) => c.label === "Board");
    assert.equal(board?.href, "/project/proj%20123/board");
    const account = commands.find((c) => c.label === "Account");
    assert.equal(account?.href, "/profile");
    const allProjects = commands.find((c) => c.label === "All projects");
    assert.equal(allProjects?.href, "/projects");
  });

  test("filterCommands returns all on empty query and matches labels and keywords", () => {
    const all = [...buildQuickCommands("p1"), COPY_MCP_COMMAND];

    const emptyFiltered = filterCommands(all, "   ");
    assert.equal(emptyFiltered.length, all.length);
    assert.notEqual(emptyFiltered, all);

    const kanbanMatches = filterCommands(all, "kanban");
    assert.equal(kanbanMatches[0]?.label, "Board");

    const mcpMatches = filterCommands(all, "mcp");
    assert.ok(mcpMatches.some((c) => c.id === COPY_MCP_COMMAND.id));
    assert.ok(mcpMatches.some((c) => c.label === "Integrations"));

    const labelPriority = filterCommands(all, "history");
    assert.equal(labelPriority[0]?.label, "History");

    assert.deepEqual(filterCommands(all, "definitely-no-match-xyz"), []);
  });
});
