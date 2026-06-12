/**************************************************************************
 * FOLLOW-UP HANDLER — orchestrates the issue-follow-up routing: gather the
 * signals (dev segment, follow-up kind, urgency, shift change), pick the action
 * via the pure decision function, then execute it. Deps are injected so the
 * routing/execution is unit-tested without network or LLM calls.
 *
 * See docs/superpowers/specs/2026-06-11-issue-followup-routing-design.md
 ***************************************************************************/

import {
  decideFollowupAction,
  type FollowupAction,
  type FollowupKind,
} from "@/lib/followup-routing.js";
import {
  fetchConversationMessages,
  fetchConversationMeta,
  postCrispPrivateNote,
  type CrispCreds,
} from "@/lib/crisp.js";
import { classifyFollowupKind, classifyUrgency } from "@/lib/anthropic.js";
import { sameShift } from "@/lib/shifts.js";
import { pickWaitMessage } from "@/lib/escalation-shared.js";
import { relayAdditionalRequest, buildRelayDeps } from "@/lib/relay-additional-request.js";

interface FollowupContext {
  isDev: boolean;
  kind: FollowupKind;
  urgent: boolean;
  shiftChanged: boolean;
}

interface FollowupDeps {
  // Gather all four routing signals from the conversation.
  gatherContext: (sessionId: string) => Promise<FollowupContext>;
  // Customer-facing "still on it, please wait" message.
  buyTimeMessage: () => Promise<string>;
  // The exact line that makes Crisp hand off to a human.
  transferLine: () => string;
  // Relay to the SAME TS still on shift (tags them in the Slack thread).
  relaySame: (sessionId: string, summary: string) => Promise<void>;
  // Post a fresh escalation note for the current shift's TS (no stale tag).
  noteForTeam: (sessionId: string, summary: string) => Promise<void>;
  // Customer-facing "got it, the team will look at this" message.
  reassureMessage: () => Promise<string>;
}

interface FollowupResult {
  action: FollowupAction;
  next_step_for_user: string;
}

const NOTE_PREFIX_NEW_SHIFT =
  "[New shift — the TS who handled this is off-duty; for the current shift's TS] ";
const NOTE_PREFIX_DEV_RECHECK =
  "[Dev ticket — customer says it is still NOT fixed / needs a re-check on their side] ";

async function handleIssueFollowup(
  sessionId: string,
  requestSummary: string,
  deps: FollowupDeps
): Promise<FollowupResult> {
  const ctx = await deps.gatherContext(sessionId);
  const action = decideFollowupAction({
    isDev: ctx.isDev,
    kind: ctx.kind,
    urgent: ctx.urgent,
    shiftChanged: ctx.shiftChanged,
  });

  switch (action) {
    case "buy_time":
      return { action, next_step_for_user: await deps.buyTimeMessage() };

    case "transfer":
      return { action, next_step_for_user: deps.transferLine() };

    case "relay_same":
      await deps.relaySame(sessionId, requestSummary);
      return { action, next_step_for_user: await deps.reassureMessage() };

    case "note_new_shift":
      await deps.noteForTeam(sessionId, `${NOTE_PREFIX_NEW_SHIFT}${requestSummary}`);
      return { action, next_step_for_user: await deps.reassureMessage() };

    case "renote_dev":
      await deps.noteForTeam(sessionId, `${NOTE_PREFIX_DEV_RECHECK}${requestSummary}`);
      return { action, next_step_for_user: await deps.reassureMessage() };

    case "defer":
    default:
      // Not a progress/not-fixed follow-up — let Hugo's normal rules handle it.
      return { action: "defer", next_step_for_user: "" };
  }
}

/**************************************************************************
 * PRODUCTION DEPS — wire the orchestrator to real Crisp / Anthropic / Slack.
 ***************************************************************************/

const TRANSFER_LINE =
  "You have been transferred to our support team. Thank you for your patience.";

function buildFollowupDeps(creds: CrispCreds, token: string): FollowupDeps {
  return {
    gatherContext: async (sessionId) => {
      const { messages } = await fetchConversationMessages(sessionId, creds);
      const { meta } = await fetchConversationMeta(sessionId, creds);
      const segments = meta?.data?.segments;
      const isDev = Array.isArray(segments) && segments.includes("dev");

      const userMsgs = messages.filter(
        (m) => m.from === "user" && m.type === "text" && typeof m.content === "string"
      );
      const customerTexts = userMsgs.map((m) => m.content as string).slice(-5);

      const kindRes = await classifyFollowupKind(customerTexts);
      const kind: FollowupKind = kindRes.ok && kindRes.kind ? kindRes.kind : "other";
      const urgRes = await classifyUrgency(customerTexts);
      const urgent = urgRes.ok ? urgRes.urgent === true : false;

      const lastCustomerTs = userMsgs.length
        ? userMsgs[userMsgs.length - 1].timestamp ?? 0
        : 0;
      const operatorNotes = messages.filter(
        (m) => m.from === "operator" && m.type === "note" && typeof m.timestamp === "number"
      );
      const lastHandleTs = operatorNotes.length
        ? (operatorNotes[operatorNotes.length - 1].timestamp as number)
        : 0;
      const shiftChanged =
        lastCustomerTs > 0 && lastHandleTs > 0 ? !sameShift(lastCustomerTs, lastHandleTs) : false;

      return { isDev, kind, urgent, shiftChanged };
    },

    // Neutral, transfer-safe wait message (avoids words that trip Crisp's
    // transfer scenario). Shared with the escalate flow's wait message.
    buyTimeMessage: async () => pickWaitMessage(undefined),
    reassureMessage: async () => pickWaitMessage(undefined),

    transferLine: () => TRANSFER_LINE,

    relaySame: async (sessionId, summary) => {
      await relayAdditionalRequest(sessionId, summary, buildRelayDeps(creds, token));
    },

    noteForTeam: async (sessionId, summary) => {
      await postCrispPrivateNote(sessionId, summary, creds);
    },
  };
}

export {
  handleIssueFollowup,
  buildFollowupDeps,
  TRANSFER_LINE,
  NOTE_PREFIX_NEW_SHIFT,
  NOTE_PREFIX_DEV_RECHECK,
  type FollowupContext,
  type FollowupDeps,
  type FollowupResult,
};
