import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyFormat,
  classifyAttachmentHref,
  countMarkdownChecklists,
  insertAtRange,
  isMentionHref,
  isSupportedInlineFile,
  markdownForUpload,
  mentionsToMarkdown,
  sanitizeHref,
  toggleTaskCheckbox,
  transformMarkdownUrl,
} from "../markdown";

test("sanitizeHref allows safe protocols, project attachment paths, and hash anchors", () => {
  assert.equal(sanitizeHref("https://example.com/docs?q=1#top"), "https://example.com/docs?q=1#top");
  assert.equal(sanitizeHref("http://localhost:3000/test"), "http://localhost:3000/test");
  assert.equal(sanitizeHref("mailto:team@example.com"), "mailto:team@example.com");
  assert.equal(sanitizeHref("obsidian://open?vault=Work&file=Plan"), "obsidian://open?vault=Work&file=Plan");
  assert.equal(sanitizeHref("/api/projects/proj_1/attachments/att_2"), "/api/projects/proj_1/attachments/att_2");
  assert.equal(sanitizeHref("#section-2"), "#section-2");
  assert.equal(sanitizeHref("  https://example.com  "), "https://example.com");
});

test("sanitizeHref rejects dangerous schemes, traversal, and disallowed relative URLs", () => {
  assert.equal(sanitizeHref(undefined), "");
  assert.equal(sanitizeHref(""), "");
  assert.equal(sanitizeHref("javascript:alert(1)"), "");
  assert.equal(sanitizeHref("  JaVaScRiPt:alert(1)"), "");
  assert.equal(sanitizeHref("java\tscript:alert(1)"), "");
  assert.equal(sanitizeHref("data:text/html,<script>alert(1)</script>"), "");
  assert.equal(sanitizeHref("vbscript:msgbox(1)"), "");
  assert.equal(sanitizeHref("//evil.example/steal"), "");
  assert.equal(sanitizeHref("/api/projects/p1/../../etc/passwd"), "");
  assert.equal(sanitizeHref("/api/projects/p1\\attachments\\x"), "");
  assert.equal(sanitizeHref("/admin/settings"), "");
  assert.equal(sanitizeHref("qp-mention://user-1"), "");
});

test("transformMarkdownUrl permits valid qp-mention links while blocking unsafe URLs", () => {
  assert.equal(isMentionHref("qp-mention://user-alex-1"), true);
  assert.equal(isMentionHref("qp-mention://bad/path"), false);
  assert.equal(transformMarkdownUrl("qp-mention://user-alex-1"), "qp-mention://user-alex-1");
  assert.equal(transformMarkdownUrl("https://example.com"), "https://example.com");
  assert.equal(transformMarkdownUrl("javascript:alert(1)"), "");
});

test("classifyAttachmentHref detects PDFs and project attachment URLs", () => {
  assert.equal(classifyAttachmentHref("https://example.com/spec.pdf?dl=1"), "pdf");
  assert.equal(classifyAttachmentHref("/api/projects/p1/attachments/att9"), "attachment");
  assert.equal(classifyAttachmentHref("https://example.com/page"), null);
  assert.equal(classifyAttachmentHref(undefined), null);
});

test("toggleTaskCheckbox toggles the Nth task list item across styles", () => {
  const md = [
    "# Checklist",
    "- [ ] First item",
    "  * [x] Nested done",
    "+ [X] Uppercase checked",
    "1. [ ] Ordered task",
  ].join("\n");

  const t0 = toggleTaskCheckbox(md, 0);
  assert.match(t0, /- \[x\] First item/);
  assert.match(t0, /\* \[x\] Nested done/);

  const t1 = toggleTaskCheckbox(md, 1);
  assert.match(t1, /- \[ \] First item/);
  assert.match(t1, /\* \[ \] Nested done/);

  const t2 = toggleTaskCheckbox(md, 2);
  assert.match(t2, /\+ \[ \] Uppercase checked/);

  const t3 = toggleTaskCheckbox(md, 3);
  assert.match(t3, /1\. \[x\] Ordered task/);
});

