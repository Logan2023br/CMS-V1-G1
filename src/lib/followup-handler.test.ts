import { test } from "node:test";
import assert from "node:assert/strict";
import {
  handleIssueFollowup,
  NOTE_PREFIX_NEW_SHIFT,
  NOTE_PREFIX_DEV_RECHECK,
  type FollowupContext,
  type FollowupDeps,
} from "./followup-handler.ts";

function makeDeps(ctx: FollowupContext) {
  const calls = { relaySame: [] as string[], noteForTeam: [] as string[] };
  const deps: FollowupDeps = {
    gatherContext: async () => ctx,
    buyTimeMessage: async () => "BUY_TIME_MSG",
    transferLine: () => "You have been transferred to our support team. Thank you for your patience.",
    relaySame: async (_s: string, summary: string) => {
      calls.relaySame.push(summary);
    },
    noteForTeam: async (_s: string, summary: string) => {
      calls.noteForTeam.push(summary);
    },
    reassureMessage: async () => "REASSURE_MSG",
  };
  return { deps, calls };
}

test("buy_time: dev progress normal → buy-time message, no posting", async () => {
  const { deps, calls } = makeDeps({ isDev: true, kind: "progress", urgent: false, shiftChanged: false });
  const out = await handleIssueFollowup("s", "summary", deps);
  assert.equal(out.action, "buy_time");
  assert.equal(out.next_step_for_user, "BUY_TIME_MSG");
  assert.equal(calls.relaySame.length, 0);
  assert.equal(calls.noteForTeam.length, 0);
});

test("transfer: dev progress urgent → transfer line", async () => {
  const { deps } = makeDeps({ isDev: true, kind: "progress", urgent: true, shiftChanged: false });
  const out = await handleIssueFollowup("s", "summary", deps);
  assert.equal(out.action, "transfer");
  assert.match(out.next_step_for_user, /transferred to our support team/);
});

test("relay_same: TS not_fixed same shift → relaySame with raw summary", async () => {
  const { deps, calls } = makeDeps({ isDev: false, kind: "not_fixed", urgent: false, shiftChanged: false });
  const out = await handleIssueFollowup("s", "cart still broken", deps);
  assert.equal(out.action, "relay_same");
  assert.deepEqual(calls.relaySame, ["cart still broken"]);
  assert.equal(out.next_step_for_user, "REASSURE_MSG");
});

test("note_new_shift: TS not_fixed different shift → note with new-shift prefix", async () => {
  const { deps, calls } = makeDeps({ isDev: false, kind: "not_fixed", urgent: false, shiftChanged: true });
  const out = await handleIssueFollowup("s", "cart still broken", deps);
  assert.equal(out.action, "note_new_shift");
  assert.equal(calls.relaySame.length, 0);
  assert.equal(calls.noteForTeam[0], `${NOTE_PREFIX_NEW_SHIFT}cart still broken`);
});

test("renote_dev: dev not_fixed → note with dev-recheck prefix", async () => {
  const { deps, calls } = makeDeps({ isDev: true, kind: "not_fixed", urgent: false, shiftChanged: false });
  const out = await handleIssueFollowup("s", "still broken", deps);
  assert.equal(out.action, "renote_dev");
  assert.equal(calls.noteForTeam[0], `${NOTE_PREFIX_DEV_RECHECK}still broken`);
});

test("defer: other kind → no action, empty next step", async () => {
  const { deps, calls } = makeDeps({ isDev: false, kind: "other", urgent: false, shiftChanged: false });
  const out = await handleIssueFollowup("s", "summary", deps);
  assert.equal(out.action, "defer");
  assert.equal(out.next_step_for_user, "");
  assert.equal(calls.relaySame.length + calls.noteForTeam.length, 0);
});
