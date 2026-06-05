import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAdditionalRequestText } from "./slack.ts";

test("buildAdditionalRequestText: mentions the TS and leads with the fixed sentence", () => {
  const text = buildAdditionalRequestText("U069AGKJH0C", "Customer also wants a sticky header.");
  assert.equal(
    text,
    "<@U069AGKJH0C>\nThe customer wants to ask more questions: Customer also wants a sticky header."
  );
});