test("toggleTaskCheckbox ignores checkboxes inside fenced code blocks", () => {
  const md = [
    "- [ ] Real task 0",
    "```markdown",
    "- [ ] Fake task inside backticks",
    "- [x] Another fake task",
    "```",
    "~~~",
    "- [ ] Fake task inside tildes",
    "~~~",
    "- [ ] Real task 1",
  ].join("\n");

  const toggled = toggleTaskCheckbox(md, 1);
  assert.equal(
    toggled,
    [
      "- [ ] Real task 0",
      "```markdown",
      "- [ ] Fake task inside backticks",
      "- [x] Another fake task",
      "```",
      "~~~",
      "- [ ] Fake task inside tildes",
      "~~~",
      "- [x] Real task 1",
    ].join("\n"),
  );
});

test("toggleTaskCheckbox leaves markdown unchanged for out-of-range or invalid indices", () => {
  const md = "- [ ] Only task";
  assert.equal(toggleTaskCheckbox(md, -1), md);
  assert.equal(toggleTaskCheckbox(md, 1), md);
  assert.equal(toggleTaskCheckbox(md, 1.5), md);
});

test("countMarkdownChecklists returns zeros for empty, null, undefined, or non-checklist markdown", () => {
  assert.deepEqual(countMarkdownChecklists(null), { done: 0, total: 0 });
  assert.deepEqual(countMarkdownChecklists(undefined), { done: 0, total: 0 });
  assert.deepEqual(countMarkdownChecklists(""), { done: 0, total: 0 });
  assert.deepEqual(
    countMarkdownChecklists("# Heading\n- Regular bullet\n1. Ordered item\n- [a] Invalid\n[ ] No bullet\n- [x]nospace"),
    { done: 0, total: 0 },
  );
});

test("countMarkdownChecklists counts all GFM list markers, nesting, uppercase X, and CRLF endings", () => {
  const md = [
    "- [ ] Open dash",
    "  * [x] Nested star done",
    "+ [X] Plus uppercase done",
    "1. [ ] Ordered dot open",
    "2) [x] Ordered paren done",
    "- [ ]",
  ].join("\r\n");

  assert.deepEqual(countMarkdownChecklists(md), { done: 3, total: 6 });

  const allDone = "- [x] A\n* [X] B\n1. [x] C";
  assert.deepEqual(countMarkdownChecklists(allDone), { done: 3, total: 3 });
});

test("countMarkdownChecklists ignores checkboxes inside backtick and tilde fenced code blocks", () => {
  const md = [
    "- [x] Real done 1",
    "```markdown",
    "- [ ] Ignored in backtick fence",
    "- [x] Also ignored",
    "```",
    "````",
    "```",
    "- [x] Still inside 4-backtick fence",
    "````",
    "~~~",
    "* [ ] Ignored in tilde fence",
    "+ [X] Ignored too",
    "~~~",
    "1. [ ] Real open 2",
  ].join("\n");

  assert.deepEqual(countMarkdownChecklists(md), { done: 1, total: 2 });
});

test("applyFormat wraps and unwraps bold and italic", () => {
  const bold = applyFormat("hello world", 6, 11, "bold");
  assert.equal(bold.value, "hello **world**");
  assert.equal(bold.value.slice(bold.selectionStart, bold.selectionEnd), "world");

  const unwrapped = applyFormat(bold.value, bold.selectionStart, bold.selectionEnd, "bold");
  assert.equal(unwrapped.value, "hello world");

  const emptyBold = applyFormat("hi ", 3, 3, "bold");
  assert.equal(emptyBold.value, "hi **bold text**");
  assert.equal(emptyBold.value.slice(emptyBold.selectionStart, emptyBold.selectionEnd), "bold text");

  const italic = applyFormat("hello world", 0, 5, "italic");
  assert.equal(italic.value, "*hello* world");
});

test("applyFormat handles heading, bullet, and checklist line prefixes", () => {
  const heading = applyFormat("Title", 0, 5, "heading");
  assert.equal(heading.value, "## Title");
  const unHeading = applyFormat(heading.value, 0, heading.value.length, "heading");
  assert.equal(unHeading.value, "Title");

  const bullets = applyFormat("one\ntwo", 0, 7, "bullet");
  assert.equal(bullets.value, "- one\n- two");

  const tasks = applyFormat("one\ntwo", 0, 7, "checklist");
  assert.equal(tasks.value, "- [ ] one\n- [ ] two");
  const untasks = applyFormat(tasks.value, 0, tasks.value.length, "checklist");
  assert.equal(untasks.value, "one\ntwo");
});

