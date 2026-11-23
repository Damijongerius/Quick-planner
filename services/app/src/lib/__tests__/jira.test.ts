import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeJiraUrl,
  getAuthHeader,
  textToAdf,
  adfToText,
  mapQPStatusToJira,
  mapJiraStatusToQP,
} from "../jira/client";
import { markNodeAsInboundSync } from "../jira/syncOutbound";

test("normalizeJiraUrl trims and adds https prefix", () => {
  assert.equal(normalizeJiraUrl("  https://myteam.atlassian.net///  "), "https://myteam.atlassian.net");
  assert.equal(normalizeJiraUrl("myteam.atlassian.net"), "https://myteam.atlassian.net");
  assert.equal(normalizeJiraUrl("http://localhost:8080/"), "http://localhost:8080");
});

test("getAuthHeader creates valid base64 Basic auth header", () => {
  const header = getAuthHeader("user@example.com", "my-api-token");
  assert.match(header, /^Basic /);
  const decoded = Buffer.from(header.replace("Basic ", ""), "base64").toString("utf-8");
  assert.equal(decoded, "user@example.com:my-api-token");
});

test("textToAdf and adfToText convert text round-trip", () => {
  const input = "First line\nSecond line\n\nThird line";
  const adf = textToAdf(input);
  assert.equal(adf.type, "doc");
  assert.equal(adf.version, 1);

  const recovered = adfToText(adf);
  assert.equal(recovered, input);
});

test("adfToText gracefully handles strings or empty content", () => {
  assert.equal(adfToText("plain string"), "plain string");
  assert.equal(adfToText(null), "");
  assert.equal(adfToText({}), "");
  assert.equal(adfToText({ type: "doc", content: [] }), "");
});

test("mapQPStatusToJira maps default and custom statuses", () => {
  assert.equal(mapQPStatusToJira("TODO"), "To Do");
  assert.equal(mapQPStatusToJira("IN_PROGRESS"), "In Progress");
  assert.equal(mapQPStatusToJira("DONE"), "Done");

  const customMapping = {
    TODO: "Backlog",
    IN_PROGRESS: "Developing",
    DONE: "Released",
  };
  assert.equal(mapQPStatusToJira("TODO", customMapping), "Backlog");
  assert.equal(mapQPStatusToJira("IN_PROGRESS", customMapping), "Developing");
  assert.equal(mapQPStatusToJira("DONE", customMapping), "Released");
});

test("mapJiraStatusToQP maps standard Jira statuses and custom mappings", () => {
  assert.equal(mapJiraStatusToQP("To Do"), "TODO");
  assert.equal(mapJiraStatusToQP("Open"), "TODO");
  assert.equal(mapJiraStatusToQP("In Progress"), "IN_PROGRESS");
  assert.equal(mapJiraStatusToQP("In Review"), "IN_PROGRESS");
  assert.equal(mapJiraStatusToQP("Done"), "DONE");
  assert.equal(mapJiraStatusToQP("Closed"), "DONE");
  assert.equal(mapJiraStatusToQP("Resolved"), "DONE");

  const customMapping = {
    TODO: "Needs Triage",
    IN_PROGRESS: "Active Dev",
    DONE: "Shipped",
  };
  assert.equal(mapJiraStatusToQP("Needs Triage", customMapping), "TODO");
  assert.equal(mapJiraStatusToQP("Active Dev", customMapping), "IN_PROGRESS");
  assert.equal(mapJiraStatusToQP("Shipped", customMapping), "DONE");
});

test("markNodeAsInboundSync can be called without errors", () => {
  assert.doesNotThrow(() => {
    markNodeAsInboundSync("test-node-123", 5000);
  });
});
