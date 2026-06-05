import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSlackThreadLink } from "./slack-route.ts";

test("parseSlackThreadLink: extracts channel and thread_ts from a permalink", () => {
  const content =
    "Slack: https://bravebits.slack.com/archives/C010M60AV8C/p1780629232311489";
  assert.deepEqual(parseSlackThreadLink(content), {
    channel: "C010M60AV8C",
    threadTs: "1780629232.311489",
  });
});

test("parseSlackThreadLink: returns null when there is no Slack link", () => {
  assert.equal(parseSlackThreadLink("Logan start"), null);
});