test("applyFormat handles inline code, multiline code blocks, and links", () => {
  const inlineCode = applyFormat("run npm test", 4, 12, "code");
  assert.equal(inlineCode.value, "run `npm test`");

  const blockCode = applyFormat("line 1\nline 2", 0, 13, "code");
  assert.equal(blockCode.value, "```\nline 1\nline 2\n```");

  const textLink = applyFormat("See docs here", 4, 8, "link");
  assert.equal(textLink.value, "See [docs](https://) here");
  assert.equal(textLink.value.slice(textLink.selectionStart, textLink.selectionEnd), "https://");

  const urlLink = applyFormat("https://example.com", 0, 19, "link");
  assert.equal(urlLink.value, "[link text](https://example.com)");
  assert.equal(urlLink.value.slice(urlLink.selectionStart, urlLink.selectionEnd), "link text");
});

test("markdownForUpload formats images and PDFs safely", () => {
  assert.equal(
    markdownForUpload({
      filename: "diagram.png",
      mimeType: "image/png",
      url: "/api/projects/p1/attachments/a1",
    }),
    "![diagram.png](/api/projects/p1/attachments/a1)",
  );

  assert.equal(
    markdownForUpload({
      filename: "architecture.pdf",
      mimeType: "application/pdf",
      url: "/api/projects/p1/attachments/a2",
    }),
    "[📄 architecture.pdf](/api/projects/p1/attachments/a2)",
  );

  assert.equal(
    markdownForUpload({
      filename: "bad]name\n.png",
      mimeType: "image/png",
      url: "/api/projects/p1/attachments/a3",
    }),
    "![badname .png](/api/projects/p1/attachments/a3)",
  );

  assert.equal(
    markdownForUpload({
      filename: "xss.png",
      mimeType: "image/png",
      url: "javascript:alert(1)",
    }),
    "xss.png",
  );
});

test("mentionsToMarkdown converts stored and @[Name](id) mention tokens outside code blocks", () => {
  const stored = "Hey [@Alex Rivera](user:user-alex-1) and [@Sam](user:user-sam-01), see **notes**.";
  assert.equal(
    mentionsToMarkdown(stored),
    "Hey [mention:@Alex Rivera](qp-mention://user-alex-1) and [mention:@Sam](qp-mention://user-sam-01), see **notes**.",
  );

  const alt = "CC @[Alex Rivera](user-alex-1) on [spec](https://example.com)";
  assert.equal(
    mentionsToMarkdown(alt),
    "CC [mention:@Alex Rivera](qp-mention://user-alex-1) on [spec](https://example.com)",
  );

  const withCode = [
    "Ping [@Alex](user:user-1)",
    "```ts",
    'const sample = "[@Alex](user:user-1)";',
    'const altSample = "@[Sam](user-2)";',
    "```",
    "Done @[Sam](user-2)",
  ].join("\n");

  assert.equal(
    mentionsToMarkdown(withCode),
    [
      "Ping [mention:@Alex](qp-mention://user-1)",
      "```ts",
      'const sample = "[@Alex](user:user-1)";',
      'const altSample = "@[Sam](user-2)";',
      "```",
      "Done [mention:@Sam](qp-mention://user-2)",
    ].join("\n"),
  );
});

test("insertAtRange and isSupportedInlineFile behave as expected", () => {
  const inserted = insertAtRange("Hello world", 6, 11, "Quick Planner");
  assert.equal(inserted.value, "Hello Quick Planner");
  assert.equal(inserted.selectionStart, 19);
  assert.equal(inserted.selectionEnd, 19);

  assert.equal(isSupportedInlineFile({ type: "image/webp", name: "shot.webp" }), true);
  assert.equal(isSupportedInlineFile({ type: "application/pdf", name: "doc.pdf" }), true);
  assert.equal(isSupportedInlineFile({ type: "", name: "photo.jpg" }), true);
  assert.equal(isSupportedInlineFile({ type: "application/zip", name: "archive.zip" }), false);
  assert.equal(isSupportedInlineFile({ type: "image/svg+xml", name: "icon.svg" }), false);
});
