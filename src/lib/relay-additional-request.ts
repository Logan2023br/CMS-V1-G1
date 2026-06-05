/**************************************************************************
 * RELAY ADDITIONAL REQUEST — shared function called by every MCP tool.
 *
 * Resolves the Slack route from conversation notes, holds the summary as
 * pending until a "<Name> start" note exists, then posts a threaded comment
 * tagging the TS. Dedups on the exact summary text.
 ***************************************************************************/

import { resolveSlackRoute, type SlackRoute } from "@/lib/slack-route.js";
import { buildAdditionalRequestText } from "@/lib/slack.js";
import type { CrispMessage } from "@/lib/crisp.js";

interface RelayDeps {
  fetchMessages: (sessionId: string) => Promise<CrispMessage[]>;
  fetchState: (sessionId: string) => Promise<{ pending: string | null; posted: string | null }>;
  savePending: (sessionId: string, summary: string) => Promise<void>;
  markPosted: (sessionId: string, summary: string) => Promise<void>;
  post: (route: SlackRoute, text: string) => Promise<{ ok: boolean; error?: string }>;
  warnNoThread: (sessionId: string) => Promise<void>;
}

type RelayResult =
  | { posted: true }
  | {
      posted: false;
      reason:
        | "no_slack_thread"
        | "awaiting_start"
        | "nothing_pending"
        | "already_posted"
        | "post_failed";
      error?: string;
    };

async function relayAdditionalRequest(
  sessionId: string,
  summaryEn: string | null,
  deps: RelayDeps
): Promise<RelayResult> {
  const messages = await deps.fetchMessages(sessionId);
  const route = resolveSlackRoute(messages);
  const state = await deps.fetchState(sessionId);

  const effective = (summaryEn ?? state.pending)?.trim() || null;
  if (!effective) return { posted: false, reason: "nothing_pending" };

  if (!route) {
    await deps.warnNoThread(sessionId);
    if (summaryEn) await deps.savePending(sessionId, effective);
    return { posted: false, reason: "no_slack_thread" };
  }

  if (state.posted && state.posted === effective) {
    return { posted: false, reason: "already_posted" };
  }

  if (!route.memberId) {
    await deps.savePending(sessionId, effective);
    return { posted: false, reason: "awaiting_start" };
  }

  const text = buildAdditionalRequestText(route.memberId, effective);
  const res = await deps.post(route, text);
  if (!res.ok) {
    await deps.savePending(sessionId, effective);
    return { posted: false, reason: "post_failed", error: res.error };
  }

  await deps.markPosted(sessionId, effective);
  return { posted: true };
}

export { relayAdditionalRequest, type RelayDeps, type RelayResult };
