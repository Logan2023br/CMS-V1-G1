import { test } from "node:test";
import assert from "node:assert/strict";
import {
  submitAdditionalRequestHandler,
  missingInfoPrompt,
  detectPresence,
  newIssueWindow,
} from "./handler.ts";

const EDITOR = "https://admin.shopify.com/store/x/apps/pagefly/editor?id=abc&type=page";
const EDITOR_B = "https://admin.shopify.com/store/x/apps/pagefly/editor?id=zzz&type=page";

test("newIssueWindow: only counts customer messages AFTER the last escalation note", () => {
  const messages = [
    // previous issue: customer sent its editor link, then it was escalated
    { from: "user", type: "text", content: `old page ${EDITOR}`, timestamp: 100 },
    { from: "operator", type: "note", content: `Issue: old bug, editor: ${EDITOR}`, timestamp: 200, user: { nickname: "Pagefly-Bot" } },
    // new issue raised afterwards (different page, no editor yet)
    { from: "user", type: "text", content: "I have a new issue on another page", timestamp: 300 },
  ];
  const { texts } = newIssueWindow(messages, "Pagefly-Bot");
  // the old editor link (before the note) must NOT be in the new-issue window
  assert.equal(texts.some((t) => t.includes(EDITOR)), false);
  assert.equal(detectPresence(texts, false).hasEditor, false);
});

test("newIssueWindow: new issue's OWN editor link (after the note) is counted", () => {
  const messages = [
    { from: "user", type: "text", content: `old ${EDITOR}`, timestamp: 100 },
    { from: "operator", type: "note", content: "Issue: old bug", timestamp: 200, user: { nickname: "Pagefly-Bot" } },
    { from: "user", type: "text", content: `new page ${EDITOR_B}`, timestamp: 300 },
  ];
  const { texts } = newIssueWindow(messages, "Pagefly-Bot");
  assert.equal(detectPresence(texts, false).hasEditor, true);
});

test("newIssueWindow: no prior escalation → whole conversation is the window", () => {
  const messages = [
    { from: "user", type: "text", content: `page ${EDITOR}`, timestamp: 100 },
  ];
  const { texts } = newIssueWindow(messages, "Pagefly-Bot");
  assert.equal(detectPresence(texts, false).hasEditor, true);
});

test("detectPresence: editor link anywhere in customer texts → hasEditor", () => {
  assert.equal(detectPresence([`cart broken ${EDITOR}`], false).hasEditor, true);
  assert.equal(detectPresence(["cart broken"], false).hasEditor, false);
});

test("detectPresence: an attached file/screenshot counts as a reference", () => {
  assert.equal(detectPresence(["cart broken"], true).hasReference, true);
  // a non-editor URL also counts
  assert.equal(detectPresence(["see https://prnt.sc/abc"], false).hasReference, true);
  assert.equal(detectPresence(["cart broken"], false).hasReference, false);
});

test("missingInfoPrompt: page_broken without editor → asks (editor only)", () => {
  const p = missingInfoPrompt("page_broken", { hasEditor: false, hasReference: false });
  assert.notEqual(p, null);
  assert.match(p as string, /editor link/i);
});

test("missingInfoPrompt: page_broken WITH editor → ok (null), reference not required", () => {
  assert.equal(missingInfoPrompt("page_broken", { hasEditor: true, hasReference: false }), null);
});

test("missingInfoPrompt: animation needs editor AND a reference", () => {
  assert.notEqual(missingInfoPrompt("animation", { hasEditor: true, hasReference: false }), null);
  assert.equal(missingInfoPrompt("animation", { hasEditor: true, hasReference: true }), null);
});

test("missingInfoPrompt: asks ONLY for missing items (editor present, ref missing)", () => {
  const p = missingInfoPrompt("animation", { hasEditor: true, hasReference: false }) as string;
  assert.doesNotMatch(p, /editor link/i); // editor already provided → not re-asked
  assert.match(p, /screenshot|video|reference/i);
});

test("missingInfoPrompt: general issue needs nothing → ok (null)", () => {
  assert.equal(missingInfoPrompt("general", { hasEditor: false, hasReference: false }), null);
});

const fixedReply = async () => "Đã chuyển yêu cầu cho team kỹ thuật giúp bạn nhé 😊";

test("submitAdditionalRequest: posted → relayed true, status posted, relays reply", async () => {
  const out = await submitAdditionalRequestHandler(
    { request_summary: "Customer wants a sticky header.", crisp_session_id: "sess" },
    async () => ({ posted: true, status: "posted" }),
    fixedReply
  );
  assert.equal(out.relayed, true);
  assert.equal(out.status, "posted");
  assert.equal(out.next_step_for_user, "Đã chuyển yêu cầu cho team kỹ thuật giúp bạn nhé 😊");
});

test("submitAdditionalRequest: awaiting_start → relayed false but still a positive reply", async () => {
  const out = await submitAdditionalRequestHandler(
    { request_summary: "Wants X.", crisp_session_id: "sess" },
    async () => ({ posted: false, status: "awaiting_start" }),
    fixedReply
  );
  assert.equal(out.relayed, false);
  assert.equal(out.status, "awaiting_start");
  assert.equal(out.next_step_for_user.length > 0, true);
});

test("submitAdditionalRequest: not_configured → relayed false, error surfaced, customer reply still safe", async () => {
  const out = await submitAdditionalRequestHandler(
    { request_summary: "Wants X.", crisp_session_id: "sess" },
    async () => ({ posted: false, status: "not_configured", error: "SLACK_BOT_TOKEN missing." }),
    fixedReply
  );
  assert.equal(out.relayed, false);
  assert.equal(out.status, "not_configured");
  assert.equal(out.error, "SLACK_BOT_TOKEN missing.");
  assert.equal(out.next_step_for_user.length > 0, true);
});

test("submitAdditionalRequest: answerable → relayed false, empty next step (Hugo answers)", async () => {
  const out = await submitAdditionalRequestHandler(
    { request_summary: "How do I change my text color?", crisp_session_id: "sess" },
    async () => ({ posted: false, status: "answerable" }),
    fixedReply
  );
  assert.equal(out.relayed, false);
  assert.equal(out.status, "answerable");
  assert.equal(out.next_step_for_user, "");
});

test("submitAdditionalRequest: need_info → relayed false, asks for editor link + details", async () => {
  const out = await submitAdditionalRequestHandler(
    { request_summary: "Customer cannot scroll the page", crisp_session_id: "sess" },
    async () => ({ posted: false, status: "need_info" }),
    fixedReply
  );
  assert.equal(out.relayed, false);
  assert.equal(out.status, "need_info");
  assert.match(out.next_step_for_user, /editor link/i);
});

test("submitAdditionalRequest: passes session id and summary through to the relay runner", async () => {
  let captured: { sessionId: string; summary: string } | null = null;
  await submitAdditionalRequestHandler(
    { request_summary: "Aggregated request text.", crisp_session_id: "session_abc" },
    async (sessionId, summary) => {
      captured = { sessionId, summary };
      return { posted: true, status: "posted" };
    },
    fixedReply
  );
  assert.deepEqual(captured, { sessionId: "session_abc", summary: "Aggregated request text." });
});
